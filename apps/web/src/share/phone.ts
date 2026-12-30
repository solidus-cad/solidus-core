import { createSignal } from "solid-js";
import { newId, type DocComment } from "@solidus-cad/sdk";
import { libraryAccess, requestSignIn } from "../host.ts";
import { runtimeConfig } from "../desktop.ts";
import { explainLocked, hasPremiumPlan } from "../license.ts";
import { setMessage, setPartComments } from "../store.ts";
import { activate, activeKind, setAsmComments, ws } from "../workspace.ts";
import { editBlocked } from "../edition.ts";
import { t } from "../i18n.ts";
import { kindOf, nameOf } from "../docfiles/documents.ts";
import { buildPack, preparePackShapes } from "../docfiles/pack.ts";
import { decryptComment, encryptPackage, fromBase64Url, newShareKey, readRecent, writeRecent, type PhoneComment, type RecentShare } from "./format.ts";

/**
 * File › Send to phone… (Premium): the active part, assembly or drawing with everything it references (Pack & Export,
 * shapes and meshes included so that the phone recomputes nothing), encrypted here, sent to the server for 3 days, and
 * shown as a QR code (PhoneShareDialog.tsx). The comments written on the phone come back encrypted with the same key.
 */

export const server = (): string | null => (libraryAccess()?.url || runtimeConfig.library?.url || "").replace(/\/+$/, "") || null;

/** Recent shares of this computer (reactive copy of the local storage). */
const [recent, setRecentSignal] = createSignal<RecentShare[]>(readRecent());
export { recent as recentShares };
function setRecent(list: RecentShare[]): void {
  writeRecent(list);
  setRecentSignal(readRecent());
}

/** Share shown by the dialog (null: closed); `list`: the dialog shows the recent shares only. */
const [shown, setShown] = createSignal<{ id: string | null } | null>(null);
export { shown as phoneDialog };
export const closePhoneDialog = (): void => void setShown(null);
export const openRecentShares = (): void => {
  setRecentSignal(readRecent());
  setShown({ id: null });
};

const [sending, setSending] = createSignal(false);
export { sending as phoneSending };

export const canSendToPhone = (): boolean => {
  const k = activeKind();
  return k === "part" || k === "assembly" || k === "drawing";
};

async function token(): Promise<string | null> {
  const a = libraryAccess();
  return (a?.freshToken ? await a.freshToken() : a?.accessToken()) ?? null;
}

const errorCode = async (res: Response): Promise<string> => ((await res.json().catch(() => ({}))) as { error?: { code?: string } }).error?.code ?? String(res.status);

/** File › Send to phone…: checks, pack, encryption, sending; then the QR code. */
export async function sendToPhone(docId = ws.activeId): Promise<void> {
  if (sending()) return;
  const kind = kindOf(docId);
  if (kind !== "part" && kind !== "assembly" && kind !== "drawing") return setMessage(t("phone.nothing"));
  const url = server();
  if (!url) return setMessage(t("phone.offline"));
  if (!(await token())) {
    if (!requestSignIn()) setMessage(t("phone.signIn"));
    return;
  }
  if (!hasPremiumPlan()) return void explainLocked("premium", () => void sendToPhone(docId));
  setSending(true);
  try {
    await preparePackShapes(docId);
    const pack = buildPack(docId);
    if (!pack) return;
    const key = newShareKey();
    const body = await encryptPackage(key, pack.data);
    const res = await fetch(`${url}/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${await token()}`, "content-type": "application/octet-stream" },
      body: body as BodyInit,
    });
    if (!res.ok) {
      const code = await errorCode(res);
      if (code === "premium_required") return void explainLocked("premium", () => void sendToPhone(docId));
      if (code === "unauthenticated" || code === "invalid_token") return void (requestSignIn() || setMessage(t("phone.signIn")));
      return setMessage(t(code === "payload_too_large" ? "phone.tooLarge" : code === "share_space_full" ? "phone.spaceFull" : code === "share_quota" ? "phone.quota" : "phone.error"));
    }
    const r = (await res.json()) as { id: string; expiresAt: string; createdAt: string; deleteToken: string };
    setRecent([{ id: r.id, key, deleteToken: r.deleteToken, name: nameOf(docId), docId, createdAt: r.createdAt, expiresAt: r.expiresAt }, ...readRecent()]);
    setShown({ id: r.id });
  } catch (e) {
    console.error("[phone]", e);
    setMessage(t("phone.error"));
  } finally {
    setSending(false);
  }
}

/** Deletes a share now (server and list); the link stops working at once. */
export async function deleteShare(s: RecentShare): Promise<void> {
  const url = server();
  try {
    if (url) {
      const res = await fetch(`${url}/shares/${s.id}`, { method: "DELETE", headers: { "x-share-token": s.deleteToken } });
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
    }
    setRecent(readRecent().filter((x) => x.id !== s.id));
    setMessage(t("phone.deleted"));
  } catch {
    setMessage(t("phone.error"));
  }
}

/**
 * Comments received for a share: fetched (with the delete token, no account needed), decrypted, and added to the
 * document sent if it is still open (its Comments tab, with their 3D pin). Each comment is imported once.
 */
export async function importPhoneComments(s: RecentShare): Promise<void> {
  const url = server();
  if (!url) return setMessage(t("phone.offline"));
  try {
    const res = await fetch(`${url}/shares/${s.id}/comments`, { headers: { "x-share-token": s.deleteToken } });
    if (res.status === 404) {
      setRecent(readRecent().filter((x) => x.id !== s.id));
      return setMessage(t("phone.expired"));
    }
    if (!res.ok) throw new Error(String(res.status));
    const { comments } = (await res.json()) as { comments: { id: string; data: string }[] };
    const done = new Set(s.imported ?? []);
    const fresh: PhoneComment[] = [];
    for (const raw of comments) {
      const c = await decryptComment(s.key, Uint8Array.from(atob(raw.data), (ch) => ch.charCodeAt(0)));
      if (c && !done.has(c.id)) fresh.push(c);
    }
    if (!fresh.length) return setMessage(t("phone.noComments"));
    if (!ws.entries.some((e) => e.id === s.docId)) return setMessage(t("phone.openFirst").replace("{name}", s.name));
    activate(s.docId);
    const kind = activeKind();
    if (kind !== "part" && kind !== "assembly") return setMessage(t("phone.commentsKind"));
    if (editBlocked()) return;
    (kind === "assembly" ? setAsmComments : setPartComments)((list) => {
      for (const c of fresh) {
        // Comment written on a referenced document of the package: kept as text, its pin would be in another frame.
        const other = !!c.doc;
        const d: DocComment = { id: newId(), text: other ? `[${c.doc}] ${c.text}` : c.text, at: c.at, author: c.author || t("phone.author") };
        if (!other && c.anchor && (kind === "assembly" ? c.anchor.occ !== undefined : c.anchor.occ === undefined)) d.anchor = JSON.parse(JSON.stringify(c.anchor)) as DocComment["anchor"];
        list.push(d);
      }
    });
    setRecent(readRecent().map((x) => (x.id === s.id ? { ...x, imported: [...done, ...fresh.map((c) => c.id)] } : x)));
    setMessage(t("phone.imported").replace("{n}", String(fresh.length)));
  } catch (e) {
    console.error("[phone]", e);
    setMessage(t("phone.error"));
  }
}

/** Key → bytes check used by the dialog (a damaged entry of the local list is not shown). */
export const validShare = (s: RecentShare): boolean => {
  try {
    return fromBase64Url(s.key).length === 32;
  } catch {
    return false;
  }
};
