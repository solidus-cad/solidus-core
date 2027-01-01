import { createEffect, createRoot, createSignal, on } from "solid-js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { extOf as extOfKind, kindOf, nameOf, onDocWritten, openFile, reloadFile, saveDoc, saveErrorText } from "@app/docfiles/documents.ts";
import { ask } from "@app/components/Dialog.tsx";
import { browserStorageSupported, docAtPath, docFile, docFs, fsReady, pickFromList, setDocFile, storageProjects, useBrowserStorage } from "@app/docfiles/fs.ts";
import { extname, join, normalize, relative, safeFileName } from "@app/docfiles/path.ts";
import { setDocLockSource } from "@app/edition.ts";
import { libraryAccess, requestSignIn } from "@app/host.ts";
import { userName } from "@app/profile.ts";
import { setMessage as showMessage } from "@app/store.ts";
import { activate, closeDocument, commitAsm, hideTab, isDirty, markSaved, ws } from "@app/workspace.ts";
import { invokeDesktop } from "@app/desktop.ts";
import { thumbnailOf } from "@app/docfiles/thumbnail.ts";
import {
  branchList,
  contentFiles,
  contentHash,
  derivedDocId,
  docState,
  documentAt,
  documentOf,
  forkBranchName,
  headOf,
  history,
  keptInVersion,
  MAIN,
  makeContent,
  newVersion,
  occurrenceStatus,
  parseProjectPath,
  ProjectError,
  shortId,
  snapshotFile,
  validDocId,
  validDocPath,
  workFile,
  type Branch,
  type DocRefs,
  type DocState,
  type OccurrenceStatus,
  type ProjectDocument,
  type ProjectOp,
  type ProjectState,
  type ReservationInfo,
  type Version,
  changeRequests,
  isManager,
  mergeVersion,
  namedPath,
  renumberDuplicates,
  type ChangeRequest,
  type ContentObject,
  type NamingSettings,
  tallyOf,
  diffContent,
  type ContentDiff,
  type RequestTally,
  canUpdate,
  isAncestor,
  mergeIssues,
  mergeBase,
  mergeContent,
  updateVersion,
  type DocIssue,
  type MergeConflict,
  type MergeSide,
} from "../engine/index.ts";
import { LocalProjectBackend, type ProjectBackend } from "./backend.ts";
import {
  createOnline,
  deleteOnline,
  getAllowance,
  forkOnline,
  joinOnline,
  listOnline,
  OnlineError,
  REMOTE_FILE,
  ServerProjectBackend,
  addMember as addOnlineMember,
  acceptInvitation,
  deleteInvitation,
  getOnline,
  listInvitations,
  type ReceivedInvitation,
  removeMember as removeOnlineMember,
  updateMember as updateOnlineMember,
  updateOnline,
  setOnlineDiscord,
  type OnlineProject,
  type OnlineView,
  type ProjectApi,
  type RemoteLink,
  type Visibility,
} from "./server-backend.ts";
import { tt, type ProjectKey } from "./texts.ts";
import { isOfficial, noteOfficial } from "./official-grant.ts";
import { banText } from "./moderation-text.ts";
import { parseRecent, withRecent, type RecentProject } from "./view-logic.ts";
import { privateRefusalCode, type PrivateAllowance, type PrivateRefusalCode } from "./private-allowance.ts";

/**
 * State of the Project module: the open project (local folder), the link between open documents and project
 * documents (by path: main working file, branch working file, read-only version copy), and the commands. The rules
 * are in the engine; this file does the I/O around them.
 */

// --- Clock (injected by the tests: expiry of reservations) ----------------------------------------------------------

const [clockRev, setClockRev] = createSignal(0);
let clock: () => Date = () => new Date();
/** Replaces the clock (tests); null: the real one. */
export function setProjectClock(fn: (() => Date) | null): void {
  clock = fn ?? (() => new Date());
  setClockRev((n) => n + 1);
}
/** Current date, ISO (reactive to a clock change). */
export const nowIso = (): string => (clockRev(), clock().toISOString());

// --- Identity -------------------------------------------------------------------------------------------------------------

/**
 * Author of versions and reservations: the user name of the profile; in an online project, the name of the account in
 * that project (the server checks it).
 */
export const currentUser = (): string => backend()?.userName || userName().trim() || tt("anonymous");
const actor = () => ({ user: currentUser(), now: nowIso() });

// --- State ------------------------------------------------------------------------------------------------------------------

const [backend, setBackend] = createSignal<ProjectBackend | null>(null);
const [state, setState] = createSignal<ProjectState | null>(null);
const [versions, setVersions] = createSignal<Record<string, Version>>({});
const [busy, setBusy] = createSignal(false);
/** Content hash of the files written by this window, by path (unpublished changes). */
const [written, setWritten] = createSignal<Record<string, string>>({});
/** Documents whose reservation banner was dismissed ("Continue"), for this session. */
const [dismissed, setDismissed] = createSignal<string[]>([]);
export { backend, state, versions, busy };

export const project = () => state()?.project ?? null;

// --- Messages of a call (AI tools) -----------------------------------------------------------------------------------------------

/** What the commands told (status bar) and the codes of the errors they met, while a capture runs. */
export interface Told {
  messages: string[];
  errors: string[];
}
const captures = new Set<Told>();
/** Status bar message, also kept by the captures running (the AI tools return it instead of « see the status bar »). */
export function setMessage(msg: string): void {
  for (const c of captures) c.messages.push(msg);
  showMessage(msg);
}
const noteError = (code: string): void => {
  for (const c of captures) c.errors.push(code);
};
/** Runs `fn` and returns what it told: the messages shown and the codes of the errors met. */
export async function withMessages<T>(fn: () => Promise<T>): Promise<{ value: T } & Told> {
  const told: Told = { messages: [], errors: [] };
  captures.add(told);
  try {
    return { value: await fn(), ...told };
  } finally {
    captures.delete(told);
  }
}
/** Code of an error, for a capture: the engine's, the server's, or the name of a browser error. */
const codeOf = (e: unknown): string =>
  e instanceof ProjectError ? e.code : e instanceof OnlineError ? (e.status === 409 ? "stale" : e.code || `http-${e.status}`) : ((e as { code?: string })?.code ?? (e as DOMException)?.name ?? "error");
const versionOf = (id: string) => versions()[id];

// --- Base version of the working files ----------------------------------------------------------------------------------------

/**
 * Version each working file of the folder comes from (path relative to the project folder → version id): written
 * when a version is written to the file (opening, synchronisation, acceptance) and when the file is published. A
 * publication names it as parent, so the engine (here and on the server) refuses it when someone published meanwhile
 * (`stale`): nothing is ever overwritten silently. Kept per project in this browser / computer.
 */
const [bases, setBases] = createSignal<Record<string, string>>({});
const basesKey = () => {
  const id = state()?.project.id;
  return id ? `cad.project.bases.${id}` : null;
};
function loadBases(): void {
  const k = basesKey();
  try {
    setBases(k ? (JSON.parse(localStorage.getItem(k) || "{}") as Record<string, string>) : {});
  } catch {
    setBases({});
  }
}
function setBase(rel: string, versionId: string | null): void {
  const key = normalize(rel);
  setBases((b) => {
    const next = { ...b };
    if (versionId) next[key] = versionId;
    else delete next[key];
    return next;
  });
  const k = basesKey();
  try {
    if (k) localStorage.setItem(k, JSON.stringify(bases()));
  } catch {
    // storage full or refused: the base is still known for this session
  }
}
/** Version the working file `rel` comes from, if known. */
const baseOf = (rel: string): Version | undefined => {
  const id = bases()[normalize(rel)];
  return id ? versionOf(id) : undefined;
};

export function errorText(e: unknown): string {
  if (e instanceof ProjectError) return `${tt(`err.${e.code}` as ProjectKey)}${e.target ? ` (${e.target})` : ""}`;
  if (e instanceof OnlineError) {
    if (e.code === "offline" || e.code === "unauthenticated" || e.code === "invalid_token") return tt("err.signIn");
    if (e.code === "not_member") return tt("err.notMember");
    // Moderation (lot 11): banned, suspended, hidden content, too many reports.
    if (e.code === "banned" || e.code === "suspended") {
      const d = e.details ?? {};
      return banText({ reason: typeof d.reason === "string" ? d.reason : "", until: typeof d.until === "string" ? d.until : null, suspended: e.code === "suspended" });
    }
    if (e.code === "hidden") return tt("mod.hiddenErr");
    if (e.code === "banned_account") return tt("mod.inviteBanned");
    if (e.code === "rate_limited") return tt("mod.rateLimited");
    // Private online projects (Premium, 5 without a subscription): the offer is shown next to the message.
    if (e.code === "premium_required") return tt("priv.premiumRequired");
    if (e.code === "private_limit") return tt("priv.limitReached").replace("{limit}", String(e.details?.limit ?? 5));
    if (e.status === 0 || e.status >= 500) return tt("err.server");
    if (e.status === 409) return tt("err.stale");
    if (e.status === 404) return tt("err.notFoundOnline");
    if (e.status === 403) return tt("err.forbidden");
  }
  const name = (e as DOMException)?.name;
  if (name && /^(NotAllowedError|SecurityError|QuotaExceededError|NoModificationAllowedError|InvalidStateError)$/.test(name)) return saveErrorText(e);
  if ((e as { code?: string })?.code === "no-folder" || (e as { code?: string })?.code === "permission") return saveErrorText(e);
  if (e instanceof TypeError && /fetch|network/i.test(e.message)) return tt("err.server");
  return (e as Error)?.message ?? String(e);
}

async function guarded<T>(fn: () => Promise<T>): Promise<T | undefined> {
  setBusy(true);
  try {
    return await fn();
  } catch (e) {
    noteError(codeOf(e));
    setMessage(errorText(e));
    const refused = privateRefusalCode(e);
    if (refused) {
      setPrivateOffer(refused);
      void loadAllowance();
    }
    return undefined;
  } finally {
    setBusy(false);
  }
}

/** Versions of the given documents (or all), read from the heads of their branches. */
async function loadVersions(s: ProjectState, b: ProjectBackend, docIds?: string[]): Promise<void> {
  const known = { ...versions() };
  for (const r of Object.values(s.refs)) {
    if (docIds && !docIds.includes(r.docId)) continue;
    const stack = Object.values(r.branches).map((x) => x.head).filter((h): h is string => !!h);
    while (stack.length) {
      const id = stack.pop()!;
      if (known[id]) continue;
      const v = await b.getVersion(r.docId, id).catch(() => null);
      if (!v) continue;
      known[id] = v;
      stack.push(...v.parents);
    }
  }
  setVersions(known);
}

const docVersions = (docId: string): Version[] => Object.values(versions()).filter((v) => v.docId === docId);

/** Runs an operation; false (and the reason shown) if it is refused. */
export async function run(op: ProjectOp, docId?: string): Promise<boolean> {
  const b = backend();
  if (!b) return false;
  const s = await guarded(() => b.run(op, actor(), docId ? docVersions(docId) : []));
  if (!s) return false;
  if (op.type === "publish") setVersions((all) => ({ ...all, [op.version.id]: op.version }));
  setState(s);
  noteOnline(b);
  return true;
}

// --- Paths ---------------------------------------------------------------------------------------------------------------------

/** Path the application reads for a path relative to the project folder. */
export const fullPath = (rel: string): string => {
  const root = backend()?.root ?? "";
  return root ? join(root, rel) : normalize(rel);
};

/** Path relative to the project folder, null if outside it. */
export function projectRel(path: string): string | null {
  const b = backend();
  if (!b) return null;
  if (!b.root) return normalize(path);
  const r = relative(b.root, path);
  return r === null || r.startsWith("..") ? null : r;
}

// --- Open / create ---------------------------------------------------------------------------------------------------------------

const LAST_KEY = "cad.project.last";
function remember(root: string | null, name?: string) {
  try {
    if (root === null) localStorage.removeItem(LAST_KEY);
    else {
      localStorage.setItem(LAST_KEY, JSON.stringify({ root, ...(name ? { name } : {}) }));
      rememberRecent(root, name ?? "");
    }
  } catch {
    /* private mode */
  }
}

/** Projects opened before on this computer (« My projects » of the Project tab), the last one first. */
const RECENT_KEY = "cad.project.recent";
const readRecent = (): RecentProject[] => {
  try {
    return parseRecent(localStorage.getItem(RECENT_KEY));
  } catch {
    return [];
  }
};
const [recentProjects, setRecentProjects] = createSignal<RecentProject[]>(readRecent());
export { recentProjects };
function rememberRecent(root: string, name: string): void {
  const list = withRecent(recentProjects(), { root, name: name || recentProjects().find((p) => p.root === root)?.name || "", at: new Date().toISOString() });
  setRecentProjects(list);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* private mode */
  }
}
/** A project of the list forgotten (its folder is gone). */
export function forgetRecent(root: string): void {
  const list = recentProjects().filter((p) => p.root !== root);
  setRecentProjects(list);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* private mode */
  }
}

/** Folder name of a project in the browser's storage (one folder per project). */
const storageFolder = (key: string) => `projects/${key.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project"}`;

/**
 * Folder of the project: the project folder on the web, a chosen folder on the desktop. Browsers without File System
 * Access (Firefox, Safari): a folder of the browser's own storage, one per project (`key`: online id or new name).
 */
async function pickRoot(key?: string): Promise<string | null> {
  if (docFs.kind === "desktop") return docFs.pickExtractDir(tt("title"));
  if (docFs.kind === "snapshot" || docFs.kind === "storage") {
    if (!(await useBrowserStorage())) return (setMessage(tt("err.noFolder")), null);
    return storageFolder(key ?? crypto.randomUUID());
  }
  return (await docFs.ensureRoot(true)) ? "" : null;
}

/** Subfolder of the web folder where online projects are opened by default. */
const WEB_PROJECTS = "Projets";

/**
 * Default folder of an online project opened, joined or forked (no picker): `Documents/cadycam/Projets/<name>` on the
 * desktop, a folder of the browser's storage (Firefox, Safari), `Projets/<name>` inside the folder already chosen on
 * the web (the folder is asked once when none is). A folder holding another project is skipped (`<name>-2`…).
 */
async function defaultRoot(name: string, id?: string): Promise<string | null> {
  return projectsFolder(name, id);
}
export async function projectsFolder(name: string, id?: string): Promise<string | null> {
  const safe = safeFileName(name.trim() || tt("defaultName")).slice(0, 60) || "project";
  let base: string | null;
  if (docFs.kind === "desktop") {
    const dir = await invokeDesktop<string | null>("fs_projects_dir").catch(() => null);
    if (!dir) return pickRoot();
    base = join(dir, safe);
  } else if (docFs.kind === "snapshot" || docFs.kind === "storage") return pickRoot(id ?? name);
  else {
    if (!(docFs.accessible ? await docFs.accessible() : false) && !(await docFs.ensureRoot(true))) return null;
    base = `${WEB_PROJECTS}/${safe}`;
  }
  for (let n = 1; n < 50; n++) {
    const root = n === 1 ? base : `${base}-${n}`;
    const here = await readRemote(root);
    if (here ? !id || here.project === id : !(await LocalProjectBackend.exists(root))) return root;
  }
  return pickRoot();
}

async function connect(b: ProjectBackend, opts: { quiet?: boolean } = {}): Promise<boolean> {
  const load = async () => {
    const s = await b.load();
    setVersions({});
    await loadVersions(s, b);
    return s;
  };
  const s = opts.quiet ? await load().catch(() => undefined) : await guarded(load);
  if (!s) return false;
  setBackend(b);
  setState(s);
  loadBases();
  noteOnline(b);
  remember(b.root, s.project.name);
  setResumable(null);
  setSyncState({ at: b instanceof ServerProjectBackend ? Date.now() : null, error: null });
  if (b instanceof ServerProjectBackend) await updateWorkingFiles({ manual: false });
  else watchFocus();
  return true;
}

/**
 * Creating a project needs a cadycam account (its members, its git history are named after it): false, the reason told
 * and the sign-in offered, when none is signed in. Opening an existing project needs none.
 */
function accountToCreate(): boolean {
  if (signedIn()) return true;
  noteError("sign-in");
  setMessage(tt("err.signInCreate"));
  requestSignIn();
  return false;
}

/** Git repository of the project just created (git-store.ts, loaded on demand); never fails the creation. */
async function gitAfterCreate(): Promise<string> {
  try {
    const { autoInitRepo } = await import("./git-store.ts");
    const { autoGitNote } = await import("./git-setup.ts");
    const key = autoGitNote(await autoInitRepo());
    return key ? ` · ${tt(key)}` : "";
  } catch (e) {
    console.warn("git after creation:", e);
    return "";
  }
}

/**
 * File › New project (signed in only): `.cadycam/` created in the chosen folder, the open documents of that folder
 * added, then its git repository made when the system git is there (desktop).
 */
export async function createProject(name: string, opts: { root?: string } = {}): Promise<boolean> {
  if (!accountToCreate()) return false;
  const root = opts.root ?? (await pickRoot(docFs.kind === "folder" || docFs.kind === "desktop" ? undefined : `${name || tt("defaultName")}-${crypto.randomUUID().slice(0, 8)}`));
  if (root === null) return false;
  const existing = await backendAt(root);
  if (existing) {
    setMessage(tt("msg.alreadyProject"));
    return connect(existing);
  }
  const b = await guarded(() => LocalProjectBackend.create(root, crypto.randomUUID(), name || tt("defaultName"), actor()));
  if (!b || !(await connect(b))) return false;
  const n = await addOpenDocuments();
  const created = tt("msg.created").replace("{name}", project()!.name).replace("{n}", String(n));
  setMessage(created);
  setMessage(created + (await gitAfterCreate()));
  return true;
}

/** File › Open project. */
export async function openProject(): Promise<boolean> {
  let root: string | null;
  if (docFs.kind === "snapshot" || docFs.kind === "storage") {
    // This browser cannot open a folder of the disk: the projects kept in its own storage are offered.
    const list = browserStorageSupported() ? await storageProjects() : [];
    if (!list.length) return (setMessage(tt("err.noStorageProject")), false);
    await useBrowserStorage();
    root = await pickFromList(list);
  } else root = await pickRoot();
  if (root === null) return false;
  const b = await backendAt(root);
  if (!b) {
    setMessage(tt("err.noProjectHere"));
    return false;
  }
  return connect(b);
}

/** Project of a known folder (path on the desktop, folder of the browser's storage, "" for the web folder): opened. */
export async function openProjectAt(root: string): Promise<boolean> {
  if (docFs.kind === "snapshot" || docFs.kind === "storage") await useBrowserStorage();
  const b = await backendAt(root);
  if (!b) return (noteError("no-project-here"), setMessage(tt("err.noProjectHere")), false);
  return connect(b);
}

/** Folders of the browser's storage holding a project (Firefox / Safari), for the AI tools. */
export const storageProjectFolders = (): Promise<string[]> => (browserStorageSupported() ? storageProjects() : Promise.resolve([]));

/** Project of a known folder (a cloned repository): opened, or created there when it has none yet (signed in only). */
export async function openOrCreateAt(root: string, name: string): Promise<boolean> {
  const b = await backendAt(root);
  if (b) return connect(b);
  if (!accountToCreate()) return false;
  const created = await guarded(() => LocalProjectBackend.create(root, crypto.randomUUID(), name || tt("defaultName"), actor()));
  return !!created && connect(created);
}

export function closeProject(): void {
  setResumable(null);
  setBackend(null);
  setOnline(null);
  setState(null);
  setVersions({});
  remember(null);
}

/**
 * Project left open in the previous session (`resume`): reopened at startup when that needs no question; otherwise
 * (web folder to authorise again, account not signed in yet, server unreachable) the panel offers « Resume ».
 */
const [resumable, setResumable] = createSignal<{ root: string; name: string; reason: string } | null>(null);
export { resumable };

function lastRoot(): { root: string; name?: string } | null {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    return raw ? (JSON.parse(raw) as { root: string; name?: string }) : null;
  } catch {
    return null;
  }
}

/** Last project opened again at startup, without asking anything; when it cannot be, « Resume » is offered. */
export async function reconnect(): Promise<void> {
  const last = lastRoot();
  if (!last || backend()) return;
  const { root } = last;
  const name = last.name ?? "";
  await fsReady();
  // Browsers without folders: nothing to reopen unless the project is in the browser's storage.
  if (docFs.kind === "snapshot") return;
  // Web: the folder of the last session (or its « Projets/<name> » subfolder) must be readable without a prompt (no
  // prompt at startup).
  if (docFs.kind === "folder" && root !== "" && !root.startsWith(`${WEB_PROJECTS}/`)) return;
  if (docFs.accessible && !(await docFs.accessible())) return void setResumable({ root, name, reason: tt("resume.folder") });
  try {
    const remote = await readRemote(root);
    if (remote && !signedIn()) {
      // The account session arrives after the modules: tried again when it does.
      setResumable({ root, name: name || remote.name, reason: tt("resume.signIn") });
      waitForSignIn();
      return;
    }
    const b = await backendAt(root);
    if (!b) return void remember(null);
    if (backend()) return;
    if (!(await connect(b, { quiet: true }))) setResumable({ root, name: name || remote?.name || "", reason: tt("resume.failed") });
  } catch (e) {
    setResumable({ root, name, reason: errorText(e) });
  }
}

let waiting = false;
function waitForSignIn(): void {
  if (waiting) return;
  waiting = true;
  createRoot((dispose) =>
    createEffect(
      on(signedIn, (yes) => {
        if (!yes) return;
        dispose();
        waiting = false;
        if (!backend()) void reconnect();
      }),
    ),
  );
}

/** « Resume project »: the folder authorised again (a click: the browser may ask), then the project opened. */
export async function resumeProject(): Promise<boolean> {
  const r = resumable();
  if (!r) return false;
  if (docFs.kind === "folder" && !(await docFs.ensureRoot())) return (setMessage(tt("resume.folder")), false);
  const b = await guarded(async () => {
    const b = await backendAt(r.root);
    if (!b) throw new Error(tt("err.noProjectHere"));
    if (b instanceof ServerProjectBackend && !signedIn()) throw new Error(tt("err.signIn"));
    return b;
  });
  if (!b || !(await connect(b))) return false;
  setResumable(null);
  setMessage(tt("msg.resumed").replace("{name}", project()?.name ?? r.name));
  return true;
}
export const forgetResume = (): void => {
  setResumable(null);
  remember(null);
};

/** Reads the project again (other users of a shared folder). */
export async function refresh(): Promise<void> {
  const b = backend();
  if (!b) return;
  if (b instanceof ServerProjectBackend) return void (await pull({ manual: true }));
  await guarded(async () => {
    const s = await b.load();
    await loadVersions(s, b);
    setState(s);
    setMessage(tt("msg.reloaded"));
  });
}

/**
 * Local project whose `.cadycam/project.json` was changed outside the application (a script, an editor, git, another
 * user of a shared folder): read again. Checked when the window comes back to the front and before the AI tools read
 * the project; true when it was read again.
 */
export async function reloadIfChanged(): Promise<boolean> {
  const b = backend();
  if (!(b instanceof LocalProjectBackend) || !(await b.changedOnDisk())) return false;
  const s = await guarded(async () => {
    const s = await b.load();
    await loadVersions(s, b);
    return s;
  });
  if (!s || backend() !== b) return false;
  setState(s);
  setMessage(tt("msg.reloaded"));
  return true;
}

let watchingFocus = false;
function watchFocus(): void {
  if (watchingFocus || typeof window === "undefined") return;
  watchingFocus = true;
  window.addEventListener("focus", () => void reloadIfChanged().catch(() => undefined));
}

// --- Online projects ----------------------------------------------------------------------------------------------------------

/** Last answer of the server for the open online project (members, visibility, my role); null for a local project. */
const [online, setOnline] = createSignal<OnlineView | null>(null);
export { online };
function noteOnline(b: ProjectBackend): void {
  setOnline(b instanceof ServerProjectBackend && b.info ? { ...b.info } : null);
  // Official or not: the server's word only, kept for the session (official-grant.ts).
  if (b instanceof ServerProjectBackend && b.info) noteOfficial(b.id, b.info.official);
  if (b instanceof ServerProjectBackend) startPolling();
}

/** Server and token of the signed-in account (account module). */
export const projectApi = (): ProjectApi => ({ url: libraryAccess()?.url ?? "", token: () => libraryAccess()?.accessToken() ?? null });
export const signedIn = (): boolean => !!libraryAccess()?.url && !!libraryAccess()?.accessToken();
export const isOnline = (): boolean => backend()?.kind === "server";

const atRoot = (root: string, rel: string) => (root ? join(root, rel) : rel);

async function readRemote(root: string): Promise<RemoteLink | null> {
  const p = atRoot(root, REMOTE_FILE);
  if (!(await docFs.exists(p).catch(() => false))) return null;
  try {
    const r = JSON.parse(strFromU8(await docFs.read(p))) as RemoteLink;
    return typeof r.project === "string" ? r : null;
  } catch {
    return null;
  }
}
const writeRemote = (root: string, v: OnlineView) => docFs.write(atRoot(root, REMOTE_FILE), strToU8(JSON.stringify({ format: 1, project: v.id, name: v.name } satisfies RemoteLink, null, 2) + "\n"));

/** Project of a folder: online (`.cadycam/remote.json`), local (`.cadycam/project.json`), or none. */
async function backendAt(root: string): Promise<ProjectBackend | null> {
  const remote = await readRemote(root);
  if (remote) return new ServerProjectBackend(root, remote.project, projectApi());
  return (await LocalProjectBackend.exists(root)) ? new LocalProjectBackend(root) : null;
}

/** Content hash of the file `rel` of a document (as it would be published). */
async function fileHash(doc: ProjectDocument, rel: string): Promise<string> {
  return (await contentOfFile({ doc, branch: MAIN, snapshot: null, rel }, "")).hash;
}

/** Open tab of a file, if any. */
const openTabOf = (rel: string): string | undefined => {
  const id = docAtPath(fullPath(rel));
  return id && ws.entries.some((e) => e.id === id) ? id : undefined;
};

/**
 * Brings the working file `rel` of a document to version `v` when it holds no change of its own: written, its base
 * recorded, its open tab reloaded. A file changed here (unsaved in its tab, or saved but not published) is never
 * touched: "kept" (the panel then offers to reload or to keep these changes as a proposal).
 */
async function bringUp(doc: ProjectDocument, rel: string, v: Version): Promise<"same" | "updated" | "kept"> {
  const path = fullPath(rel);
  if (bases()[normalize(rel)] === v.id && (await docFs.exists(path).catch(() => false))) return "same";
  const tab = openTabOf(rel);
  if (tab && (isDirty(tab) || (kindOf(tab) !== "part" && kindOf(tab) !== "assembly"))) return "kept";
  if (await docFs.exists(path).catch(() => false)) {
    const h = await fileHash(doc, rel).catch(() => null);
    if (h === v.content) {
      setBase(rel, v.id);
      return "same";
    }
    // Base not recorded (file written before this version of the module): the version whose content the file has.
    const base = baseOf(rel) ?? (h ? docVersions(doc.id).find((x) => x.content === h) : undefined);
    if (!base || h !== base.content) return "kept";
  }
  await materialize(v, rel, doc.id);
  setBase(rel, v.id);
  setWritten((w) => ({ ...w, [normalize(path)]: v.content }));
  if (tab) {
    markSaved([tab]);
    await reloadFile(path);
  }
  return "updated";
}

/** Documents already reported as newer elsewhere with changes kept here (doc id → head), reported once. */
const reported = new Map<string, string>();

/**
 * Working files of main brought to the head of main: those the folder lacks (documents added by others, a project
 * just joined), and those another member changed when they hold no change here; the others are reported.
 */
async function updateWorkingFiles(opts: { manual: boolean }): Promise<{ updated: string[]; kept: string[] }> {
  const p = project();
  const updated: string[] = [];
  const kept: string[] = [];
  if (!p) return { updated, kept };
  for (const d of p.documents) {
    const head = headVersion(d.id);
    if (!head) continue;
    try {
      const r = await bringUp(d, d.path, head);
      if (r === "updated") updated.push(d.id);
      else if (r === "kept" && (opts.manual || reported.get(d.id) !== head.id)) {
        kept.push(d.id);
        reported.set(d.id, head.id);
      }
    } catch (e) {
      if (opts.manual || reported.get(d.id) !== `error:${head.id}`) setMessage(tt("err.updateFile").replace("{name}", d.name).replace("{reason}", errorText(e)));
      reported.set(d.id, `error:${head.id}`);
    }
  }
  const names = (ids: string[]) => ids.map((id) => documentOf(p, id)?.name ?? id).join(", ");
  if (kept.length) setMessage(tt("msg.newerKept").replace("{names}", names(kept)));
  else if (updated.length) setMessage(tt("msg.updated").replace("{n}", String(updated.length)).replace("{names}", names(updated)));
  else if (opts.manual) setMessage(tt("msg.upToDate"));
  return { updated, kept };
}

let pullFailed = false;
/** Last synchronisation with the server (time, and the reason when the last try failed), shown under « Sync ». */
const [syncState, setSyncState] = createSignal<{ at: number | null; error: string | null }>({ at: null, error: null });
export { syncState };
/**
 * Reads what the other members changed (versions, branches, reservations) and brings the working files up to date.
 * `manual` (Sync button): the result is always told; the automatic pull tells only what changed, and a failure once.
 */
export async function pull(opts: { manual?: boolean } = {}): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  try {
    const s = await b.sync(state());
    if (!s || backend() !== b) return false;
    await loadVersions(s, b);
    setState(s);
    noteOnline(b);
    pullFailed = false;
    setSyncState({ at: Date.now(), error: null });
    // Documents brought by the others: recomputed and checked like after a git merge.
    const { updated } = await updateWorkingFiles({ manual: !!opts.manual });
    if (updated.length) void import("./merge-check.ts").then((m) => m.checkAfterMerge(updated)).catch((e) => console.warn("merge check:", e));
    return true;
  } catch (e) {
    if (opts.manual || !pullFailed) setMessage(tt("err.syncFailed").replace("{reason}", errorText(e)));
    pullFailed = true;
    setSyncState((s) => ({ at: s.at, error: errorText(e) }));
    return false;
  }
}

let polling: ReturnType<typeof setInterval> | null = null;
function startPolling(): void {
  if (polling) return;
  polling = setInterval(() => {
    if (!(backend() instanceof ServerProjectBackend)) {
      clearInterval(polling!);
      polling = null;
      return;
    }
    void pull();
  }, 30_000);
}

/**
 * Private online projects of the account (GET /projects/allowance): what the « Private » choice shows (Premium badge,
 * « n / 5 »), null while unknown (signed out, older server). `privateOffer`: the last refusal of the server, for the
 * offer shown in the panel (cleared by the next try or by the user).
 */
const [privateAllowance, setPrivateAllowance] = createSignal<PrivateAllowance | null>(null);
const [privateOffer, setPrivateOffer] = createSignal<PrivateRefusalCode | null>(null);
export { privateAllowance, privateOffer, setPrivateOffer };

export async function loadAllowance(): Promise<PrivateAllowance | null> {
  if (!signedIn()) return (setPrivateAllowance(null), null);
  try {
    const a = await getAllowance(projectApi());
    setPrivateAllowance(a);
    return a;
  } catch {
    // Older server (no route) or offline: nothing shown, the server still has the last word.
    return null;
  }
}

/** Projects of the account, or public projects. */
export const listProjectsOnline = (scope: "mine" | "public", q = ""): Promise<OnlineProject[]> => listOnline(projectApi(), scope, q);

/**
 * "Share the project online": the open local project (documents, branches, versions) copied to a new online project
 * of the account; the folder becomes its working copy (`.cadycam/remote.json`).
 */
export async function shareOnline(visibility: Visibility): Promise<boolean> {
  const b = backend();
  if (!(b instanceof LocalProjectBackend) || !project()) return false;
  if (!signedIn()) return (setMessage(tt("err.signIn")), false);
  setPrivateOffer(null);
  const server = await guarded(async () => {
    const api = projectApi();
    const v = await createOnline(api, project()!.name, visibility);
    const s = new ServerProjectBackend(b.root, v.id, api);
    try {
      await s.importFrom(b);
    } catch (e) {
      await deleteOnline(api, v.id).catch(() => undefined);
      throw e;
    }
    await writeRemote(b.root, v);
    return s;
  });
  if (visibility === "private") void loadAllowance();
  if (!server || !(await connect(server))) return false;
  setMessage(tt("msg.shared").replace("{name}", project()!.name));
  return true;
}

/**
 * Online project opened in a chosen folder (its working copy): `open` a project of the account, `join` a public
 * project (contributor), or `fork` it (one-click copy owned by the account).
 */
export async function openOnline(id: string, mode: "open" | "join" | "fork", opts: { root?: string; name?: string; pick?: boolean } = {}): Promise<boolean> {
  if (!signedIn()) return (noteError("sign-in"), setMessage(tt("err.signIn")), false);
  const root = opts.root ?? (opts.pick ? await pickRoot(mode === "fork" ? undefined : id) : await defaultRoot(opts.name ?? id, mode === "fork" ? undefined : id));
  if (root === null) return false;
  const here = await readRemote(root);
  if ((here && here.project !== id) || (!here && (await LocalProjectBackend.exists(root)))) return (setMessage(tt("err.folderTaken")), false);
  const api = projectApi();
  if (mode === "fork") setPrivateOffer(null);
  const v = await guarded(() => (mode === "join" ? joinOnline(api, id) : mode === "fork" ? forkOnline(api, id) : Promise.resolve(null)));
  if (v === undefined) return false;
  if (mode === "fork" && v?.visibility === "private") void loadAllowance();
  const pid = v?.id ?? id;
  if (v) await writeRemote(root, v);
  else if (!here) await writeRemote(root, { id, name: "" } as OnlineView);
  const ok = await connect(new ServerProjectBackend(root, pid, api));
  // Opened from the list: the name is known only now (the link written above had none).
  if (ok && !v && !here) await writeRemote(root, { id, name: project()!.name } as OnlineView).catch((e) => console.warn("remote.json:", e));
  if (ok && mode === "join") {
    setMessage(tt("msg.joined").replace("{name}", project()!.name));
    await openMainDocument();
  }
  if (ok && mode === "fork") setMessage(forkedMessage(id, project()!.name));
  return ok;
}

/** Joins the open public project (contributor): one click from the panel. */
export async function joinCurrent(): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  const v = await guarded(() => joinOnline(b.api, b.id));
  return !!v && connect(b);
}

/**
 * One-click fork of the open online project: a copy owned by the account; this folder becomes its working copy (the
 * original project is untouched, its address stays in the list of public projects).
 */
export async function forkCurrent(): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  setPrivateOffer(null);
  const v = await guarded(() => forkOnline(b.api, b.id));
  if (!v) return false;
  if (v.visibility === "private") void loadAllowance();
  await writeRemote(b.root, v);
  const ok = await connect(new ServerProjectBackend(b.root, v.id, b.api));
  if (ok) setMessage(forkedMessage(b.id, v.name));
  return ok;
}

/** Message after a fork; from an official project, the copy is a project of its own: the offered tools stay behind. */
function forkedMessage(source: string, name: string): string {
  const msg = tt("msg.forkedProject").replace("{name}", name);
  return isOfficial(source) ? `${msg}. ${tt("grant.forkNotice")}` : msg;
}

/** Owner: public or private. */
export async function setVisibility(visibility: Visibility): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  setPrivateOffer(null);
  const v = await guarded(() => updateOnline(b.api, b.id, { visibility }));
  if (!v) return false;
  b.info = { ...b.info!, visibility: v.visibility };
  noteOnline(b);
  void loadAllowance();
  return true;
}

/**
 * Discord link of the project (lot C; null: none): online, through the server (owner, maintainers; official project:
 * its designated moderators, the cadycam moderation); local folder, in `settings.discordUrl` of `.cadycam/project.json`
 * (owner and maintainers, as the other settings). The caller checked the link (discord.ts).
 */
export async function setProjectDiscord(url: string | null): Promise<boolean> {
  const b = backend();
  if (!b) return false;
  if (b instanceof ServerProjectBackend) {
    const v = await guarded(() => setOnlineDiscord(b.api, b.id, url));
    if (!v) return false;
    b.info = { ...b.info!, discordUrl: v.discordUrl ?? null };
    noteOnline(b);
    return true;
  }
  // Not a key of the engine's settings: kept as is in the project file (the engine keeps the keys it does not know).
  return run({ type: "settings", patch: { discordUrl: url ?? undefined } as Partial<ProjectState["project"]["settings"]> });
}

/**
 * Owner: invites this e-mail address (contributor). The server answers the same whether an account has it or not; the
 * account accepts the invitation from its list of online projects.
 */
export async function addMember(email: string): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend) || !email.trim()) return false;
  const v = await guarded(() => addOnlineMember(b.api, b.id, email.trim()));
  if (!v) return false;
  setMessage(tt("online.invited").replace("{email}", email.trim()));
  b.info = { ...b.info!, invitations: v.invitations ?? [] };
  noteOnline(b);
  return true;
}

/** Owner: reads the pending invitations of the open project (sent only to him). */
export async function loadInvitations(): Promise<void> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend) || b.info?.me?.role !== "owner") return;
  try {
    const v = await getOnline(b.api, b.id);
    b.info = { ...b.info!, invitations: v.invitations ?? [] };
    noteOnline(b);
  } catch {
    /* shown at the next action */
  }
}

/** Owner: withdraws a pending invitation. */
export async function withdrawInvitation(id: string): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  const ok = await guarded(() => deleteInvitation(b.api, id));
  if (ok === undefined) return false;
  b.info = { ...b.info!, invitations: (b.info?.invitations ?? []).filter((i) => i.id !== id) };
  noteOnline(b);
  return true;
}

/** Invitations received by the account. */
export const receivedInvitations = (): Promise<ReceivedInvitation[]> => listInvitations(projectApi());

/**
 * Invitations waiting for an answer, kept up to date while signed in (at sign-in, every 2 minutes, after an answer):
 * counted on the Project icon and listed at the top of the panel; a new one is told once in the status bar.
 */
const [invitations, setInvitations] = createSignal<ReceivedInvitation[]>([]);
export { invitations };
const announced = new Set<string>();
export async function refreshInvitations(): Promise<void> {
  if (!signedIn()) return void setInvitations([]);
  try {
    const list = await listInvitations(projectApi());
    setInvitations(list);
    const fresh = list.filter((i) => !announced.has(i.id));
    for (const i of list) announced.add(i.id);
    if (fresh.length) setMessage(tt("online.invitedMsg").replace("{user}", fresh[0]!.invitedBy ?? "?").replace("{name}", fresh[0]!.projectName));
  } catch (e) {
    // Never blocking: the list is read again later (server unreachable, older server without invitations).
    console.warn("invitations:", e);
  }
}
let watchingInvitations = false;
export function watchInvitations(): void {
  if (watchingInvitations) return;
  watchingInvitations = true;
  createRoot(() => createEffect(on(signedIn, () => void refreshInvitations())));
  setInterval(() => void refreshInvitations(), 120_000);
}

/** Declines an invitation: removed from the list, or the reason shown. */
export async function declineInvitation(inv: ReceivedInvitation): Promise<boolean> {
  const ok = await guarded(async () => (await deleteInvitation(projectApi(), inv.id), true));
  if (!ok) return false;
  setInvitations(invitations().filter((x) => x.id !== inv.id));
  setMessage(tt("online.declined").replace("{name}", inv.projectName));
  return true;
}

/** Accepts an invitation, then opens the project in a chosen folder (its working copy). */
export async function acceptAndOpen(inv: ReceivedInvitation, opts: { root?: string; pick?: boolean } = {}): Promise<boolean> {
  if (!signedIn()) return (noteError("sign-in"), setMessage(tt("err.signIn")), false);
  const root = opts.root ?? (opts.pick ? await pickRoot(inv.projectId) : await defaultRoot(inv.projectName || inv.projectId, inv.projectId));
  if (root === null) return false;
  const here = await readRemote(root);
  if ((here && here.project !== inv.projectId) || (!here && (await LocalProjectBackend.exists(root)))) return (setMessage(tt("err.folderTaken")), false);
  const api = projectApi();
  const v = await guarded(() => acceptInvitation(api, inv.id));
  if (!v) return false;
  setInvitations(invitations().filter((x) => x.id !== inv.id));
  await writeRemote(root, v);
  if (!(await connect(new ServerProjectBackend(root, v.id, api)))) return false;
  setMessage(tt("msg.joined").replace("{name}", project()?.name ?? inv.projectName));
  await openMainDocument();
  return true;
}

/** After joining: the main document (first assembly, else the first document) opened, unless one of the project is. */
export async function openMainDocument(): Promise<void> {
  const p = project();
  if (!p?.documents.length || linkOf(ws.activeId)) return;
  const main = p.documents.find((d) => d.kind === "assembly") ?? p.documents[0]!;
  await openProjectDoc(main.id).catch((e) => console.warn("main document:", e));
}

/** Owner: makes a member maintainer ("admin") or contributor again. */
export async function setOnlineRole(userId: string, role: "maintainer" | "contributor"): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  const ok = await guarded(() => updateOnlineMember(b.api, b.id, userId, role));
  return ok !== undefined && connect(b);
}

/** Owner of a local project: role of a member (maintainer: "admin"). */
export const setLocalRole = (name: string, role: "maintainer" | "contributor"): Promise<boolean> => run({ type: "member", name, role });

/** Owner removes a member; a member leaves. */
export async function removeMember(userId: string): Promise<boolean> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return false;
  const ok = await guarded(() => removeOnlineMember(b.api, b.id, userId));
  return ok !== undefined && connect(b);
}

// --- Documents ↔ project ----------------------------------------------------------------------------------------------------

export interface DocLink {
  doc: ProjectDocument;
  /** Branch of the working file (main: the document path); null for a version copy. */
  branch: string | null;
  /** Version of a read-only copy. */
  snapshot: string | null;
  /** File, relative to the project folder. */
  rel: string;
}

/** Project document of an open document (reactive), null if it is not in the project. */
export function linkOf(appId: string): DocLink | null {
  const p = project();
  const file = appId ? docFile(appId) : undefined;
  if (!p || !file) return null;
  const rel = projectRel(file);
  if (rel === null) return null;
  const pp = parseProjectPath(rel);
  if (!pp) {
    const doc = documentAt(p, rel);
    return doc ? { doc, branch: MAIN, snapshot: null, rel } : null;
  }
  if (pp.kind === "internal") return null;
  const doc = documentOf(p, pp.docId);
  if (!doc) return null;
  return pp.kind === "work" ? { doc, branch: pp.branch, snapshot: null, rel } : { doc, branch: null, snapshot: pp.version, rel };
}

/** Document being worked on: part edited in place, else the active document. */
export const editedDoc = (): string => ws.inPlace?.partId ?? ws.activeId;

/**
 * State read by the grant of the official projects (official-grant.ts): the connected project, as the server gave it,
 * and whether the document being worked on is one of its documents. Reactive.
 */
export function officialGrantState(): { backendKind: string | null; online: { id: string; visibility: string } | null; inProject: boolean } {
  const b = backend();
  const o = b instanceof ServerProjectBackend ? online() : null;
  const id = editedDoc();
  return { backendKind: b?.kind ?? null, online: o ? { id: o.id, visibility: o.visibility } : null, inProject: !!b && !!id && !!linkOf(id) };
}

export const refsOf = (docId: string): DocRefs | undefined => state()?.refs[docId];
export const branchesOf = (docId: string): Branch[] => {
  const r = refsOf(docId);
  return r ? branchList(r) : [];
};

/** Versions of a document, all branches, newest first. */
export function historyOf(docId: string): Version[] {
  const r = refsOf(docId);
  return r ? history(versionOf, Object.values(r.branches).map((b) => b.head)) : [];
}

export function docStatus(docId: string): { state: DocState; info?: ReservationInfo } {
  const s = state();
  if (!s) return { state: "free" };
  return docState(s.reservations, docId, docVersions(docId), nowIso(), s.project.settings.reservationDays);
}

/** Head version of a branch of a document. */
export const headVersion = (docId: string, branch = MAIN): Version | undefined => {
  const r = refsOf(docId);
  const h = r ? headOf(r, branch) : null;
  return h ? versionOf(h) : undefined;
};

const extOfDoc = (d: ProjectDocument) => extname(d.path) || ".vpart";

/** Content object of a document file of the project (top-level JSON of the archive). */
async function contentOfFile(link: DocLink, appId: string) {
  const files = unzipSync(await docFs.read(fullPath(link.rel)));
  const parsed: Record<string, unknown> = {};
  for (const [name, bytes] of Object.entries(files)) if (keptInVersion(name)) parsed[name] = JSON.parse(strFromU8(bytes));
  const obj = makeContent(kindOf(appId) ?? link.doc.kind, extOfDoc(link.doc), parsed, link.doc.id, link.rel, projectRel);
  return { obj, hash: await contentHash(obj) };
}

/** Unpublished changes: unsaved, or the file differs from the head of its branch (known after a write). */
export function unpublished(appId: string): boolean {
  const link = linkOf(appId);
  if (!link || link.snapshot) return false;
  if (isDirty(appId)) return true;
  const ref = baseOf(link.rel) ?? headVersion(link.doc.id, link.branch ?? MAIN);
  const h = written()[normalize(fullPath(link.rel))];
  if (!ref) return true;
  return h !== undefined && h !== ref.content;
}

/**
 * Newer version of the branch of an open working file than the one it comes from (someone published, a proposal
 * was accepted) while it has changes of its own here; null when it is up to date or its base is unknown.
 */
export function outdatedOf(appId: string): Version | null {
  const link = linkOf(appId);
  if (!link || link.snapshot) return null;
  const head = headVersion(link.doc.id, link.branch ?? MAIN);
  const base = bases()[normalize(link.rel)];
  return head && base && base !== head.id ? head : null;
}

/** « Reload the latest version »: the working file and its tab take the head of the branch; changes here are dropped. */
export async function reloadLatest(appId: string): Promise<boolean> {
  const link = linkOf(appId);
  if (!link || link.snapshot) return false;
  const head = headVersion(link.doc.id, link.branch ?? MAIN);
  if (!head) return false;
  const ok = await guarded(async () => {
    await materialize(head, link.rel, await workingDocId(link));
    setBase(link.rel, head.id);
    setWritten((w) => ({ ...w, [normalize(fullPath(link.rel))]: head.content }));
    const tab = openTabOf(link.rel);
    if (tab) {
      markSaved([tab]);
      await reloadFile(fullPath(link.rel));
    }
    return true;
  });
  if (ok) setMessage(tt("msg.reloadedLatest").replace("{name}", link.doc.name).replace("{v}", shortId(head.id)));
  return !!ok;
}

/** Banner « Keep my version as a proposal » (main): saved if needed, then sent as a proposal; the file reloaded. */
export async function keepMine(appId: string, message = ""): Promise<boolean> {
  const link = linkOf(appId);
  if (!link || link.snapshot || (link.branch ?? MAIN) !== MAIN) return false;
  if (isDirty(appId) && !(await saveDoc(appId))) return false;
  return keepAsProposal(link, appId, message);
}

/** Banner « Reload the latest version »: confirmed first when the document has changes here. */
export async function confirmReloadLatest(appId: string): Promise<boolean> {
  const link = linkOf(appId);
  if (!link) return false;
  if (unpublished(appId)) {
    const c = await ask(tt("stale.reload"), tt("stale.reloadConfirm").replace("{name}", link.doc.name), [
      { id: "reload", label: tt("stale.reload"), primary: true },
      { id: "cancel", label: tt("stale.cancel") },
    ], "cancel");
    if (c !== "reload") return false;
  }
  return reloadLatest(appId);
}

/** Document id written in the working file of a link (the document's own id on main, a derived one on a branch). */
const workingDocId = (l: DocLink): Promise<string> => (l.branch && l.branch !== MAIN ? derivedDocId(l.doc.id, { branch: l.branch }) : Promise.resolve(l.doc.id));

createRoot(() => {
  onDocWritten((path) => {
    const id = docAtPath(path);
    const link = id ? linkOf(id) : null;
    if (!id || !link || link.snapshot) return;
    remindReservation(link.doc, link.branch);
    void contentOfFile(link, id)
      .then(({ hash }) => setWritten((w) => ({ ...w, [normalize(path)]: hash })))
      .catch(() => undefined);
  });
});

/**
 * Saving a document someone else takes care of is allowed (never blocking), but told once per document and session,
 * after « Saved », with the way to propose the changes without getting in the way: a personal copy.
 */
const reminded = new Set<string>();
function remindReservation(doc: ProjectDocument, branch: string | null): void {
  if ((branch ?? MAIN) !== MAIN || reminded.has(doc.id)) return;
  const st = docStatus(doc.id);
  const by = st.info?.reservation.by;
  if (st.state !== "reserved" || !by || by === currentUser()) return;
  reminded.add(doc.id);
  // After the « Saved » of the save itself.
  setTimeout(() => setMessage(tt("msg.reservedSave").replace("{user}", by).replace("{name}", doc.name).replace("{fork}", tt("doc.fork"))), 0);
}

/** Adds an open document (saved first if needed) to the project. */
export async function addDocument(appId: string, opts: { noPicker?: boolean } = {}): Promise<ProjectDocument | null> {
  const p = project();
  const kind = kindOf(appId);
  if (!p || !kind) return null;
  if (linkOf(appId)) return linkOf(appId)!.doc;
  // Never saved: offered in the project folder (a folder of the browser's storage, or of the disk on the desktop);
  // `noPicker` (AI tools): written there under its name, nothing asked.
  const target = !docFile(appId) && opts.noPicker ? await freeProjectPath(nameOf(appId), extOfKind(kind)) : null;
  if ((!docFile(appId) || isDirty(appId)) && !(await saveDoc(appId, docFile(appId) ? {} : target ? { path: target } : { dir: fullPath("") || undefined }))) return null;
  const rel = projectRel(docFile(appId)!);
  if (rel === null || parseProjectPath(rel)) {
    setMessage(tt("err.outside"));
    return null;
  }
  const id = validDocId(appId) && !documentOf(p, appId) ? appId : crypto.randomUUID();
  const plmNumber = p.settings.naming?.enabled ? ((await plmNumberSource?.(fullPath(rel)).catch(() => null)) ?? null) : null;
  if (!(await run({ type: "add-document", doc: { id, path: rel, kind, name: nameOf(appId) }, ...(plmNumber ? { plmNumber } : {}) }))) return null;
  const added = documentOf(project()!, id);
  if (added?.number && project()!.settings.naming?.renameFile) await renameFromTemplate(id);
  const doc = documentOf(project()!, id) ?? null;
  if (doc) setMessage(tt("msg.added").replace("{name}", doc.name));
  return doc;
}

/** Id and name written in a document file (`document.json` of a part, `assembly.json` of an assembly), without opening it. */
function fileHeader(data: Uint8Array, ext: string): { id: string; name: string } | null {
  const entry = ext === ".vpart" ? "document.json" : ext === ".vasm" ? "assembly.json" : null;
  if (!entry) return null;
  try {
    const raw = unzipSync(data, { filter: (f) => f.name === entry })[entry];
    const j = raw ? (JSON.parse(strFromU8(raw)) as { id?: unknown; name?: unknown }) : null;
    return j && typeof j.id === "string" ? { id: j.id, name: typeof j.name === "string" ? j.name : "" } : null;
  } catch {
    return null;
  }
}

/**
 * Adds a file of the project folder, given by its path relative to the project root (AI tools): a part or an assembly
 * is added from its file without being opened; another document (drawing…) is opened in the background first. A path
 * outside the folder (`..`, absolute) is refused. Already in the project: that document.
 */
export async function addDocumentAt(relPath: string): Promise<ProjectDocument | null> {
  const p = project();
  if (!p) return (setMessage(tt("err.noProject")), null);
  const rel = normalize(relPath.trim());
  if (!validDocPath(rel) || relPath.includes("..") || parseProjectPath(rel)) return (noteError("outside"), setMessage(tt("err.outside")), null);
  const known = documentAt(p, rel);
  if (known) return known;
  const full = fullPath(rel);
  const open = docAtPath(full);
  if (open && ws.entries.some((e) => e.id === open)) return addDocument(open, { noPicker: true });
  if (!(await docFs.exists(full).catch(() => false))) return (noteError("not-found"), setMessage(`${rel} : ${tt("err.notFound")}`), null);
  const ext = extname(rel);
  if (ext === ".vpart" || ext === ".vasm") {
    const head = await guarded(async () => fileHeader(await docFs.read(full), ext));
    if (!head) return (noteError("bad-format"), setMessage(`${rel} : ${tt("err.notFound")}`), null);
    const id = validDocId(head.id) && !documentOf(p, head.id) ? head.id : crypto.randomUUID();
    const name = head.name || rel.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
    const plmNumber = p.settings.naming?.enabled ? ((await plmNumberSource?.(full).catch(() => null)) ?? null) : null;
    if (!(await run({ type: "add-document", doc: { id, path: rel, kind: ext === ".vpart" ? "part" : "assembly", name }, ...(plmNumber ? { plmNumber } : {}) }))) return null;
    return documentOf(project()!, id) ?? null;
  }
  const appId = await openFile(full, { activate: false });
  if (!appId) return (noteError("bad-format"), setMessage(`${rel} : ${tt("err.notFound")}`), null);
  return addDocument(appId, { noPicker: true });
}

/** Path of the project folder for a new file `<name><ext>`, numbered when taken. */
async function freeProjectPath(name: string, ext: string): Promise<string> {
  const stem = safeFileName(name) || "document";
  for (let n = 1; ; n++) {
    const p = fullPath(`${stem}${n > 1 ? `-${n}` : ""}${ext}`);
    if (!(await docFs.exists(p).catch(() => false)) && !docAtPath(p)) return p;
  }
}

/** Adds every open document saved in the project folder; returns how many were added. */
export async function addOpenDocuments(): Promise<number> {
  let n = 0;
  for (const e of [...ws.entries]) {
    const f = docFile(e.id);
    const rel = f ? projectRel(f) : null;
    if (!kindOf(e.id) || rel === null || parseProjectPath(rel) || linkOf(e.id)) continue;
    if (await addDocument(e.id)) n++;
  }
  return n;
}

// --- Versions ----------------------------------------------------------------------------------------------------------------------

/**
 * Publishes a version of an open document on its branch: saved first, its content stored by hash, the version
 * recorded with the head of the branch as parent. A document outside the project is added first.
 */
export async function publishVersion(appId: string, message: string, opts: { onStale?: "reload" | "propose" | "cancel"; noPicker?: boolean } = {}): Promise<Version | null> {
  if (!project()) return (setMessage(tt("err.noProject")), null);
  let link = linkOf(appId);
  if (!link) {
    if (!(await addDocument(appId, { noPicker: opts.noPicker }))) return null;
    link = linkOf(appId);
  }
  if (!link) return null;
  if (link.snapshot) return (setMessage(tt("lock.snapshot").replace("{v}", shortId(link.snapshot))), null);
  // The reason of a failed save is shown by saveDoc.
  if (isDirty(appId) && !(await saveDoc(appId))) return null;
  // Online: the newest state first, so that a version published meanwhile is seen before, not refused after.
  if (backend() instanceof ServerProjectBackend) await pull();
  const r = await publishLink(link, appId, message);
  if (r === "stale") return resolveStale(link, appId, message, opts.onStale);
  return r === "same" ? null : r;
}

/**
 * Publishes the working file of a link: its base as parent (the head of the branch when unknown). "stale": the branch
 * moved since that base (someone published); nothing written. null: refused or failed (the reason shown).
 */
async function publishLink(l: DocLink, appId: string, message: string, opts: { quiet?: boolean } = {}): Promise<Version | "stale" | "same" | null> {
  const branch = l.branch ?? MAIN;
  const b = backend()!;
  const prepared = await guarded(async () => {
    const { obj, hash } = await contentOfFile(l, appId);
    setWritten((w) => ({ ...w, [normalize(fullPath(l.rel))]: hash }));
    const head = headVersion(l.doc.id, branch);
    if (head?.content === hash) {
      setBase(l.rel, head.id);
      return "same" as const;
    }
    const base = baseOf(l.rel) ?? head;
    if (head && base && base.id !== head.id) return "stale" as const;
    await b.putObject(hash, obj);
    return newVersion({ docId: l.doc.id, content: hash, parents: base ? [base.id] : [], author: currentUser(), message: message.trim(), at: nowIso(), branch, ext: extOfDoc(l.doc) });
  });
  if (!prepared) return null;
  if (prepared === "same") {
    if (!opts.quiet) setMessage(tt("msg.nothingNew"));
    return "same";
  }
  if (prepared === "stale") return "stale";
  if (!(await run({ type: "publish", version: prepared }, l.doc.id))) return null;
  setBase(l.rel, prepared.id);
  if (!opts.quiet) setMessage(tt("msg.published").replace("{name}", l.doc.name).replace("{v}", shortId(prepared.id)).replace("{branch}", branch));
  return prepared;
}

/** Choice when the branch moved since the version being changed (tests: replaced). */
type StaleChoice = (info: { name: string; head: Version; canPropose: boolean }) => Promise<"reload" | "propose" | "cancel">;
let staleChoice: StaleChoice = async ({ name, head, canPropose }) =>
  (await ask(
    tt("stale.title"),
    tt("stale.text").replace("{name}", name).replace("{author}", head.author).replace("{message}", head.message || shortId(head.id)),
    [
      ...(canPropose ? [{ id: "propose", label: tt("stale.propose"), primary: true }] : []),
      { id: "reload", label: tt("stale.reload"), primary: !canPropose },
      { id: "cancel", label: tt("stale.cancel") },
    ],
    "cancel",
  )) as "reload" | "propose" | "cancel";
export function setStaleChoice(fn: StaleChoice | null): void {
  staleChoice = fn ?? staleChoice;
}

/** Publication refused because the branch moved: reload the latest version, or keep this one as a proposal. */
async function resolveStale(l: DocLink, appId: string, message: string, given?: "reload" | "propose" | "cancel"): Promise<null> {
  const branch = l.branch ?? MAIN;
  const head = headVersion(l.doc.id, branch)!;
  noteError("stale");
  // Chosen by the caller (AI tools: no dialog waiting for a click), else asked.
  const choice = given && (given !== "propose" || branch === MAIN) ? given : given ? "cancel" : await staleChoice({ name: l.doc.name, head, canPropose: branch === MAIN });
  if (choice === "reload") await reloadLatest(appId);
  else if (choice === "propose") await keepAsProposal(l, appId, message);
  else setMessage(tt("stale.cancelled").replace("{name}", l.doc.name));
  return null;
}

/**
 * « Keep my version as a proposal »: the content of the working file (saved) becomes a version of a new personal copy
 * made from the version it comes from, proposed to the managers; the working file goes back to the head of main.
 */
async function keepAsProposal(l: DocLink, appId: string, message: string): Promise<boolean> {
  const doc = l.doc;
  const base = baseOf(l.rel) ?? headVersion(doc.id, MAIN);
  if (!base) return (setMessage(tt("err.no-version")), false);
  const prepared = await guarded(async () => {
    const { obj, hash } = await contentOfFile(l, appId);
    await backend()!.putObject(hash, obj);
    return hash;
  });
  if (!prepared) return false;
  const stem = forkBranchName(currentUser(), doc.name);
  let branch = stem;
  for (let n = 2; refsOf(doc.id)?.branches[branch]; n++) branch = `${stem}-${n}`;
  if (!(await run({ type: "branch", docId: doc.id, name: branch, from: base.id, fork: true }, doc.id))) return false;
  const v = await newVersion({ docId: doc.id, content: prepared, parents: [base.id], author: currentUser(), message: message.trim() || tt("stale.proposalMessage"), at: nowIso(), branch, ext: extOfDoc(doc) });
  if (!(await run({ type: "publish", version: v }, doc.id))) return false;
  if (!(await run({ type: "branch-status", docId: doc.id, name: branch, status: "proposed", message: v.message }, doc.id))) return false;
  await reloadLatest(appId);
  setMessage(tt("msg.keptAsProposal").replace("{name}", doc.name));
  return true;
}

/** Writes the content of a version to `rel` (relative to the project folder) for a document id `targetId`. */
async function materialize(v: Version, rel: string, targetId: string): Promise<void> {
  const obj = await backend()!.getObject(v.content);
  const files = contentFiles(obj, rel, targetId, fullPath);
  await docFs.install(fullPath(rel), zipSync(Object.fromEntries(Object.entries(files).map(([k, s]) => [k, strToU8(s)])), { level: 6 }));
}

/** Read-only copy of a version (written once), opened; returns its document id. `show`: in a tab. */
export async function openVersion(versionId: string, show = true): Promise<string | null> {
  const v = versionOf(versionId);
  const doc = v && project() ? documentOf(project()!, v.docId) : undefined;
  if (!v || !doc) return null;
  const rel = snapshotFile(doc.id, v.id, v.ext);
  const path = fullPath(rel);
  const open = docAtPath(path);
  if (open && ws.entries.some((e) => e.id === open)) {
    if (show) activate(open);
    return open;
  }
  const ok = await guarded(async () => {
    if (!(await docFs.exists(path).catch(() => false))) await materialize(v, rel, await derivedDocId(doc.id, { version: v.id }));
    return true;
  });
  if (!ok) return null;
  const id = await openFile(path, { activate: show });
  if (id && !show) hideTab(id);
  return id;
}

// --- Branches and forks ---------------------------------------------------------------------------------------------------------

/** Opens the working file of a branch (created from its head the first time). */
export async function openBranch(docId: string, branch: string): Promise<string | null> {
  const doc = project() ? documentOf(project()!, docId) : undefined;
  if (!doc) return null;
  if (branch === MAIN) return openFile(fullPath(doc.path));
  const rel = workFile(doc.id, branch, extOfDoc(doc));
  const path = fullPath(rel);
  if (!(await docFs.exists(path).catch(() => false))) {
    const head = headVersion(docId, branch);
    const ok = await guarded(async () => {
      if (head) {
        await materialize(head, rel, await derivedDocId(doc.id, { branch }));
        setBase(rel, head.id);
      } else await docFs.install(path, await docFs.read(fullPath(doc.path)));
      return true;
    });
    if (!ok) return null;
  }
  return openFile(path);
}

/**
 * New branch of a document from the head of the branch of `appId` (fork: personal branch `fork/<me>/<name>`), then its
 * working file opened.
 */
export async function createBranch(appId: string, name: string, fork = false): Promise<string | null> {
  const link = linkOf(appId);
  if (!link) return (setMessage(tt("err.notInProject")), null);
  const from = headVersion(link.doc.id, link.branch ?? MAIN);
  if (!from) return (setMessage(tt("err.no-version")), null);
  let branch = fork ? forkBranchName(currentUser(), name || link.doc.name) : name.trim();
  // A second fork of the same name: numbered.
  for (let n = 2; fork && refsOf(link.doc.id)?.branches[branch]; n++) branch = `${forkBranchName(currentUser(), name || link.doc.name)}-${n}`;
  if (!(await run({ type: "branch", docId: link.doc.id, name: branch, from: from.id, fork }, link.doc.id))) return null;
  const id = await openBranch(link.doc.id, branch);
  if (id) setMessage(tt(fork ? "msg.forked" : "msg.branched").replace("{branch}", branch).replace("{name}", link.doc.name));
  return id;
}

/**
 * « Propose »: the changes of the copy are sent for review. Its working file is saved and published first when it
 * holds changes not published yet; a copy identical to the current version of main is refused with a message.
 */
export async function proposeBranch(docId: string, branch: string, message = "", opts: { preview?: string } = {}): Promise<boolean> {
  const doc = project() ? documentOf(project()!, docId) : undefined;
  if (!doc) return false;
  const rel = workFile(doc.id, branch, extOfDoc(doc));
  const link: DocLink = { doc, branch, snapshot: null, rel };
  const tab = openTabOf(rel);
  if (tab && isDirty(tab) && !(await saveDoc(tab))) return false;
  if (await docFs.exists(fullPath(rel)).catch(() => false)) {
    const r = await publishLink(link, tab ?? "", message || tt("cr.proposalVersion"), { quiet: true });
    if (r === null) return false;
    if (r === "stale") return (setMessage(tt("err.stale")), false);
  }
  const head = headVersion(docId, branch);
  const main = headVersion(docId, MAIN);
  if (!head || (main && head.content === main.content)) return (setMessage(tt("err.nothingToPropose").replace("{name}", doc.name)), false);
  const ok = await run({ type: "branch-status", docId, name: branch, status: "proposed", ...(message.trim() ? { message: message.trim() } : {}), ...(opts.preview ? { preview: opts.preview } : {}) }, docId);
  if (ok) setMessage(tt("msg.proposed").replace("{name}", doc.name));
  return ok;
}

/**
 * One-click fork of a project document (reserved by someone else, asleep, or free), without opening it first: personal
 * branch `fork/<me>/<message>` from the head of main, then its working file opened.
 */
export async function forkDocument(docId: string, message = ""): Promise<string | null> {
  const doc = project() ? documentOf(project()!, docId) : undefined;
  if (!doc) return null;
  const from = headVersion(docId, MAIN);
  if (!from) return (setMessage(tt("err.no-version")), null);
  const base = forkBranchName(currentUser(), message.trim() || doc.name);
  let branch = base;
  for (let n = 2; refsOf(docId)?.branches[branch]; n++) branch = `${base}-${n}`;
  if (!(await run({ type: "branch", docId, name: branch, from: from.id, fork: true }, docId))) return null;
  const id = await openBranch(docId, branch);
  if (id) setMessage(tt("msg.forked").replace("{branch}", branch).replace("{name}", doc.name));
  return id;
}

// --- Reservations -------------------------------------------------------------------------------------------------------------

export async function reserveDoc(docId: string, message: string, dueDays?: number): Promise<boolean> {
  const due = dueDays && dueDays > 0 ? new Date(clock().getTime() + dueDays * 86_400_000).toISOString() : undefined;
  const ok = await run({ type: "reserve", docId, message, ...(due ? { due } : {}) }, docId);
  if (ok) setMessage(tt("msg.reserved").replace("{name}", documentOf(project()!, docId)?.name ?? ""));
  return ok;
}

export async function releaseDoc(docId: string): Promise<boolean> {
  const ok = await run({ type: "release", docId }, docId);
  if (ok) setMessage(tt("msg.released").replace("{name}", documentOf(project()!, docId)?.name ?? ""));
  return ok;
}

/** Reservation of someone else, still active, shown as a banner when the document is open (not dismissed). */
export function bannerFor(appId: string): ReservationInfo | null {
  const link = linkOf(appId);
  if (!link || link.branch !== MAIN || dismissed().includes(link.doc.id)) return null;
  const st = docStatus(link.doc.id);
  return st.state === "reserved" && st.info && st.info.reservation.by !== currentUser() ? st.info : null;
}
export const dismissBanner = (docId: string) => setDismissed((d) => [...d, docId]);

// --- Occurrences -------------------------------------------------------------------------------------------------------------

/** Project link and status of a top-level occurrence of the active assembly. */
export function occurrenceOf(componentId: string): { link: DocLink; status: OccurrenceStatus } | null {
  const c = ws.asm?.components.find((x) => x.id === componentId);
  const target = c ? (c.assemblyId ?? c.partId) : "";
  const link = target ? linkOf(target) : null;
  if (!link) return null;
  return { link, status: occurrenceStatus({ docId: link.doc.id, frozen: link.snapshot }, refsOf(link.doc.id), versionOf) };
}

function setOccurrenceDoc(componentId: string, docId: string): void {
  commitAsm((a) => {
    const c = a.components.find((x) => x.id === componentId);
    if (!c) return;
    if (c.assemblyId) c.assemblyId = docId;
    else c.partId = docId;
  });
}

/** Freezes an occurrence on a published version (default: the head of main): it shows its read-only copy. */
export async function freezeOccurrence(componentId: string, versionId?: string): Promise<boolean> {
  const o = occurrenceOf(componentId);
  if (!o) return (setMessage(tt("err.notInProject")), false);
  const v = versionId ?? headOf(refsOf(o.link.doc.id) ?? { format: 1, docId: "", branches: {} }, MAIN);
  if (!v) return (setMessage(tt("err.no-version")), false);
  const id = await openVersion(v, false);
  if (!id) return false;
  setOccurrenceDoc(componentId, id);
  setMessage(tt("msg.frozen").replace("{v}", shortId(v)));
  return true;
}

/** The occurrence follows the main branch again (its working file). */
export async function followOccurrence(componentId: string): Promise<boolean> {
  const o = occurrenceOf(componentId);
  if (!o) return false;
  const path = fullPath(o.link.doc.path);
  let id = docAtPath(path);
  if (!id || !ws.entries.some((e) => e.id === id)) {
    const was = new Set(ws.entries.map((e) => e.id));
    id = (await openFile(path, { activate: false })) ?? undefined;
    if (id && !was.has(id)) hideTab(id);
  }
  if (!id) return false;
  setOccurrenceDoc(componentId, id);
  setMessage(tt("msg.follows"));
  return true;
}

/** Frozen occurrence moved to the newest version of main (stays frozen). */
export const updateOccurrence = (componentId: string) => freezeOccurrence(componentId);

// --- Read-only copies -------------------------------------------------------------------------------------------------------------

/** A version copy (`.cadycam/snapshots/`) is read-only, with or without the project open. */
function lockReason(docId?: string): string | null {
  const id = docId ?? editedDoc();
  const file = id ? docFile(id) : undefined;
  const m = file ? /(?:^|\/)\.cadycam\/snapshots\/[^/]+\/([0-9a-f]{64})\.[A-Za-z0-9]+$/.exec(normalize(file)) : null;
  return m ? tt("lock.snapshot").replace("{v}", shortId(m[1]!)) : null;
}

export function installLock(): void {
  setDocLockSource(lockReason, (reason) => setMessage(reason));
  // Firefox / Safari: a folder of the disk chosen again (File › Project folder) leaves the browser's storage, where the
  // open project lives: it is closed rather than left reading files that are no longer there.
  createRoot(() =>
    createEffect(
      on(
        () => docFs.kind,
        (kind, prev) => {
          if (prev === "storage" && kind !== "storage" && backend()) {
            closeProject();
            setMessage(tt("msg.storageLeft"));
          }
        },
        { defer: true },
      ),
    ),
  );
}

// --- Project graph --------------------------------------------------------------------------------------------------------------

/**
 * Top-level JSON files of the working file of each project document (main), for the project graph; a document whose
 * file cannot be read is left out (an "unreadable" node).
 */
export async function readGraphFiles(): Promise<Record<string, Record<string, unknown> | undefined>> {
  const p = project();
  const out: Record<string, Record<string, unknown> | undefined> = {};
  if (!p) return out;
  for (const d of p.documents) {
    try {
      const files = unzipSync(await docFs.read(fullPath(d.path)), { filter: (f) => keptInVersion(f.name) });
      const parsed: Record<string, unknown> = {};
      for (const [name, bytes] of Object.entries(files)) parsed[name] = JSON.parse(strFromU8(bytes));
      out[d.id] = parsed;
    } catch {
      out[d.id] = undefined;
    }
  }
  return out;
}

/** Opens the working file of a project document (main), or shows it when it is already open. */
export async function openProjectDoc(docId: string): Promise<string | null> {
  const d = project() ? documentOf(project()!, docId) : undefined;
  if (!d) return null;
  const id = docAtPath(fullPath(d.path));
  if (id && ws.entries.some((e) => e.id === id)) {
    activate(id);
    return id;
  }
  return openBranch(docId, MAIN);
}

// --- Change requests (L7, rule "owner") ---------------------------------------------------------------------------------------

/** Change requests of the project: pending, accepted, rejected (reactive). */
export function requests(): ChangeRequest[] {
  const s = state();
  return s ? changeRequests(s.project, s.refs, versionOf) : [];
}

/** May the current user decide (owner or maintainer)? */
export const canDecide = (): boolean => !!project() && isManager(project()!, currentUser());

/**
 * Accepts a change request: the head of the branch becomes a new version of main (parents: head of main, head of the
 * branch), the main working file takes its content. `force`: main moved since the branch was made, accepted anyway.
 */
export async function acceptRequest(docId: string, branch: string, force = false): Promise<boolean> {
  const r = refsOf(docId);
  const doc = project() ? documentOf(project()!, docId) : undefined;
  if (!r || !doc) return false;
  const by = r.branches[branch]?.createdBy ?? /^fork\/([^/]+)\//.exec(branch)?.[1];
  const copy = by ? tt("plain.copyOf").replace("{user}", by) : branch;
  const v = await mergeVersion(r, branch, versionOf, currentUser(), nowIso(), tt("cr.mergeMessage").replace("{branch}", copy));
  if (!v) return (setMessage(tt("err.no-version")), false);
  if (!(await run({ type: "accept", docId, name: branch, version: v, ...(force ? { force: true } : {}) }, docId))) return false;
  setVersions((all) => ({ ...all, [v.id]: v }));
  // The main working file and its open tab follow the accepted content, unless they hold changes of their own
  // (then the panel offers to reload or to keep them as a proposal).
  const done = await guarded(() => bringUp(doc, doc.path, v));
  setMessage(tt(done === "kept" ? "cr.acceptedKept" : "cr.accepted").replace("{name}", doc.name).replace("{v}", shortId(v.id)));
  return true;
}

// --- Update of a proposal whose official version moved ----------------------------------------------------------------------

/** Merge of a proposal with the official version waiting for choices (conflicts) or a confirmation (issues). */
export interface ProposalMerge {
  docId: string;
  branch: string;
  docName: string;
  conflicts: MergeConflict[];
  /** Choices already made (kept when the dialog opens again). */
  choices: Record<string, MergeSide>;
  /** Problems of the merged document (a feature on a sketch deleted on the other side…), shown before confirming. */
  issues: DocIssue[];
  /** « Merge and accept » (a manager): accepted once updated. */
  accept: boolean;
}
const [proposalMerge, setProposalMerge] = createSignal<ProposalMerge | null>(null);
export { proposalMerge, setProposalMerge };

/** May the user update this proposal (pending, main moved): its author, or a manager (owner, admin). */
export const canUpdateRequest = (r: ChangeRequest): boolean => canUpdate(r, currentUser(), canDecide());

/** The working file of the branch holds changes not published (saved or not): an update would leave them behind. */
async function branchFileChanged(doc: ProjectDocument, branch: string, head: Version): Promise<boolean> {
  const rel = workFile(doc.id, branch, extOfDoc(doc));
  const tab = openTabOf(rel);
  if (tab && isDirty(tab)) return true;
  if (!(await docFs.exists(fullPath(rel)).catch(() => false))) return false;
  const { hash } = await contentOfFile({ doc, branch, snapshot: null, rel }, tab ?? "");
  const base = baseOf(rel);
  return hash !== head.content && hash !== base?.content;
}

/**
 * « Update the proposal »: the official version merged into the proposal (merge.ts: features, components, mates by
 * id, parameters by name), published on its branch with parents [head of the branch, head of main]; the normal accept
 * then takes it. With conflicts (or problems in the merged document) nothing is published: the dialog asks a choice per
 * conflict (`choices`) and the confirmation of the problems shown (`confirmed`), or cancels. "updated": published; "dialog": waiting for the user; false: refused or failed.
 */
export async function updateRequest(docId: string, branch: string, opts: { choices?: Record<string, MergeSide>; confirmed?: readonly DocIssue[]; accept?: boolean } = {}): Promise<"updated" | "dialog" | false> {
  // Online: the newest state first (main or the copy may have moved meanwhile).
  if (backend() instanceof ServerProjectBackend) await pull();
  const refs = refsOf(docId);
  const doc = project() ? documentOf(project()!, docId) : undefined;
  const b = backend();
  const main = headVersion(docId);
  const head = headVersion(docId, branch);
  if (!refs || !doc || !b || !main || !head) return (setMessage(tt("err.no-version")), false);
  const r = requests().find((x) => x.docId === docId && x.branch === branch);
  if (!r || !canUpdateRequest(r)) {
    if (r && r.state === "pending" && isAncestor(versionOf, main.id, head.id)) return (setMessage(tt("cr.upToDate").replace("{name}", doc.name)), false);
    return (setMessage(tt("err.forbidden")), false);
  }
  if (await branchFileChanged(doc, branch, head).catch(() => false)) return (setMessage(tt("cr.updateUnpublished").replace("{name}", doc.name)), false);
  const choices = opts.choices ?? {};
  const merged = await guarded(async () => {
    const baseId = mergeBase(versionOf, main.id, head.id);
    const [base, ours, theirs] = await Promise.all([baseId ? contentOf(baseId) : Promise.resolve(null), b.getObject(main.content), b.getObject(head.content)]);
    const result = mergeContent(base, ours, theirs, choices);
    return { result, issues: mergeIssues(ours, theirs, result.content) };
  });
  if (!merged) return false;
  const { result, issues } = merged;
  // Problems already shown and confirmed in the dialog do not stop it again; a new one (another choice) does.
  const seen = new Set((opts.confirmed ?? []).map((i) => JSON.stringify(i)));
  if (result.unresolved > 0 || issues.some((i) => !seen.has(JSON.stringify(i)))) {
    setProposalMerge({ docId, branch, docName: doc.name, conflicts: result.conflicts, choices, issues, accept: !!opts.accept });
    return "dialog";
  }
  const v = await guarded(async () => {
    const hash = await contentHash(result.content);
    if (!(await b.hasObject(hash))) await b.putObject(hash, result.content);
    return updateVersion(refs, branch, hash, versionOf, currentUser(), nowIso(), tt("cr.updateMessage"));
  });
  if (!v) return false;
  if (!(await run({ type: "publish", version: v }, docId))) return false;
  // The working file of the copy, if there is one here, follows (it held no change of its own: checked above).
  const rel = workFile(doc.id, branch, extOfDoc(doc));
  await guarded(async () => {
    if (!(await docFs.exists(fullPath(rel)).catch(() => false))) return;
    await materialize(v, rel, await derivedDocId(doc.id, { branch }));
    setBase(rel, v.id);
    setWritten((w) => ({ ...w, [normalize(fullPath(rel))]: v.content }));
    const tab = openTabOf(rel);
    if (tab) {
      markSaved([tab]);
      await reloadFile(fullPath(rel));
    }
  });
  setMessage(tt("cr.updated").replace("{name}", doc.name).replace("{n}", String(result.conflicts.length)));
  return "updated";
}

export async function rejectRequest(docId: string, branch: string, reason: string): Promise<boolean> {
  const ok = await run({ type: "reject", docId, name: branch, reason }, docId);
  if (ok) setMessage(tt("cr.rejected").replace("{branch}", branch));
  return ok;
}

// --- Simple path: « Propose a change », « Send my change », votes ---------------------------------------------------------------

const bytesUrl = (b: Uint8Array | undefined): string | null => {
  if (!b?.length) return null;
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(bin)}`;
};
const BEFORE_KEY = "cad.project.before";
/** Picture of the official version taken when the copy was made (shown « before » with the request). */
function rememberBefore(docId: string, branch: string, url: string | null): void {
  if (!url) return;
  try {
    const all = JSON.parse(localStorage.getItem(BEFORE_KEY) ?? "{}") as Record<string, string>;
    const keys = Object.keys(all);
    // A few pictures only (localStorage is small).
    for (const k of keys.slice(0, Math.max(0, keys.length - 7))) delete all[k];
    all[`${docId}/${branch}`] = url;
    localStorage.setItem(BEFORE_KEY, JSON.stringify(all));
  } catch {
    /* private mode, full */
  }
}
function beforeOf(docId: string, branch: string): string | null {
  try {
    return (JSON.parse(localStorage.getItem(BEFORE_KEY) ?? "{}") as Record<string, string>)[`${docId}/${branch}`] ?? null;
  } catch {
    return null;
  }
}

/** May the user publish the official version directly (owner or admin)? Others propose a change. */
export const canPublishMain = (): boolean => canDecide();

/** Personal copy of the user on a document, still open (newest), if any. */
export function myCopy(docId: string): Branch | null {
  return branchesOf(docId).filter((b) => b.fork && b.name !== MAIN && b.createdBy === currentUser() && (b.status === "active" || b.status === "proposed")).at(-1) ?? null;
}

/** Name of a branch in plain words: « Official version », « My working copy », « Copy of Bob ». */
export function branchLabel(name: string | null | undefined, docId?: string): string {
  if (!name || name === MAIN) return tt("plain.main");
  const b = docId ? refsOf(docId)?.branches[name] : undefined;
  const by = b?.createdBy ?? /^fork\/([^/]+)\//.exec(name)?.[1];
  if (by === currentUser()) return tt("plain.myCopy");
  return by ? tt("plain.copyOf").replace("{user}", by) : name;
}

/**
 * « Propose a change » on a document of the project: the user's copy (opened again when it exists), made from the
 * official version otherwise; the official tab is closed when it holds no change (one tab, no mistake), and a picture
 * of the official version is kept for the « before / after » of the request.
 */
export async function proposeEdit(appId: string): Promise<string | null> {
  const link = linkOf(appId);
  if (!link) return (setMessage(tt("err.notInProject")), null);
  const existing = myCopy(link.doc.id);
  if (existing?.status === "active") {
    const id = await openBranch(link.doc.id, existing.name);
    if (id) setMessage(tt("edit.reopened").replace("{name}", link.doc.name));
    return id;
  }
  const before = bytesUrl(thumbnailOf(appId));
  const id = await createBranch(appId, "", true);
  if (!id) return null;
  const branch = linkOf(id)?.branch;
  if (branch) rememberBefore(link.doc.id, branch, before);
  if (id !== appId && (link.branch ?? MAIN) === MAIN && !isDirty(appId)) await closeDocument(appId).catch(() => undefined);
  setMessage(tt("edit.started").replace("{name}", link.doc.name));
  return id;
}

/**
 * What the copy changes compared with the official version, before sending: the copy saved first (it is the user's
 * working copy: nothing official is touched), then read from its file.
 */
export async function pendingChanges(docId: string, branch: string): Promise<ContentDiff | null> {
  const doc = project() ? documentOf(project()!, docId) : undefined;
  if (!doc) return null;
  const rel = workFile(doc.id, branch, extOfDoc(doc));
  const tab = openTabOf(rel);
  if (tab && isDirty(tab) && !(await saveDoc(tab))) return null;
  try {
    const { obj } = await contentOfFile({ doc, branch, snapshot: null, rel }, tab ?? "");
    const main = headVersion(docId);
    return diffContent(main ? await contentOf(main.id) : null, obj);
  } catch {
    return null;
  }
}

/** Pictures of a change before sending: the official version (kept when the copy was made) and the copy now. */
export function editPreview(docId: string, branch: string): { before: string | null; after: string | null } {
  const doc = project() ? documentOf(project()!, docId) : undefined;
  const tab = doc ? openTabOf(workFile(doc.id, branch, extOfDoc(doc))) : undefined;
  return { before: beforeOf(docId, branch), after: tab ? bytesUrl(thumbnailOf(tab)) : null };
}

/** « Send my change »: the copy saved, published and proposed with its message and its pictures before / after. */
export async function sendEdit(docId: string, branch: string, message: string, pictures?: { before: string | null; after: string | null }): Promise<boolean> {
  const doc = project() ? documentOf(project()!, docId) : undefined;
  const b = backend();
  if (!doc || !b) return false;
  const pics = pictures ?? editPreview(docId, branch);
  let preview: string | undefined;
  if (pics.before || pics.after) {
    try {
      const obj: ContentObject = { format: "cadycam.object", kind: doc.kind, ext: extOfDoc(doc), files: { "preview.json": { before: pics.before, after: pics.after } } };
      const hash = await contentHash(obj);
      if (!(await b.hasObject(hash))) await b.putObject(hash, obj);
      preview = hash;
    } catch (e) {
      // The request goes without pictures rather than not at all.
      console.warn("preview:", e);
    }
  }
  return proposeBranch(docId, branch, message, preview ? { preview } : {});
}

/** Pictures before / after of a change request, if it has some. */
export async function previewOf(r: ChangeRequest): Promise<{ before: string | null; after: string | null } | null> {
  const h = r.proposal?.preview;
  const b = backend();
  if (!h || !b) return null;
  const o = await b.getObject(h).catch(() => null);
  const p = o?.files["preview.json"] as { before?: unknown; after?: unknown } | undefined;
  const ok = (v: unknown) => (typeof v === "string" && v.startsWith("data:image/") ? v : null);
  return p ? { before: ok(p.before), after: ok(p.after) } : null;
}

/** Votes of a request against the rule of the project. */
export const tallyOfRequest = (r: ChangeRequest): RequestTally | null => (project() ? tallyOf(project()!, r) : null);

/** 👍 / 👎 (null: withdrawn) of the user on a pending change request, with an optional word. */
export async function voteRequest(r: ChangeRequest, vote: "up" | "down" | null, comment = ""): Promise<boolean> {
  if (r.author === currentUser()) return (setMessage(tt("vote.own")), false);
  const ok = await run({ type: "request-vote", docId: r.docId, name: r.branch, vote, ...(comment.trim() ? { comment: comment.trim() } : {}) }, r.docId);
  if (!ok) return false;
  const now = requests().find((x) => x.docId === r.docId && x.branch === r.branch) ?? r;
  const t = tallyOfRequest(now);
  const base = vote === null ? tt("vote.withdrawn") : tt(vote === "up" ? "vote.doneUp" : "vote.doneDown");
  const ready = t && t.rule !== "owner" && t.ready ? ` ${tt("vote.readyMsg")}` : "";
  setMessage(`${base.replace("{name}", r.docName)}${ready}`);
  return true;
}

/** Content of a version (diff summary of a change request). */
export const contentOf = (versionId: string): Promise<ContentObject | null> => {
  const v = versionOf(versionId);
  const b = backend();
  return v && b ? b.getObject(v.content).catch(() => null) : Promise.resolve(null);
};

// --- Automatic naming ---------------------------------------------------------------------------------------------------------

/**
 * Part number of a PLM vault for a file, if the PLM module (premium) knows it: the naming reuses it instead of a second
 * number. The PLM module exposes no hook yet; one can be given here (`setPlmNumberSource`).
 */
let plmNumberSource: ((path: string) => Promise<string | null>) | null = null;
export function setPlmNumberSource(fn: ((path: string) => Promise<string | null>) | null): void {
  plmNumberSource = fn;
}

export const setNaming = (naming: NamingSettings): Promise<boolean> => run({ type: "settings", patch: { naming } });

/** Renames the file of a numbered document from the template (same folder, same id); an open tab follows. */
export async function renameFromTemplate(docId: string): Promise<boolean> {
  const p = project();
  const doc = p ? documentOf(p, docId) : undefined;
  if (!p || !doc?.number) return false;
  const rel = namedPath(p, doc);
  if (rel === doc.path) return true;
  const ok = await guarded(async () => {
    const from = fullPath(doc.path);
    const to = fullPath(rel);
    if (await docFs.exists(to).catch(() => false)) throw new Error(tt("err.duplicate-path"));
    await docFs.install(to, await docFs.read(from));
    return true;
  });
  if (!ok) return false;
  const open = docAtPath(fullPath(doc.path));
  if (!(await run({ type: "move-document", docId, path: rel }))) return false;
  if (open) setDocFile(open, fullPath(rel));
  await docFs.remove?.(fullPath(doc.path)).catch(() => undefined);
  return true;
}

/**
 * A document file moved by the application (AI tools: rename, save as): the project document at `from` now lives at
 * `to` (same id, versions kept), renamed `name`. Outside the project folder: left as it is.
 */
export async function followMovedFile(from: string, to: string, name: string): Promise<void> {
  const p = project();
  const relFrom = p ? projectRel(from) : null;
  const doc = p && relFrom !== null ? documentAt(p, relFrom) : undefined;
  if (!doc) return;
  const relTo = projectRel(to);
  if (relTo === null || parseProjectPath(relTo)) return void setMessage(tt("err.outside"));
  await run({ type: "move-document", docId: doc.id, path: relTo, ...(name ? { name } : {}) });
}

/**
 * After a git pull: documents numbered twice (added at the same time by two members) renumbered, the unpublished ones
 * only; returns how many.
 */
export async function fixNumbers(): Promise<number> {
  const s = state();
  if (!s?.project.settings.naming?.enabled) return 0;
  const { project: p, renumbered } = renumberDuplicates(s.project, (id) => !!headOf(s.refs[id] ?? { format: 1, docId: id, branches: {} }, MAIN));
  if (!renumbered.length) return 0;
  const b = backend();
  if (b instanceof LocalProjectBackend) {
    await guarded(() => b.saveProject(p));
    setState({ ...s, project: p });
  }
  return renumbered.length;
}

// --- Fork in a sub-assembly -----------------------------------------------------------------------------------------------------

/**
 * "Replace by a fork in this sub-assembly": a personal branch of the part of the occurrence (from the head of main),
 * placed instead of the part in the active assembly only: this occurrence, or `all` its occurrences in this assembly.
 * Other assemblies keep the part.
 */
export async function replaceByFork(componentId: string, all = false): Promise<string | null> {
  const o = occurrenceOf(componentId);
  if (!o) return (setMessage(tt("err.notInProject")), null);
  const c = ws.asm?.components.find((x) => x.id === componentId);
  const target = c ? (c.assemblyId ?? c.partId) : "";
  const docId = o.link.doc.id;
  const from = headVersion(docId, MAIN);
  if (!from) return (setMessage(tt("err.no-version")), null);
  const base = forkBranchName(currentUser(), `${ws.asm?.name ?? "asm"}-${o.link.doc.name}`);
  let branch = base;
  for (let n = 2; refsOf(docId)?.branches[branch]; n++) branch = `${base}-${n}`;
  if (!(await run({ type: "branch", docId, name: branch, from: from.id, fork: true }, docId))) return null;
  const was = new Set(ws.entries.map((e) => e.id));
  const asmTab = ws.activeId;
  const id = await openBranch(docId, branch);
  if (!id) return null;
  if (!was.has(id)) hideTab(id);
  if (asmTab) activate(asmTab);
  const ids = all ? (ws.asm?.components ?? []).filter((x) => (x.assemblyId ?? x.partId) === target).map((x) => x.id) : [componentId];
  for (const cid of ids) setOccurrenceDoc(cid, id);
  setMessage(tt("msg.forkedHere").replace("{branch}", branch).replace("{n}", String(ids.length)));
  return branch;
}
