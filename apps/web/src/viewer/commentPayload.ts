import { newId, type CommentAnchor } from "@solidus-cad/sdk";
import type { PhoneComment } from "../share/format.ts";

/** Comments written in the viewer mode (pure part): cleaning, author kept on the device, payload for a share. */

/** Comment as handed to a sink (the document it is written on is the sink's own). */
export interface ViewerComment {
  id: string;
  text: string;
  author?: string;
  at: string;
  anchor?: CommentAnchor;
}

export const AUTHOR_KEY = "cad.viewer.author";
export const TEXT_MAX = 4000;
export const AUTHOR_MAX = 80;

export function readAuthor(storage: Pick<Storage, "getItem"> = localStorage): string {
  try {
    return (storage.getItem(AUTHOR_KEY) ?? "").slice(0, AUTHOR_MAX);
  } catch {
    return "";
  }
}

export function writeAuthor(name: string, storage: Pick<Storage, "setItem"> = localStorage): void {
  try {
    storage.setItem(AUTHOR_KEY, name.trim().slice(0, AUTHOR_MAX));
  } catch {
    /* storage refused: asked again next time */
  }
}

/** Comment written here, cleaned (null: empty text). */
export function makeViewerComment(input: { text: string; author?: string; anchor?: CommentAnchor | null }, now = new Date(), id = newId()): ViewerComment | null {
  const text = input.text.trim().slice(0, TEXT_MAX);
  if (!text) return null;
  const c: ViewerComment = { id, text, at: now.toISOString() };
  const author = input.author?.trim().slice(0, AUTHOR_MAX);
  if (author) c.author = author;
  if (input.anchor) c.anchor = JSON.parse(JSON.stringify(input.anchor)) as CommentAnchor;
  return c;
}

/**
 * Payload of a comment for the sender of a share: `doc` is the path of the document in the package, left out for the
 * head document (the sender pins those in the document it sent; the others are kept as text).
 */
export function phoneCommentOf(c: ViewerComment, path: string | undefined, head: boolean): PhoneComment {
  const out: PhoneComment = { id: c.id, text: c.text, at: c.at };
  if (c.author) out.author = c.author;
  if (!head && path) out.doc = path;
  if (c.anchor) {
    out.anchor = { p: [...c.anchor.p] as [number, number, number] };
    if (c.anchor.occ !== undefined) out.anchor.occ = c.anchor.occ;
    if (c.anchor.ref) out.anchor.ref = c.anchor.ref;
  }
  return out;
}
