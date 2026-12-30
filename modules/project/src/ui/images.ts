import { createSignal } from "solid-js";
import { contentHash, type ContentObject } from "../engine/index.ts";
import { safeImageUrl } from "./markdown.ts";
import { backend } from "./store.ts";

/**
 * Pictures of the discussion pages: a picture pasted or dropped into a page is reduced (longest side 1600 px), then kept
 * as a content object of the project (`.cadycam/objects/…` of the folder, the objects of the online project, same as
 * the pictures of a change request): `{ files: { "image.json": { mime, data } } }`, addressed by its hash. The page
 * writes `![name](obj:<hash>)`; the renderer shows it from here (loaded once, kept in memory).
 */

/** Largest picture kept (bytes, after reduction): the online project takes an operation of 256 kB at most anyway. */
export const MAX_IMAGE_BYTES = 400_000;
const MAX_SIDE = 1600;

const [cache, setCache] = createSignal<Record<string, string | "loading" | "error">>({});

/** Data URL of a picture of the project (null while it loads; loading starts on the first call). */
export function imageUrl(hash: string): string | null {
  const c = cache()[hash];
  if (c === undefined) void load(hash);
  return c && c !== "loading" && c !== "error" ? c : null;
}

async function load(hash: string): Promise<void> {
  const b = backend();
  if (!b) return;
  setCache((c) => ({ ...c, [hash]: "loading" }));
  try {
    const obj = await b.getObject(hash);
    const f = obj?.files?.["image.json"] as { mime?: string; data?: string } | undefined;
    const url = safeImageUrl(f ? `data:${f.mime};base64,${f.data}` : null);
    setCache((c) => ({ ...c, [hash]: url ?? "error" }));
  } catch {
    setCache((c) => ({ ...c, [hash]: "error" }));
  }
}

const toBase64 = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Picture reduced and encoded: kept as it is when small enough, else JPEG (WebP for a transparent PNG). */
async function prepare(file: Blob): Promise<{ mime: string; bytes: Uint8Array }> {
  const mime = file.type;
  if (!/^image\/(png|jpeg|gif|webp)$/.test(mime)) throw new Error("type");
  const raw = new Uint8Array(await file.arrayBuffer());
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error("type");
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  if (k === 1 && raw.length <= MAX_IMAGE_BYTES) return { mime, bytes: raw };
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d")!;
  const out = mime === "image/png" ? "image/webp" : "image/jpeg";
  if (out === "image/jpeg") {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
  }
  g.drawImage(bmp, 0, 0, w, h);
  for (const q of [0.85, 0.7, 0.5]) {
    const blob = await canvas.convertToBlob({ type: out, quality: q });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length <= MAX_IMAGE_BYTES) return { mime: blob.type || out, bytes };
  }
  throw new Error("size");
}

/** Keeps a picture in the project: its hash (Markdown `![name](obj:<hash>)`), or the reason it was refused. */
export async function putImage(file: Blob): Promise<{ hash: string } | { error: "type" | "size" | "save" }> {
  const b = backend();
  if (!b) return { error: "save" };
  let img: { mime: string; bytes: Uint8Array };
  try {
    img = await prepare(file);
  } catch (e) {
    return { error: (e as Error).message === "size" ? "size" : "type" };
  }
  const data = toBase64(img.bytes);
  const obj = { format: "cadycam.object", kind: "image", ext: `.${img.mime.slice(6)}`, files: { "image.json": { mime: img.mime, data } } } as unknown as ContentObject;
  try {
    const hash = await contentHash(obj);
    if (!(await b.hasObject(hash))) await b.putObject(hash, obj);
    setCache((c) => ({ ...c, [hash]: `data:${img.mime};base64,${data}` }));
    return { hash };
  } catch {
    return { error: "save" };
  }
}
