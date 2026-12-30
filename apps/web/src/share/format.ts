/**
 * « Envoyer au téléphone »: format of the packages and of the links (pure functions, WebCrypto only).
 *  - A package is a cad.pack zip (docfiles/pack.ts) encrypted with AES-256-GCM under a random key made for it.
 *    Sent bytes: "CYS1" (4 bytes) · IV (12 bytes) · ciphertext and tag. The 4 bytes are also the additional data.
 *  - A comment added on the phone is a JSON (PhoneComment) encrypted with the same key: "CYC1" · IV · ciphertext.
 *  - The link is `<viewer>/s/<id>#k=<key>`: the key, base64url, is only in the fragment, which browsers never send to
 *    the server (nor in the Referer). The server only ever stores and serves ciphertext.
 */

export const VIEWER_URL = "https://viewer.cadycam.com";

const PACKAGE_MAGIC = new Uint8Array([0x43, 0x59, 0x53, 0x31]); // "CYS1"
const COMMENT_MAGIC = new Uint8Array([0x43, 0x59, 0x43, 0x31]); // "CYC1"
const IV_BYTES = 12;

export function toBase64Url(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("base64url");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** New random key, base64url (43 characters, 256 bits). */
export function newShareKey(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function importKey(key: string): Promise<CryptoKey> {
  const raw = fromBase64Url(key);
  if (raw.length !== 32) throw new Error("share key");
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function seal(magic: Uint8Array, key: string, plain: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: magic as BufferSource }, await importKey(key), plain as BufferSource));
  const out = new Uint8Array(magic.length + IV_BYTES + ct.length);
  out.set(magic, 0);
  out.set(iv, magic.length);
  out.set(ct, magic.length + IV_BYTES);
  return out;
}

async function open(magic: Uint8Array, key: string, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < magic.length + IV_BYTES + 16 || magic.some((b, i) => data[i] !== b)) throw new Error("share format");
  const iv = data.subarray(magic.length, magic.length + IV_BYTES);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: magic as BufferSource }, await importKey(key), data.subarray(magic.length + IV_BYTES) as BufferSource);
  return new Uint8Array(plain);
}

export const encryptPackage = (key: string, zip: Uint8Array) => seal(PACKAGE_MAGIC, key, zip);
export const decryptPackage = (key: string, data: Uint8Array) => open(PACKAGE_MAGIC, key, data);

/** Comment written on the phone (viewer), as received by the sender once decrypted. */
export interface PhoneComment {
  /** Id made on the phone: a comment fetched twice is imported once. */
  id: string;
  text: string;
  author?: string;
  /** ISO date. */
  at: string;
  /** Path of the document it was written on, in the package (absent: the head document). */
  doc?: string;
  /** 3D pin, as CommentAnchor of the SDK (point, face of a part or occurrence of an assembly). */
  anchor?: { p: [number, number, number]; ref?: unknown; occ?: string };
}

export async function encryptComment(key: string, c: PhoneComment): Promise<Uint8Array> {
  return seal(COMMENT_MAGIC, key, new TextEncoder().encode(JSON.stringify(c)));
}

/** Decrypted and checked comment; null if it is not one (wrong key, damaged, unexpected shape). */
export async function decryptComment(key: string, data: Uint8Array): Promise<PhoneComment | null> {
  try {
    const c = JSON.parse(new TextDecoder().decode(await open(COMMENT_MAGIC, key, data))) as PhoneComment;
    if (typeof c?.id !== "string" || typeof c.text !== "string" || typeof c.at !== "string" || c.id.length > 100 || c.text.length > 4000) return null;
    const out: PhoneComment = { id: c.id, text: c.text, at: c.at };
    if (typeof c.author === "string") out.author = c.author.slice(0, 80);
    if (typeof c.doc === "string") out.doc = c.doc.slice(0, 500);
    const p = c.anchor?.p;
    if (Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v))) {
      out.anchor = { p: [p[0]!, p[1]!, p[2]!] };
      if (typeof c.anchor!.occ === "string") out.anchor.occ = c.anchor!.occ;
      if (c.anchor!.ref && typeof c.anchor!.ref === "object") out.anchor.ref = c.anchor!.ref;
    }
    return out;
  } catch {
    return null;
  }
}

const ID = /^[A-Za-z0-9_-]{22,64}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;

/** Link of a package: the key in the fragment only. */
export function shareLink(id: string, key: string, base = VIEWER_URL): string {
  if (!ID.test(id) || !KEY.test(key)) throw new Error("share link");
  return `${base.replace(/\/+$/, "")}/s/${id}#k=${key}`;
}

/** Id and key of a share link (any origin, path `/s/<id>`, fragment `k=`); null if it is not one. */
export function parseShareLink(href: string): { id: string; key: string } | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  const m = /^\/s\/([A-Za-z0-9_-]{22,64})\/?$/.exec(u.pathname);
  const key = new URLSearchParams(u.hash.replace(/^#/, "")).get("k");
  return m && key && KEY.test(key) ? { id: m[1]!, key } : null;
}

// --- Recent shares (this computer only: the keys never leave it) ----------------------------------------------------

export interface RecentShare {
  id: string;
  key: string;
  deleteToken: string;
  name: string;
  /** Workspace id of the document sent (to import the comments into it while it is open). */
  docId: string;
  createdAt: string;
  expiresAt: string;
  /** Comment ids already imported. */
  imported?: string[];
}

export const RECENT_KEY = "cad.phoneShares";

export function readRecent(storage: Pick<Storage, "getItem"> = localStorage, now = Date.now()): RecentShare[] {
  try {
    const list = JSON.parse(storage.getItem(RECENT_KEY) || "[]") as RecentShare[];
    return Array.isArray(list) ? list.filter((s) => s && typeof s.id === "string" && typeof s.key === "string" && Date.parse(s.expiresAt) > now) : [];
  } catch {
    return [];
  }
}

export function writeRecent(list: RecentShare[], storage: Pick<Storage, "setItem"> = localStorage): void {
  try {
    storage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 50)));
  } catch {
    // Storage full or refused: the share still works, only the list is lost.
  }
}
