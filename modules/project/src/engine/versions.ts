// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { canonicalJson, sha256Hex } from "./hash.ts";
import { FORK_PREFIX, MAIN, PROJECT_FORMAT, ProjectError, type Actor, type Branch, type BranchStatus, type ContentObject, type DocRefs, type Version } from "./types.ts";

/**
 * Versions and branches of a document. A version is a commit: content hash + parents + author + message + date +
 * branch, identified by the hash of all of it. A branch points to its last version (head); publishing on a branch
 * requires its head as parent (otherwise someone published meanwhile: "stale").
 */

/** Hash of a content object: the same content published twice is stored once. */
export const contentHash = (obj: ContentObject): Promise<string> => sha256Hex(canonicalJson(obj));

export type VersionInput = Omit<Version, "id" | "format">;

/** New version (its id is the hash of its metadata). */
export async function newVersion(input: VersionInput): Promise<Version> {
  const meta = { format: PROJECT_FORMAT, ...input, parents: [...input.parents] };
  return { ...meta, id: await sha256Hex(canonicalJson(meta)) };
}

export function readVersion(raw: unknown): Version {
  const v = raw as Partial<Version> | null;
  if (!v || typeof v.id !== "string" || typeof v.docId !== "string" || typeof v.content !== "string" || !Array.isArray(v.parents)) throw new ProjectError("bad-format", "version");
  return v as Version;
}

export function readRefs(raw: unknown): DocRefs {
  const r = raw as Partial<DocRefs> | null;
  if (!r || typeof r.docId !== "string" || !r.branches || typeof r.branches !== "object") throw new ProjectError("bad-format", "refs");
  return { format: r.format ?? PROJECT_FORMAT, docId: r.docId, branches: r.branches };
}

// --- Branch names --------------------------------------------------------------------------------------------------

/** "Essai allègement" → "essai-allegement" (ASCII, file-name safe). */
export function slug(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 40);
}

/** Segments of letters, digits, `.`, `_`, `-` separated by `/` (also a path under `.cadycam/work/`). */
export const validBranchName = (name: string): boolean =>
  name.length > 0 && name.length <= 120 && name.split("/").every((seg) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(seg) && !seg.endsWith("."));

/** Personal branch of `author`: `fork/<author>/<name>`. */
export const forkBranchName = (author: string, name: string): string => `${FORK_PREFIX}${slug(author) || "anonymous"}/${slug(name) || "fork"}`;

export const isForkBranch = (name: string): boolean => name.startsWith(FORK_PREFIX);

/** Author part of a fork branch name, if it is one. */
export const forkAuthor = (name: string): string | null => (isForkBranch(name) ? (name.split("/")[1] ?? null) : null);

// --- Refs --------------------------------------------------------------------------------------------------------------

/** Branches of a new document: main only, nothing published. */
export function newRefs(docId: string, actor: Actor): DocRefs {
  return { format: PROJECT_FORMAT, docId, branches: { [MAIN]: { name: MAIN, head: null, from: null, createdAt: actor.now, createdBy: actor.user, fork: false, status: "active" } } };
}

export const headOf = (refs: DocRefs, branch = MAIN): string | null => refs.branches[branch]?.head ?? null;

/** Branches, main first, then by creation date. */
export const branchList = (refs: DocRefs): Branch[] =>
  Object.values(refs.branches).sort((a, b) => (a.name === MAIN ? -1 : b.name === MAIN ? 1 : a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name)));

/** Publishes `v` on its branch: its first parent must be the head of the branch. */
export function publishVersion(refs: DocRefs, v: Version): DocRefs {
  if (v.docId !== refs.docId) throw new ProjectError("unknown-document", v.docId);
  const b = refs.branches[v.branch];
  if (!b) throw new ProjectError("unknown-branch", v.branch);
  if (b.status === "merged" || b.status === "abandoned") throw new ProjectError("closed-branch", v.branch);
  if ((v.parents[0] ?? null) !== b.head) throw new ProjectError("stale", v.branch);
  return { ...refs, branches: { ...refs.branches, [v.branch]: { ...b, head: v.id } } };
}

/** New branch starting at version `from` (default: head of main). */
export function createBranch(refs: DocRefs, name: string, actor: Actor, opts: { from?: string | null; fork?: boolean } = {}): DocRefs {
  if (!validBranchName(name) || name === MAIN) throw new ProjectError("bad-branch-name", name);
  if (refs.branches[name]) throw new ProjectError("duplicate-branch", name);
  const from = opts.from === undefined ? headOf(refs) : opts.from;
  const branch: Branch = { name, head: from, from, createdAt: actor.now, createdBy: actor.user, fork: opts.fork ?? isForkBranch(name), status: "active" };
  return { ...refs, branches: { ...refs.branches, [name]: branch } };
}

/** Proposal (L7) and its outcome. Main cannot be proposed or closed. */
export function setBranchStatus(refs: DocRefs, name: string, status: BranchStatus): DocRefs {
  const b = refs.branches[name];
  if (!b) throw new ProjectError("unknown-branch", name);
  if (name === MAIN && status !== "active") throw new ProjectError("bad-branch-name", name);
  return { ...refs, branches: { ...refs.branches, [name]: { ...b, status } } };
}

// --- History -----------------------------------------------------------------------------------------------------------

/**
 * Versions reachable from `heads` through their parents, newest first (date, then id). Versions that cannot be read
 * (`get` returns undefined) end their line.
 */
export function history(get: (id: string) => Version | undefined, heads: readonly (string | null)[]): Version[] {
  const seen = new Set<string>();
  const out: Version[] = [];
  const stack = heads.filter((h): h is string => !!h);
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const v = get(id);
    if (!v) continue;
    out.push(v);
    stack.push(...v.parents);
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

/** Is `ancestor` reachable from `id` through the parents (or equal)? */
export function isAncestor(get: (id: string) => Version | undefined, ancestor: string, id: string): boolean {
  return history(get, [id]).some((v) => v.id === ancestor);
}

/** Versions that `id` lacks to reach `head` (newer versions on the branch): 0 when up to date. */
export function versionsBehind(get: (id: string) => Version | undefined, id: string, head: string | null): number {
  if (!head || head === id) return 0;
  const older = new Set(history(get, [id]).map((v) => v.id));
  return history(get, [head]).filter((v) => !older.has(v.id)).length;
}
