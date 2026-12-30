import { createSignal } from "solid-js";
import type { DocComment } from "@solidus-cad/sdk";
import type { ViewerComment } from "./commentPayload.ts";
import { setPartComments } from "../store.ts";
import { activeKind, setAsmComments, ws } from "../workspace.ts";

/**
 * Comments written in the viewer mode: shown at once in the document (its Comments list and 3D pins, without going
 * through the document lock: nothing is saved), and sent where the document came from — the sender of a share
 * (encrypted, share/receive.ts), or the online project (modules/project). Each document says where through its sink.
 */

export type SendState = "sending" | "sent" | "failed" | "local";

export interface CommentSink {
  /** Sends a comment; false (or a throw) when it did not go. */
  send(c: ViewerComment): Promise<boolean>;
}

const sinks = new Map<string, CommentSink>();
export type { ViewerComment } from "./commentPayload.ts";
export { makeViewerComment, phoneCommentOf, readAuthor, writeAuthor } from "./commentPayload.ts";

const [sinkTick, setSinkTick] = createSignal(0);

/** Where the comments of a document go (null: kept on this device only). */
export function setCommentSink(docId: string, sink: CommentSink | null): void {
  if (sink) sinks.set(docId, sink);
  else sinks.delete(docId);
  setSinkTick((x) => x + 1);
}

export function commentSinkOf(docId: string): CommentSink | undefined {
  void sinkTick();
  return sinks.get(docId);
}

const [states, setStates] = createSignal<ReadonlyMap<string, SendState>>(new Map());
/** Sending state of a comment written here (undefined: a comment of the document). */
export const sendStateOf = (id: string): SendState | undefined => states().get(id);
const setState = (id: string, s: SendState) => setStates((m) => new Map(m).set(id, s));

/** Comment shown in the active document (part or assembly) without the lock: the viewer never saves. */
export function showLocally(c: ViewerComment): boolean {
  const d: DocComment = { id: c.id, text: c.text, at: c.at };
  if (c.author) d.author = c.author;
  if (c.anchor) d.anchor = c.anchor;
  const kind = activeKind();
  if (kind === "assembly") setAsmComments((l) => void l.push(d));
  else if (kind === "part") setPartComments((l) => void l.push(d));
  else return false;
  return true;
}

/** Adds a comment to the active document and sends it through its sink. */
export async function addViewerComment(c: ViewerComment): Promise<SendState> {
  if (!showLocally(c)) return "local";
  const sink = sinks.get(ws.activeId);
  if (!sink) {
    setState(c.id, "local");
    return "local";
  }
  setState(c.id, "sending");
  let ok = false;
  try {
    ok = await sink.send(c);
  } catch (e) {
    console.warn("[viewer] comment:", e);
  }
  setState(c.id, ok ? "sent" : "failed");
  return ok ? "sent" : "failed";
}

/** Sends again a comment whose sending failed (it is still in the document). */
export async function resendViewerComment(c: DocComment): Promise<void> {
  const sink = sinks.get(ws.activeId);
  if (!sink) return;
  setState(c.id, "sending");
  let ok = false;
  try {
    ok = await sink.send({ id: c.id, text: c.text, at: c.at, ...(c.author ? { author: c.author } : {}), ...(c.anchor ? { anchor: c.anchor } : {}) });
  } catch {
    ok = false;
  }
  setState(c.id, ok ? "sent" : "failed");
}
