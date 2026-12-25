import { createSignal } from "solid-js";
import { libraryAccess } from "../host.ts";
import { t } from "../i18n.ts";
import { getViewer, setMessage } from "../store.ts";
import { ws } from "../workspace.ts";
import { directRefs, kindOf, nameOf } from "./documents.ts";
import { openPackInMemory } from "./examples.ts";
import { buildPack, preparePackShapes } from "./pack.ts";

/**
 * Community models: assemblies and parts shared by signed-in users on the library server (GET /models…, reading is
 * anonymous). Opening one reads its pack in memory, as the examples do. Publishing sends the pack of the active
 * document (File › Pack & Export) with a picture of the 3D view.
 *
 * Lock against republishing: the documents a community model opened are remembered (their ids, kept by later saves,
 * in localStorage) and a document that contains one of them cannot be published from here. The server enforces
 * the same rule on its own fingerprints (ids, content and shape of every part), whatever the client.
 */

export const MODEL_CATEGORIES = ["mechanisms", "machines", "robotics", "vehicles", "furniture", "household", "lighting", "tools", "architecture", "science", "art", "other"] as const;
export type ModelCategory = (typeof MODEL_CATEGORIES)[number];

export interface CommunityModel {
  id: string;
  title: string;
  description: string;
  category: ModelCategory;
  tags: string[];
  author: { id: string; name: string };
  official: boolean;
  rating: { average: number | null; count: number };
  downloads: number;
  partCount?: number;
  thumbnailUrl: string;
  createdAt: string;
}

/** Public pages of the website: the whole library, one model. */
export const MODELS_SITE = "https://solidus-cad.com/models/";
export const modelPage = (id: string) => `${MODELS_SITE}?model=${encodeURIComponent(id)}`;

const server = (): string | null => libraryAccess()?.url.replace(/\/$/, "") || null;
export const communityAvailable = (): boolean => !!server();

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const url = server();
  if (!url) throw new Error("offline");
  const token = libraryAccess()?.accessToken();
  const res = await fetch(url + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (res.status === 204 ? {} : await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  if (!res.ok) throw Object.assign(new Error(data.error?.message || String(res.status)), { code: data.error?.code, status: res.status });
  return data as T;
}

export async function listModels(opts: { q?: string; category?: string; sort?: "recent" | "rating" | "downloads"; limit?: number } = {}): Promise<{ items: CommunityModel[]; total: number }> {
  const p = new URLSearchParams({ sort: opts.sort ?? "rating", limit: String(opts.limit ?? 12) });
  if (opts.q) p.set("q", opts.q);
  if (opts.category) p.set("category", opts.category);
  return call("GET", `/models?${p}`);
}

// --- Origins (lock) -----------------------------------------------------------------------------------------------------

const ORIGINS_KEY = "cad.community.origins";
const readOrigins = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(ORIGINS_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
};
function rememberOrigins(ids: string[], modelId: string): void {
  const o = readOrigins();
  for (const id of ids) o[id] = modelId;
  try {
    localStorage.setItem(ORIGINS_KEY, JSON.stringify(o));
  } catch {
    // Storage full or refused: the server still refuses the copy.
  }
}
/** Community model a document (or one of the documents it references) was opened from, if any. */
export function communityOrigin(head: string): string | null {
  const o = readOrigins();
  const seen = new Set<string>();
  const walk = (id: string): string | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    if (o[id]) return o[id]!;
    for (const r of directRefs(id)) {
      const m = walk(r.id);
      if (m) return m;
    }
    return null;
  };
  return walk(head);
}

// --- Opening ------------------------------------------------------------------------------------------------------------

const [busy, setBusy] = createSignal<string | null>(null);
export { busy as modelBusy };
let seq = 0;

/** Opens a community model in new tabs (documents detached from any file). */
export async function openModel(id: string): Promise<string | null> {
  const url = server();
  if (!url || busy()) return null;
  setBusy(id);
  try {
    const token = libraryAccess()?.accessToken();
    const res = await fetch(`${url}/models/${encodeURIComponent(id)}/pack`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(String(res.status));
    // The server answers with a short-lived signed URL of the pack (and counts the download).
    const { url: packUrl } = (await res.json()) as { url: string };
    const pack = await fetch(packUrl);
    if (!pack.ok) throw new Error(String(pack.status));
    const { id: head, ids } = await openPackInMemory(`§community/${id}-${++seq}`, new Uint8Array(await pack.arrayBuffer()));
    rememberOrigins(ids, id);
    if (!head) setMessage(t("community.openError"));
    return head;
  } catch {
    setMessage(t("community.openError"));
    return null;
  } finally {
    setBusy(null);
  }
}

/** Deep link `?model=<id>` (website « Open online »): opened once the interface is up, then removed from the address. */
export async function openModelFromUrl(): Promise<void> {
  const url = new URL(location.href);
  const id = url.searchParams.get("model");
  if (!id) return;
  url.searchParams.delete("model");
  history.replaceState(history.state, "", url);
  if (/^[0-9a-f-]{36}$/i.test(id)) await openModel(id);
}

// --- Publishing ---------------------------------------------------------------------------------------------------------

const base64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Picture of the 3D view for the model card (PNG data URL), or null when there is no view. */
export function modelSnapshot(): string | null {
  try {
    return getViewer()?.snapshot(800, { grid: false }) ?? null;
  } catch {
    return null;
  }
}

/** Document that "Publish" would send: the active part or assembly. */
export const publishable = (): string | null => {
  const k = kindOf(ws.activeId);
  return k === "part" || k === "assembly" ? ws.activeId : null;
};
export const publishName = (): string => (publishable() ? nameOf(publishable()!) : "");

export type PublishError = "locked" | "already_published" | "not_signed_in" | "missing_refs" | "other";

/** Sends the active document; the confirmation is asked by the dialog before. */
export async function publishModel(meta: { title: string; description: string; category: ModelCategory; tags: string[] }, snapshot: string): Promise<{ id: string } | { error: PublishError; message?: string }> {
  const head = publishable();
  if (!head) return { error: "other" };
  if (communityOrigin(head)) return { error: "locked" };
  if (!libraryAccess()?.accessToken()) return { error: "not_signed_in" };
  await preparePackShapes(head);
  const pack = buildPack(head);
  if (!pack) return { error: "missing_refs" };
  const comma = snapshot.indexOf(",");
  const type = /^data:([^;,]+)/.exec(snapshot)?.[1] ?? "image/png";
  try {
    const r = await call<{ id: string }>("POST", "/models", { ...meta, pack: base64(pack.data), thumbnail: snapshot.slice(comma + 1), thumbnailType: type });
    return { id: r.id };
  } catch (e) {
    const code = (e as { code?: string }).code;
    return { error: code === "already_published" ? "already_published" : (e as { status?: number }).status === 401 ? "not_signed_in" : "other", message: (e as Error).message };
  }
}
