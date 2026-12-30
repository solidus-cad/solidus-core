import { strToU8, zipSync } from "fflate";
import { newId, type CommentAnchor } from "@solidus-cad/sdk";
import { openFile } from "@app/docfiles/documents.ts";
import { docFile, dropMemoryFiles, forgetDocFile, putMemoryFile } from "@app/docfiles/fs.ts";
import { join } from "@app/docfiles/path.ts";
import { libraryAccess } from "@app/host.ts";
import { server } from "@app/share/phone.ts";
import { markReadOnly } from "@app/share/receive.ts";
import { setCommentSink, showLocally } from "@app/viewer/comments.ts";
import { confirmLoad } from "@app/viewer/memoryPrompt.ts";
import { activate, ws } from "@app/workspace.ts";
import { contentFiles } from "../engine/content.ts";
import { commentsOf } from "../engine/team.ts";
import { MAIN, type Actor, type DocKind } from "../engine/types.ts";
import type { ProjectState } from "../engine/ops.ts";
import { tt } from "./texts.ts";
import { listCommunity, listOnline, ServerProjectBackend, type CommunityProject, type OnlineProject, type ProjectApi } from "./server-backend.ts";

/**
 * Online projects in the viewer mode (phone): list of the account's projects and of the public ones, and opening of a
 * document read-only straight from the server — the head of its main branch and the documents it references, read
 * into memory, without a working copy (no folder on a phone), without reservations nor proposals. Comments written
 * on the document go to the project's thread of that document.
 */

/** Server API: the account's when signed in, else the configured server (public projects, anonymous). */
export function viewerApi(): ProjectApi {
  const a = libraryAccess();
  return { url: a?.url || server() || "", token: () => a?.accessToken() ?? null };
}

export const viewerSignedIn = (): boolean => !!libraryAccess()?.url && !!libraryAccess()?.accessToken();

export const listMine = (): Promise<OnlineProject[]> => listOnline(viewerApi(), "mine");
export const listPublic = (): Promise<CommunityProject[]> => listCommunity(viewerApi(), { lang: navigator.language.slice(0, 2) });

export interface ViewerDoc {
  id: string;
  name: string;
  kind: DocKind;
  path: string;
  /** Head version of the main branch (null: never published). */
  head: string | null;
}

export interface ViewerProject {
  id: string;
  name: string;
  docs: ViewerDoc[];
  backend: ServerProjectBackend;
  state: ProjectState;
}

/** Project read from the server: its documents and the head of their main branch. */
export async function loadViewerProject(id: string): Promise<ViewerProject> {
  const backend = new ServerProjectBackend(`§project/${id}`, id, viewerApi());
  const state = await backend.load();
  const docs = state.project.documents.map((d) => ({ id: d.id, name: d.name, kind: d.kind, path: d.path, head: state.refs[d.id]?.branches[MAIN]?.head ?? null }));
  return { id, name: state.project.name, docs, backend, state };
}

/** Viewable kinds (CAM programs and the like stay on the computer). */
export const viewable = (d: ViewerDoc): boolean => !!d.head && (d.kind === "part" || d.kind === "assembly" || d.kind === "drawing");

/** Files of a document version (zip of the native format), keyed by the path it is opened from. */
async function fetchDoc(p: ViewerProject, d: ViewerDoc, base: string): Promise<{ zip: Uint8Array; refs: string[] }> {
  const v = await p.backend.getVersion(d.id, d.head!);
  if (!v) throw new Error(`version ${d.head}`);
  const obj = await p.backend.getObject(v.content);
  const files = contentFiles(obj, d.path, d.id, (rel) => join(base, rel));
  const refs = ((obj.files["references.json"] as { references?: { path?: string; outside?: boolean }[] } | undefined)?.references ?? []).filter((r) => !r.outside && r.path).map((r) => r.path!);
  return { zip: zipSync(Object.fromEntries(Object.entries(files).map(([k, s]) => [k, strToU8(s)])), { level: 1 }), refs };
}

/**
 * Opens a document of the project read-only: it and every document it references (assembly → parts, drawing → model)
 * are read into memory under a path no folder can have, opened, then detached from these files. Returns its id.
 */
export async function openViewerDoc(p: ViewerProject, docId: string): Promise<string | null> {
  const doc = p.docs.find((d) => d.id === docId);
  if (!doc || !doc.head) return null;
  const base = `§project/${p.id}`;
  const byPath = new Map(p.docs.map((d) => [d.path, d]));
  const done = new Set<string>();
  const queue = [doc];
  try {
    let bytes = 0;
    while (queue.length) {
      const d = queue.shift()!;
      if (done.has(d.id) || !d.head) continue;
      done.add(d.id);
      const { zip, refs } = await fetchDoc(p, d, base);
      bytes += zip.length;
      putMemoryFile(join(base, d.path), zip);
      for (const r of refs) {
        const next = byPath.get(r);
        if (next && !done.has(next.id)) queue.push(next);
      }
    }
    // Phone: a project too large for the device is opened only if the user confirms (the parts are recomputed here).
    const parts = [...done].filter((id) => p.docs.find((d) => d.id === id)?.kind === "part").length;
    if (!(await confirmLoad({ bytes, parts }))) return null;
    const id = await openFile(join(base, doc.path));
    const opened: string[] = [];
    for (const e of ws.entries) {
      const file = docFile(e.id);
      if (!file?.startsWith(base)) continue;
      opened.push(e.id);
      const pd = byPath.get(file.slice(base.length).replace(/^[/\\]+/, ""));
      forgetDocFile(e.id);
      // Comments: the thread of the document in the project (account needed to write in it).
      if (pd) setCommentSink(e.id, { send: (c) => sendProjectComment(p, pd.id, c) });
    }
    markReadOnly(opened, tt("viewer.readOnly"));
    if (id) {
      activate(id);
      showThread(p, doc.id);
    }
    return id;
  } finally {
    dropMemoryFiles(base);
  }
}

/** Comments of the project's thread of the document, shown in it (not saved: the viewer never saves). */
function showThread(p: ViewerProject, docId: string): void {
  for (const c of commentsOf(p.state.team, docId)) {
    if (c.deleted) continue;
    showLocally({ id: c.id, text: c.text, author: c.author, at: c.created, ...(c.anchor ? { anchor: c.anchor as CommentAnchor } : {}) });
  }
}

async function sendProjectComment(p: ViewerProject, docId: string, c: { id: string; text: string; anchor?: CommentAnchor }): Promise<boolean> {
  if (!viewerSignedIn()) return false;
  const id = /^[A-Za-z0-9_-]{1,64}$/.test(c.id) ? c.id : newId();
  // The server names the author after the account (the name typed on the phone is not needed).
  const s = await p.backend.run({ type: "comment", comment: { id, node: docId, text: c.text, ...(c.anchor ? { anchor: c.anchor } : {}) } }, { name: "" } as unknown as Actor, []);
  p.state = s;
  return true;
}
