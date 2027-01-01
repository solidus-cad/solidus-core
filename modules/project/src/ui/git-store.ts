import { createSignal } from "solid-js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { onDocWritten, reloadFile } from "@app/docfiles/documents.ts";
import { docAtPath, docFs, fileOnDisk, setUnfoldedReader } from "@app/docfiles/fs.ts";
import { extname, join } from "@app/docfiles/path.ts";
import { invokeDesktop, isDesktop } from "@app/desktop.ts";
import { saveBlob } from "@app/files.ts";
import { setMessage } from "@app/store.ts";
import { isDirty } from "@app/workspace.ts";
import {
  checkUnfolded,
  describeConflicts,
  foldArchive,
  foldedPath,
  GITATTRIBUTES,
  GitError,
  GITIGNORE,
  GitRepo,
  mergeLines,
  PENDING_TAGS_FILE,
  prettyJson,
  PROJECT_FILE,
  TAG_MESSAGE_FILE,
  TAG_ARCHIVE_FILE,
  contentHash,
  documentOf,
  objectFromFolderZip,
  type ContentObject,
  untaggedVersions,
  versionFile,
  versionTagMessage,
  versionTagName,
  refsFile,
  reservationFile,
  sameArchive,
  taskFile,
  TEAM_FILE,
  commentFile,
  commentIdsFile,
  PAGE_IDS_FILE,
  pageMetaFile,
  UNFOLD_MANIFEST,
  unfoldArchive,
  unfoldedFileList,
  unfoldedPath,
  validRemoteUrl,
  newReadme,
  withReadmeBlock,
  type ConflictItem,
  type DocIssue,
  type FolderReader,
  type GitCommit,
  type GitResult,
  type GitStatus,
  type Version,
} from "../engine/index.ts";
import { backend, busy, currentUser, errorText, fixNumbers, fullPath, headVersion, openOrCreateAt, project, projectRel, refresh, state, versions } from "./store.ts";
import { addCachedDerived, gitLinked, putDerived } from "./derived-cache.ts";
import { checkAfterMerge } from "./merge-check.ts";
import { tt } from "./texts.ts";
import { gitPlanAfterCreate, type AutoGit } from "./git-setup.ts";

/**
 * Project git (hybrid storage): the documents are kept unfolded (`Name.vpart.d/`, readable JSON) next to their archive,
 * which git ignores; the project data of `.cadycam/` is plain JSON already. Every platform unfolds and exports; the
 * desktop app also runs the system git (commit, pull, push, clone, conflicts) through its `git_run` command. The
 * cadycam server keeps what git cannot: reservations that block nothing yet are seen at once, tasks, votes, real time.
 */

export interface GitView {
  /** System git found (desktop); false on the web. */
  available: boolean;
  repo: boolean;
  status: GitStatus | null;
  log: GitCommit[];
  remote: string;
  conflicts: ConflictItem[];
}

const [view, setView] = createSignal<GitView>({ available: false, repo: false, status: null, log: [], remote: "", conflicts: [] });
const [working, setWorking] = createSignal(false);
export { view as gitView, working as gitWorking };

/** Heavy derived data in git (LFS) or recomputed at the opening (default). */
const [keepHeavy, setKeepHeavy] = createSignal(false);
export { keepHeavy, setKeepHeavy };

export const gitSyncAvailable = (): boolean => isDesktop;

const root = (): string => backend()?.root ?? "";

function repo(): GitRepo {
  const r = root();
  return new GitRepo((args, env) => invokeDesktop<GitResult>("git_run", { root: r, args, env: env ?? null }));
}

const readRel =
  (folder: string): FolderReader =>
  async (rel) => {
    const p = join(folder, rel);
    return (await docFs.exists(p).catch(() => false)) ? docFs.read(p) : null;
  };

// --- Unfolded documents --------------------------------------------------------------------------------------------------

/** Archive of a document read from its unfolded folder (registered in docFs: a `.d` folder opens like the file). */
async function readUnfolded(path: string): Promise<Uint8Array | null> {
  const doc = foldedPath(path) ?? path;
  const folder = unfoldedPath(doc);
  if (!(await docFs.exists(join(folder, UNFOLD_MANIFEST)).catch(() => false))) return null;
  return (await foldArchive(readRel(folder), addCachedDerived)).zip;
}
setUnfoldedReader(readUnfolded);

/** Writes the unfolded folder of a document from its archive; files the new unfolding no longer has are removed. */
async function unfoldDoc(rel: string): Promise<boolean> {
  const file = fullPath(rel);
  if (!(await fileOnDisk(file))) return false;
  const files = unfoldArchive(await docFs.read(file), extname(rel), { heavy: keepHeavy() ? "keep" : "omit" });
  const folder = fullPath(unfoldedPath(rel));
  const before = await unfoldedFileList(readRel(folder));
  for (const [p, data] of Object.entries(files)) {
    const target = join(folder, p);
    // Unchanged files are left alone (dates, file watchers).
    const same = (await docFs.exists(target).catch(() => false)) && strFromU8(await docFs.read(target)) === strFromU8(data);
    if (!same) await docFs.write(target, data);
  }
  for (const p of before) if (!files[p]) await docFs.remove?.(join(folder, p)).catch((e) => console.warn("unfolded file not removed:", p, e));
  return true;
}

/**
 * A part saved in a git-linked project: its derived data (mesh, exact shape, thumbnail) goes to the local cache, so the
 * archive rebuilt from git after a pull or a clone gets it back when the content is the same (derived-cache.ts).
 */
onDocWritten((path) => {
  const rel = projectRel(path);
  const p = project();
  if (!p || backend()?.kind !== "local" || rel === null || !p.documents.some((d) => d.kind === "part" && d.path === rel)) return;
  void gitLinked()
    .then(async (linked) => linked && (await putDerived(await docFs.read(path))))
    // Cache only (rebuilt on demand): the save itself is done.
    .catch((e) => console.warn("derived cache:", path, e));
});

/**
 * README.md of the project root: written once if there is none (name, « Open in cadycam » badge once the repository
 * has a remote); afterwards only the block between its cadycam markers is refreshed, the rest is the user's.
 */
async function writeReadme(remote: string): Promise<void> {
  const p = fullPath("README.md");
  const current = (await docFs.exists(p).catch(() => false)) ? strFromU8(await docFs.read(p)) : null;
  const next = current === null ? newReadme(project()?.name ?? "", remote || null) : withReadmeBlock(current, remote || null);
  if (next !== current) await docFs.write(p, strToU8(next));
}

/** `.gitattributes` and `.gitignore` of the project root (lines the user added are kept), and the README. */
async function writeRepoFiles(): Promise<void> {
  await writeReadme(view().remote).catch((e) => console.warn("README:", e));
  for (const [name, wanted] of [
    [".gitattributes", GITATTRIBUTES],
    [".gitignore", GITIGNORE],
  ] as const) {
    const p = fullPath(name);
    const current = (await docFs.exists(p).catch(() => false)) ? strFromU8(await docFs.read(p)) : null;
    const next = mergeLines(current, wanted);
    if (next !== current) await docFs.write(p, strToU8(next));
  }
}

/** Documents of the project open with unsaved changes (their last saved state is what gets unfolded). */
export function unsavedCount(): number {
  const p = project();
  if (!p) return 0;
  return p.documents.filter((d) => {
    const id = docAtPath(fullPath(d.path));
    return id && isDirty(id);
  }).length;
}

/** Unfolds every document of the project and writes the git files of the root. */
export async function unfoldProject(): Promise<number> {
  const p = project();
  if (!p) return 0;
  await writeRepoFiles();
  let n = 0;
  for (const d of p.documents) if (await unfoldDoc(d.path)) n++;
  return n;
}

/**
 * After a pull or a clone: each document whose unfolded folder differs from its archive (or has no archive yet) gets
 * its archive written again from the folder, and is reloaded if it is open (unless it has unsaved changes). The folder is
 * checked first (check.ts): a broken structure (id listed twice, lost file, conflict markers) is not folded; then the
 * documents rebuilt are recomputed and checked (merge-check.ts), the report shown if one has a problem.
 */
export async function materializeProject(): Promise<number> {
  const p = project();
  if (!p) return 0;
  let n = 0;
  const changed: string[] = [];
  const before: Record<string, DocIssue[]> = {};
  for (const d of p.documents) {
    const folder = fullPath(unfoldedPath(d.path));
    if (!(await docFs.exists(join(folder, UNFOLD_MANIFEST)).catch(() => false))) continue;
    try {
      const issues = await checkUnfolded(readRel(folder));
      if (issues.length) before[d.id] = issues;
      if (issues.some((i) => i.blocking)) continue;
      const { zip } = await foldArchive(readRel(folder), addCachedDerived);
      const file = fullPath(d.path);
      if ((await fileOnDisk(file)) && sameArchive(await docFs.read(file), zip, true)) continue;
      await docFs.write(file, zip);
      n++;
      changed.push(d.id);
      if (docAtPath(file)) await reloadFile(file);
    } catch (e) {
      setMessage(`${d.name}: ${errorText(e)}`);
    }
  }
  if (changed.length || Object.keys(before).length) await checkAfterMerge(changed, before).catch((e) => (setMessage(errorText(e)), []));
  return n;
}

// --- Export (web and desktop) ----------------------------------------------------------------------------------------

/** The project as a zip ready for `git init`: unfolded documents, project files, `.gitattributes`, `.gitignore`. */
export async function exportGitZip(): Promise<void> {
  const p = project();
  const s = state();
  if (!p || !s) return;
  await run(async () => {
    const out: Record<string, Uint8Array> = { ".gitattributes": strToU8(GITATTRIBUTES), ".gitignore": strToU8(GITIGNORE) };
    const copy = async (rel: string) => {
      const f = fullPath(rel);
      if (await docFs.exists(f).catch(() => false)) out[rel] = await docFs.read(f);
    };
    await copy(PROJECT_FILE);
    await copy(TEAM_FILE);
    for (const d of p.documents) {
      await copy(refsFile(d.id));
      await copy(reservationFile(d.id));
      const file = fullPath(d.path);
      const zip = (await fileOnDisk(file)) ? await docFs.read(file) : await readUnfolded(file);
      if (!zip) continue;
      for (const [rel, data] of Object.entries(unfoldArchive(zip, extname(d.path), { heavy: keepHeavy() ? "keep" : "omit" }))) out[`${unfoldedPath(d.path)}/${rel}`] = data;
    }
    for (const id of Object.keys(s.team?.tasks ?? {})) await copy(taskFile(id));
    for (const [key, th] of Object.entries(s.team?.threads ?? {})) {
      await copy(commentIdsFile(key));
      for (const c of th.comments) await copy(commentFile(key, c.id));
    }
    // Discussion and wiki pages: their Markdown and their metadata (history of the wiki included).
    await copy(PAGE_IDS_FILE);
    for (const pg of Object.values(s.team?.pages ?? {})) {
      await copy(pageMetaFile(pg.id));
      await copy(pg.path);
    }
    await saveBlob(zipSync(out, { level: 6 }), `${p.name || "project"}-git`, "application/zip", ".zip");
  });
}

/** Web and desktop: unfolds the documents into the project folder (no git needed). */
export async function unfoldInFolder(): Promise<void> {
  await run(async () => {
    const n = await unfoldProject();
    setMessage(tt("git.unfolded").replace("{n}", String(n)));
  });
}

// --- Git (desktop) -----------------------------------------------------------------------------------------------------

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (working() || busy()) return undefined;
  setWorking(true);
  try {
    return await fn();
  } catch (e) {
    setMessage(gitErrorText(e));
    return undefined;
  } finally {
    setWorking(false);
  }
}

export function gitErrorText(e: unknown): string {
  if (e instanceof GitError) {
    if (e.code === "refused") return tt("git.err.refused");
    if (e.code === "dirty") return tt("git.err.dirty");
    if (e.code === "conflict") return tt("git.err.conflict");
    return `${tt("git.err.failed")} ${e.detail.split("\n").slice(-3).join(" ")}`.trim();
  }
  return errorText(e);
}

/** Reads the state of the repository (desktop): git found, repository, status, history, remote. */
export async function loadGit(): Promise<void> {
  if (!isDesktop || !backend() || backend()!.kind !== "local") return void setView({ available: false, repo: false, status: null, log: [], remote: "", conflicts: [] });
  const version = await invokeDesktop<string | null>("git_version").catch(() => null);
  if (!version) return void setView({ ...view(), available: false });
  const r = repo();
  const isRepo = await r.isRepo().catch(() => false);
  if (!isRepo) return void setView({ available: true, repo: false, status: null, log: [], remote: "", conflicts: [] });
  // A clone or a pull brought heads whose versions are not here yet: rebuilt from the version tags.
  if (missingHeads()) await rebuildFromTags(r).catch(() => 0);
  const [status, log, remotes] = await Promise.all([r.status(), r.log(30), r.remotes().catch(() => ({}) as Record<string, string>)]);
  setView({ available: true, repo: true, status, log, remote: remotes.origin ?? "", conflicts: describeConflicts(status.conflicts, project()) });
}

const author = () => ({ name: currentUser() });

// --- Versions as tags (git is the history) -------------------------------------------------------------------------------

const readJsonFile = async <T>(rel: string, fallback: T): Promise<T> => {
  const p = fullPath(rel);
  try {
    return (await docFs.exists(p)) ? (JSON.parse(strFromU8(await docFs.read(p))) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** Heads of branches whose version is not known here (after a clone or a pull, before the tags are read). */
function missingHeads(): boolean {
  const s = state();
  if (!s) return false;
  const known = versions();
  return Object.values(s.refs).some((r) => Object.values(r.branches).some((b) => !!b.head && !known[b.head]));
}

/** Writes the versions and objects of the version tags missing from `.cadycam/` (a derived cache); count written. */
async function rebuildFromTags(r: GitRepo): Promise<number> {
  const b = backend();
  if (!b) return 0;
  let n = 0;
  for (const t of await r.versionTags()) {
    const vp = fullPath(versionFile(t.version.docId, t.version.id));
    if (!(await b.hasObject(t.version.content))) {
      const obj = t.object ?? (await objectAtTag(r, t.tag, t.folder!, t.version));
      if (obj) await b.putObject(t.version.content, obj);
    }
    if (await docFs.exists(vp).catch(() => false)) continue;
    await docFs.write(vp, strToU8(prettyJson(t.version)));
    n++;
  }
  if (n) await refresh();
  return n;
}

/**
 * Object of a version rebuilt from the unfolded folder of its document at the tagged commit; null when the folder is
 * missing there or its content does not hash to the version's.
 */
async function objectAtTag(r: GitRepo, tag: string, folder: string, v: Version): Promise<ContentObject | null> {
  const p = fullPath(TAG_ARCHIVE_FILE);
  await docFs.write(p, new Uint8Array()); // git does not make the cache folder (not in a fresh clone)
  try {
    if (!(await r.archiveAt(tag, folder))) return null;
    const zip = unzipSync(await docFs.read(p));
    const kind = documentOf(project()!, v.docId)?.kind ?? kindOfExt(folder);
    const obj = await objectFromFolderZip(zip, folder, v.docId, kind, projectRel);
    return obj && (await contentHash(obj)) === v.content ? obj : null;
  } catch {
    return null;
  } finally {
    await docFs.remove?.(p).catch(() => undefined);
  }
}

const kindOfExt = (folder: string): string => {
  const e = extname(foldedPath(folder) ?? "").toLowerCase();
  return e === ".vasm" ? "assembly" : e === ".vdrw" ? "drawing" : e === ".vcam" ? "cam" : "part";
};

/**
 * Tags HEAD with version `v`: the tag holds the version metadata and the unfolded folder of its document in the
 * commit, whose content is checked right away from the commit itself; a version whose content the commit does not
 * hold (an older version of the document, a change saved since) keeps its object in the tag.
 */
async function writeTag(r: GitRepo, name: string, v: Version): Promise<void> {
  const b = backend();
  const doc = documentOf(project()!, v.docId);
  if (!b) return;
  if (doc) {
    const folder = unfoldedPath(doc.path);
    await docFs.write(fullPath(TAG_MESSAGE_FILE), strToU8(versionTagMessage(v, { folder })));
    await r.tag(name, author());
    if (await objectAtTag(r, name, folder, v)) return;
  }
  await docFs.write(fullPath(TAG_MESSAGE_FILE), strToU8(versionTagMessage(v, await b.getObject(v.content))));
  await r.tag(name, author());
}

/** Tags HEAD with every known version not tagged yet; the tags made are pending until pushed. */
async function tagNewVersions(r: GitRepo): Promise<number> {
  const all = Object.values(versions());
  const byId = new Map(all.map((v) => [v.id, v]));
  const tagged = new Set((await r.versionTags()).map((t) => t.version.id));
  const pending = new Set(await readJsonFile<string[]>(PENDING_TAGS_FILE, []));
  let n = 0;
  for (const v of untaggedVersions(all, tagged)) {
    const name = versionTagName(v, byId);
    await writeTag(r, name, v);
    pending.add(name);
    n++;
  }
  if (n) await docFs.write(fullPath(PENDING_TAGS_FILE), strToU8(JSON.stringify([...pending])));
  return n;
}

/** Before a push: pending tags that a rebase left on a commit no longer in the branch are made again on HEAD. */
async function retagPending(r: GitRepo): Promise<string[]> {
  const pending = await readJsonFile<string[]>(PENDING_TAGS_FILE, []);
  if (!pending.length) return [];
  const away = new Set(await r.unmergedTags());
  const byTag = new Map((await r.versionTags()).map((t) => [t.tag, t.version]));
  for (const name of pending) {
    const v = byTag.get(name);
    if (v && away.has(name)) await writeTag(r, name, v);
  }
  return pending;
}

/** Commit of everything (the derived folders out of the index), then the tags of the new versions. */
async function commitAndTag(r: GitRepo, message: string): Promise<boolean> {
  await r.untrackDerived();
  await r.run(["add", "-A", "--", "."]);
  const ok = await r.commitAll(message, author(), versionsOf(await r.status()));
  if (ok || (await r.log(1)).length) await tagNewVersions(r);
  return ok;
}

/** Init: repository, git files, documents unfolded, first commit. */
export async function initRepo(): Promise<void> {
  await run(async () => {
    const r = repo();
    await r.init("main");
    await unfoldProject();
    await commitAndTag(r, tt("git.firstCommit").replace("{name}", project()?.name ?? ""));
  });
  await loadGit();
}

/**
 * Right after File › New project: the repository made the way « Create the git repository » does (git files, documents
 * unfolded, first commit authored by the account), when the desktop app finds the system git and the folder is not in a
 * repository already (then it is kept as it is). Never fails the creation: what happened is returned, to be told.
 */
export async function autoInitRepo(): Promise<AutoGit> {
  const b = backend();
  const gitFound = isDesktop && b?.kind === "local" ? !!(await invokeDesktop<string | null>("git_version").catch(() => null)) : false;
  const r = repo();
  const insideRepo = gitFound ? await r.isRepo().catch(() => false) : false;
  const plan = gitPlanAfterCreate({ desktop: isDesktop, local: b?.kind === "local", gitFound, insideRepo });
  if (plan !== "init") {
    if (plan === "reuse") await loadGit().catch(() => undefined);
    return plan === "reuse" ? "existing" : plan;
  }
  setWorking(true);
  try {
    await r.init("main");
    await unfoldProject();
    await commitAndTag(r, tt("git.firstCommit").replace("{name}", project()?.name ?? ""));
  } catch (e) {
    console.warn("git init of the new project:", e);
    return "failed";
  } finally {
    setWorking(false);
  }
  await loadGit().catch(() => undefined);
  return "created";
}

/** Versions recorded with a commit: heads of main of the documents whose refs changed. */
function versionsOf(status: GitStatus): { docId: string; version: string }[] {
  const out: { docId: string; version: string }[] = [];
  for (const f of status.files) {
    const m = /^\.cadycam\/refs\/([^/]+)\.json$/.exec(f.path);
    const v = m ? headVersion(m[1]!) : undefined;
    if (m && v) out.push({ docId: m[1]!, version: v.id });
  }
  return out;
}

export async function commit(message: string): Promise<boolean> {
  const done = await run(async () => {
    const r = repo();
    await unfoldProject();
    const ok = await commitAndTag(r, message);
    setMessage(tt(ok ? "git.committed" : "git.nothing"));
    return ok;
  });
  await loadGit();
  return !!done;
}

export async function setRemote(url: string): Promise<boolean> {
  if (!validRemoteUrl(url)) return (setMessage(tt("git.err.url")), false);
  const ok = await run(async () => (await repo().setRemote(url), await writeReadme(url), true));
  await loadGit();
  return !!ok;
}

const branch = () => view().status?.branch || "main";

/** Pull: refused while there are changes not committed; conflicts are shown for resolution. */
export async function pullRepo(mode: "ff-only" | "rebase"): Promise<void> {
  await run(async () => {
    const r = repo();
    await unfoldProject();
    if ((await r.status()).files.length) throw new GitError("dirty");
    const { conflicts } = await r.pull(mode, "origin", branch(), author());
    if (conflicts.length) {
      setView({ ...view(), conflicts: describeConflicts(conflicts, project()) });
      setMessage(tt("git.conflicts").replace("{n}", String(conflicts.length)));
      return;
    }
    await afterPull();
  });
  await loadGit();
}

async function afterPull(): Promise<void> {
  await refresh();
  await rebuildFromTags(repo()).catch(() => 0);
  const n = await materializeProject();
  await refresh();
  // Two members numbered a document at the same time: the unpublished one gets a new number.
  const renumbered = await fixNumbers().catch(() => 0);
  setMessage(tt("git.pulled").replace("{n}", String(n)) + (renumbered ? ` · ${tt("naming.renumbered").replace("{n}", String(renumbered))}` : ""));
}

export async function pushRepo(): Promise<void> {
  await run(async () => {
    const st = view().status;
    const r = repo();
    try {
      const pending = await retagPending(r);
      await r.push("origin", branch(), !st?.upstream);
      if (pending.length) await docFs.write(fullPath(PENDING_TAGS_FILE), strToU8("[]"));
      setMessage(tt("git.pushed"));
    } catch (e) {
      // Someone pushed first (maybe took the same part): pull, then push again.
      if (e instanceof GitError && /rejected|fetch first|non-fast-forward/i.test(e.detail)) setMessage(tt("git.err.rejected"));
      else throw e;
    }
  });
  await loadGit();
}

/**
 * Local branch put back on its remote one (a proposal refused on the forge): refused with changes not committed,
 * `fetch origin`, `reset --keep origin/<branch>` (never --hard), then the documents read again. Tags are kept.
 */
export async function resetToOrigin(): Promise<boolean> {
  const done = await run(async () => {
    const r = repo();
    await unfoldProject();
    if ((await r.status()).files.length) throw new GitError("dirty");
    await r.fetch("origin");
    await r.resetKeep("origin", branch());
    await afterPull();
    return true;
  });
  await loadGit();
  return !!done;
}

/** Push of HEAD to the pull request branch of a proposal (level 2), with its version tags. */
export async function pushProposalBranch(name: string): Promise<void> {
  const r = repo();
  await retagPending(r);
  await r.pushHeadTo("origin", name);
}

export async function resolveConflict(path: string, keep: "mine" | "theirs"): Promise<void> {
  await run(async () => {
    await repo().resolve(path, keep);
    setView({ ...view(), conflicts: view().conflicts.filter((c) => c.path !== path) });
  });
}

/** Every conflict resolved: the rebase goes on, the documents are rebuilt from their folders. */
export async function continueAfterConflicts(): Promise<void> {
  await run(async () => {
    const r = repo();
    await r.continue(author());
    const left = (await r.status()).conflicts;
    if (left.length) {
      setView({ ...view(), conflicts: describeConflicts(left, project()) });
      return;
    }
    await afterPull();
  });
  await loadGit();
}

export async function abortPull(): Promise<void> {
  await run(() => repo().abort());
  await loadGit();
}

/** Repository name of a URL (`…/robot.git` → `robot`). */
export const repoName = (url: string): string =>
  url
    .trim()
    .replace(/\.git\/?$/, "")
    .split(/[/:]/)
    .filter(Boolean)
    .pop()
    ?.replace(/[^\w.-]+/g, "-") || "project";

/**
 * Opens a third-party repository (GitHub, GitLab, Gitea, Codeberg, self-hosted): cloned into a new folder of the
 * chosen folder, then opened as a project (a `.cadycam/` is created if it has none yet); documents rebuilt from their
 * unfolded folders. Credentials stay with the system git (credential helper, ssh agent): nothing is stored here.
 */
export async function cloneRepo(url: string): Promise<boolean> {
  if (!validRemoteUrl(url)) return (setMessage(tt("git.err.url")), false);
  const parent = await docFs.pickExtractDir(tt("git.cloneTitle"));
  if (parent === null) return false;
  const ok = await run(async () => {
    const dest = join(parent, repoName(url));
    const r = await invokeDesktop<GitResult>("git_clone", { dest, url: url.trim() });
    if (r.code !== 0) throw new GitError("failed", (r.stderr || r.stdout).trim());
    if (!(await openOrCreateAt(dest, repoName(url)))) return false;
    await materializeProject();
    await refresh();
    await rebuildFromTags(repo()).catch(() => 0);
    setMessage(tt("git.cloned").replace("{name}", repoName(url)));
    return true;
  });
  await loadGit();
  return !!ok;
}
