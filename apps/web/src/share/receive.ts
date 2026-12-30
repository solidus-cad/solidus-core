import { createSignal } from "solid-js";
import { setDocLockSource } from "../edition.ts";
import { setMessage } from "../store.ts";
import { ws } from "../workspace.ts";
import { t } from "../i18n.ts";
import { openPackInMemory } from "../docfiles/examples.ts";
import { decryptPackage, encryptComment, parseShareLink } from "./format.ts";
import { server } from "./phone.ts";
import { phoneCommentOf, setCommentSink } from "../viewer/comments.ts";
import { viewerHomeUrl, viewerMode } from "../viewer/mode.ts";
import { packLoad } from "../viewer/memoryGuard.ts";
import { confirmLoad, openErrorMessage } from "../viewer/memoryPrompt.ts";

/**
 * Link of a share opened in the web application (`/s/<id>#k=<key>`, the page viewer.cadycam.com will serve too): the
 * package is downloaded, decrypted here with the key of the fragment, and its documents opened in memory, read-only.
 * No account needed. The key is removed from the address bar once read.
 */

/** Documents opened from a share: read-only (changes refused with a message). */
const [received, setReceived] = createSignal<ReadonlySet<string>>(new Set());
let lockInstalled = false;

/** Documents opened read-only by the viewer mode or a module (online project opened on a phone): same lock as a share. */
export function markReadOnly(ids: readonly string[], reason?: string): void {
  installLock();
  if (reason) for (const id of ids) reasons.set(id, reason);
  setReceived(new Set([...received(), ...ids]));
}
/** Reason shown for a document marked by `markReadOnly` with its own (default: received by link). */
const reasons = new Map<string, string>();

/** POST of a comment written on the phone, encrypted with the key of the share (no account). */
async function postComment(url: string, id: string, data: Uint8Array): Promise<boolean> {
  const res = await fetch(`${url}/shares/${encodeURIComponent(id)}/comments`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: data as BodyInit });
  return res.ok;
}

function installLock(): void {
  if (lockInstalled) return;
  lockInstalled = true;
  setDocLockSource(
    (docId) => (received().has(docId ?? ws.activeId) ? (reasons.get(docId ?? ws.activeId) ?? t("phone.readOnly")) : null),
    (reason) => setMessage(reason),
  );
}

/** Downloads, decrypts and opens a share; returns the id of the head document, or null (with a message). */
export async function openShare(id: string, key: string): Promise<string | null> {
  const url = server();
  if (!url) {
    setMessage(t("phone.offline"));
    return null;
  }
  try {
    setMessage(t("phone.opening"));
    const res = await fetch(`${url}/shares/${encodeURIComponent(id)}`);
    if (res.status === 404) {
      setMessage(t("phone.expired"));
      return null;
    }
    if (!res.ok) throw new Error(String(res.status));
    const zip = await decryptPackage(key, new Uint8Array(await res.arrayBuffer()));
    // Phone: a package too large for the device is opened only if the user confirms (viewer/memoryGuard.ts).
    if (viewerMode() && !(await confirmLoad(packLoad(zip)))) {
      setMessage("");
      return null;
    }
    installLock();
    const { id: head, ids, paths } = await openPackInMemory(`§share/${id}`, zip);
    setReceived(new Set([...received(), ...ids]));
    // Comments written here go back to the sender, encrypted with the same key (viewer/comments.ts).
    for (const docId of ids)
      setCommentSink(docId, { send: async (c) => postComment(url, id, await encryptComment(key, phoneCommentOf(c, paths[docId], docId === head))) });
    setMessage(head ? t("phone.received") : t("phone.openError"));
    return head;
  } catch (e) {
    console.error("[phone]", e);
    setMessage(openErrorMessage(e, t("phone.openError")));
    return null;
  }
}

/** Deep link `/s/<id>#k=<key>` of the web application: called once the interface is up (main.tsx). */
export async function openShareFromUrl(): Promise<void> {
  const link = parseShareLink(location.href);
  if (!/^\/s\//.test(location.pathname)) return;
  // The key leaves the address bar (and the history entry) before anything else.
  history.replaceState(history.state, "", viewerHomeUrl());
  if (!link) return setMessage(t("phone.badLink"));
  await openShare(link.id, link.key);
}
