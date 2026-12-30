// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { shortId, sha256Hex } from "./hash.ts";
import { slug } from "./versions.ts";
import type { ContentObject, DocKind } from "./types.ts";

/**
 * Content of a version and the paths of `.cadycam/`. A document archive (.vpart, .vasm…) holds JSON files and derived
 * data (thumbnail, exact shape, mesh, checkpoints); a version keeps its top-level JSON files only, as plain JSON:
 * readable, diffable, and the same document gives the same hash wherever its file lies. The paths of the references
 * of an assembly are stored relative to the project folder, and written back relative to the file they go into.
 */

export const PROJECT_DIR = ".cadycam";
export const PROJECT_FILE = `${PROJECT_DIR}/project.json`;
/** Older single file of the reservations: still read, emptied once they are moved to one file per document. */
export const RESERVATIONS_FILE = `${PROJECT_DIR}/reservations.json`;
export const reservationFile = (docId: string) => `${PROJECT_DIR}/reservations/${docId}.json`;
/**
 * Team follow-up (team.ts): index, one file per task, one file per comment (`comments/<threadKey>/<id>.json`) with the
 * ids of the thread in `comments/<threadKey>/ids.txt` (one per line, merged by union in git: two people who answer the
 * same thread never conflict). The older single file per thread (`threadFile`) is read and moved on opening.
 */
export const TEAM_FILE = `${PROJECT_DIR}/team.json`;
export const taskFile = (id: string) => `${PROJECT_DIR}/tasks/${id}.json`;
/** Older layout: one file per thread. */
export const threadFile = (key: string) => `${PROJECT_DIR}/comments/${key}.json`;
export const commentFile = (key: string, id: string) => `${PROJECT_DIR}/comments/${key}/${id}.json`;
export const commentIdsFile = (key: string) => `${PROJECT_DIR}/comments/${key}/ids.txt`;

/** Ids of `ids.txt` (a union merge may repeat a line or leave a blank one; anything that is not an id is skipped). */
export function parseCommentIds(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[A-Za-z0-9_-]{1,64}$/.test(l)))];
}

/** `ids.txt`: one id per line, sorted, final newline. */
export const commentIdsText = (ids: Iterable<string>): string => `${[...new Set(ids)].sort().join("\n")}\n`;
export const refsFile = (docId: string) => `${PROJECT_DIR}/refs/${docId}.json`;
export const versionFile = (docId: string, id: string) => `${PROJECT_DIR}/versions/${docId}/${id}.json`;
export const objectFile = (hash: string) => `${PROJECT_DIR}/objects/${hash.slice(0, 2)}/${hash}.json`;
/** Working file of a branch other than main (main: the document's own path). */
export const workFile = (docId: string, branch: string, ext: string) => `${PROJECT_DIR}/work/${docId}/${branch}${ext}`;
/** Read-only copy of a version (comparison, frozen occurrence). */
export const snapshotFile = (docId: string, versionId: string, ext: string) => `${PROJECT_DIR}/snapshots/${docId}/${versionId}${ext}`;

export type ProjectPath = { kind: "work"; docId: string; branch: string } | { kind: "snapshot"; docId: string; version: string } | { kind: "internal" };

/** What a path relative to the project folder is: a branch working file, a version copy, another `.cadycam/` file, or null (a document path). */
export function parseProjectPath(rel: string): ProjectPath | null {
  const p = normalizePath(rel);
  if (!p.startsWith(`${PROJECT_DIR}/`)) return null;
  const work = /^\.cadycam\/work\/([^/]+)\/(.+)\.[A-Za-z0-9]+$/.exec(p);
  if (work) return { kind: "work", docId: work[1]!, branch: work[2]! };
  const snap = /^\.cadycam\/snapshots\/([^/]+)\/([0-9a-f]{64})\.[A-Za-z0-9]+$/.exec(p);
  if (snap) return { kind: "snapshot", docId: snap[1]!, version: snap[2]! };
  return { kind: "internal" };
}

// --- Paths (forward slashes, no I/O) --------------------------------------------------------------------------------------

export function normalizePath(p: string): string {
  const abs = p.startsWith("/");
  const out: string[] = [];
  for (const seg of p.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(seg);
  }
  const s = out.join("/");
  return abs ? `/${s}` : s;
}

export const dirOf = (p: string): string => {
  const n = normalizePath(p);
  const i = n.lastIndexOf("/");
  return i < 0 ? "" : n.slice(0, i);
};

export const joinPath = (a: string, b: string): string => normalizePath(a ? `${a}/${b}` : b);

/** Path of `to` seen from folder `from` (both relative to the same root). */
export function relativePath(from: string, to: string): string {
  const a = normalizePath(from).split("/").filter(Boolean);
  const b = normalizePath(to).split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

// --- Content objects --------------------------------------------------------------------------------------------------------

interface Ref {
  id: string;
  kind: string;
  name: string;
  path: string;
  absolute?: string;
  box?: unknown;
  /** Kept outside the project folder: written back as is. */
  outside?: boolean;
}

/** Archive entries kept in a version: top-level JSON files (document, assembly, references, module document). */
export const keptInVersion = (name: string): boolean => !name.includes("/") && name.endsWith(".json");

/**
 * Content object of a document file. `files`: parsed top-level JSON files of the archive; `fileRel`: where the file lies
 * (relative to the project folder); `toProject`: an absolute reference path → path relative to the project folder
 * (null if outside). The document id is replaced by the project id of the document.
 */
export function makeContent(kind: DocKind, ext: string, files: Record<string, unknown>, docId: string, fileRel: string, toProject: (abs: string) => string | null): ContentObject {
  const out: Record<string, unknown> = {};
  for (const [name, json] of Object.entries(files)) {
    if (!keptInVersion(name)) continue;
    out[name] = name === "references.json" ? projectRefs(json, fileRel, toProject) : withId(json, docId);
  }
  return { format: "cadycam.object", kind, ext, files: out };
}

/** Document JSON with its top-level id replaced (part, assembly, module document); other JSON unchanged. */
function withId(json: unknown, id: string): unknown {
  if (!json || typeof json !== "object" || Array.isArray(json) || typeof (json as { id?: unknown }).id !== "string") return json;
  return { ...(json as object), id };
}

function projectRefs(json: unknown, fileRel: string, toProject: (abs: string) => string | null): unknown {
  const r = json as { format?: string; references?: Ref[] } | null;
  if (!r || !Array.isArray(r.references)) return json;
  const dir = dirOf(fileRel);
  return {
    ...r,
    references: r.references.map((x): Ref => {
      const fromAbs = x.absolute ? toProject(x.absolute) : null;
      const rel = fromAbs ?? joinPath(dir, x.path);
      const inside = !!fromAbs || !rel.startsWith("..");
      return inside ? { id: x.id, kind: x.kind, name: x.name, path: rel } : { id: x.id, kind: x.kind, name: x.name, path: x.path, ...(x.absolute ? { absolute: x.absolute } : {}), outside: true };
    }),
  };
}

/**
 * Files of the archive to write for a content object at `targetRel` (relative to the project folder), the document
 * taking id `targetId`. `toAbsolute`: path relative to the project folder → path the application reads (absolute on the
 * desktop, the same on the web).
 */
export function contentFiles(obj: ContentObject, targetRel: string, targetId: string, toAbsolute: (rel: string) => string): Record<string, string> {
  const dir = dirOf(targetRel);
  const out: Record<string, string> = {};
  for (const [name, json] of Object.entries(obj.files)) {
    let v = json;
    if (name === "references.json") {
      const r = json as { references?: Ref[] };
      v = {
        ...r,
        references: (r.references ?? []).map((x) => {
          if (x.outside) return { id: x.id, kind: x.kind, name: x.name, path: x.path, ...(x.absolute ? { absolute: x.absolute } : {}) };
          return { id: x.id, kind: x.kind, name: x.name, path: relativePath(dir, x.path), absolute: toAbsolute(x.path) };
        }),
      };
    } else v = withId(json, targetId);
    out[name] = JSON.stringify(v, null, 2);
  }
  return out;
}

/** Document id of a branch working copy or of a version copy: stable from one session to the next, distinct from main. */
export async function derivedDocId(docId: string, what: { branch: string } | { version: string }): Promise<string> {
  const key = "branch" in what ? `b-${slug(what.branch.replace(/\//g, "-")).slice(0, 12)}-${shortId(await sha256Hex(what.branch))}` : `v-${what.version.slice(0, 12)}`;
  return `${docId.slice(0, 36)}-${key}`.slice(0, 64);
}
