import type { AiToolOutcome, AiToolSpec } from "@app/host.ts";
import { docAtPath, docFs } from "@app/docfiles/fs.ts";
import { kindOf, nameOf } from "@app/docfiles/documents.ts";
import { ws } from "@app/workspace.ts";
import { uiLang } from "@app/i18n.ts";
import { activeGrant } from "@app/license.ts";
import { isOfficial } from "./ui/official-grant.ts";
import { listCommunity, type CommunityProject } from "./ui/server-backend.ts";
import { BADGE_MARKS, BADGE_STATES, isBadgeState, MAIN, TASK_STATUSES, commentsOf, shortId, type ChangeRequest, type ProjectDocument, type Task, type TaskPatch, type TaskStatus, type Version } from "./engine/index.ts";
import { closesAt, mayClosePoll, pollClosed, pollResult, pollsOf, type Page, type PollDef } from "./engine/discussion.ts";
import {
  acceptAndOpen,
  acceptRequest,
  addDocument,
  addDocumentAt,
  addOpenDocuments,
  backend,
  branchesOf,
  canDecide,
  createBranch,
  createProject,
  currentUser,
  docStatus,
  editedDoc,
  forkCurrent,
  forkDocument,
  fullPath,
  headVersion,
  historyOf,
  invitations,
  isOnline,
  online,
  joinCurrent,
  linkOf,
  listProjectsOnline,
  projectApi,
  nowIso,
  openBranch,
  openOnline,
  openProjectAt,
  openProjectDoc,
  project,
  proposeBranch,
  publishVersion,
  pull,
  receivedInvitations,
  refresh,
  refsOf,
  reloadIfChanged,
  rejectRequest,
  projectsFolder,
  tallyOfRequest,
  voteRequest,
  addMember,
  shareOnline,
  releaseDoc,
  requests,
  reserveDoc,
  signedIn,
  storageProjectFolders,
  syncState,
  unpublished,
  withMessages,
  type Told,
} from "./ui/store.ts";
import { addComment, createTask, newTeamId, tasks, team, updateTask } from "./ui/team-store.ts";
import { closePoll, createPage, pages, savePage, savePoll, vote } from "./ui/DiscussionView.tsx";
import { docProps, saveWiki, textOfRevision, wikiPage } from "./ui/wiki.ts";
import { applyBadges, badgeDefs, badgeLabel, badgeLog, badgesOf, canDefineBadges, canSetBadges, countsByBadge, createBadgeDef, deleteBadgeDef } from "./ui/badges-store.ts";
import { banMember, loadModeration, moderation, panel, resolveReport, sendReport, setContentHidden, unbanMember, userIdOf } from "./ui/moderation.ts";

/**
 * AI tools of the versioned project (chat of the AI tab and MCP servers, through the `aiTools` slot). Thin layer over
 * the store: every command the Project panel runs is reachable, without any dialog waiting for a click. A refusal
 * answers `{ error, code, next }`: what was told in the status bar, a stable code, and what to call next.
 */

type Args = Record<string, unknown>;

const text = (v: unknown, isError = false): AiToolOutcome => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }], ...(isError ? { isError: true } : {}) });

/** What to do after a refusal, by code (codes of the engine, of the server, and of these tools). */
const NEXT: Record<string, string> = {
  "no-project": "open one: project_open (online id, folder, or create), or project_join (invitation or public project)",
  "unknown-document": "project_status lists the documents of the project; project_add_document adds an open document",
  "not-open": "project_open with document opens it, then call again",
  "not-in-project": "project_add_document adds the active document to the project",
  "nothing-new": "nothing changed since the last version: modify the document first",
  stale:
    "someone published a newer version meanwhile: on_stale 'propose' keeps yours as a change request, 'reload' takes theirs (your changes are lost); or project_sync first",
  reserved: "someone else takes care of it: project_fork makes a personal copy to change, then project_propose",
  "not-reserved": "nothing to release",
  "sign-in": "the user must sign in to their account in the application (account menu), then call again",
  "not-member": "project_join first (invitation, or public project)",
  // Private online projects (server private-quota.ts): Premium only, 5 at most without a subscription. Never make a
  // project public on your own: its data may be sensitive; ask the user.
  premium_required:
    "private online projects need a Premium account: ask the user whether to share it as public (visibility 'public'), keep it local (folder, NAS or private git: free), or get Premium (Project panel: See the Premium offer)",
  private_limit:
    "the account already has the most private online projects of Premium (5): ask the user whether to share this one as public, keep it local (folder, NAS or git), make another one public, or subscribe",
  forbidden: "only the owner or a maintainer of the project can do this; ask them (project_status lists the members and roles)",
  "not-allowed": "only the owner or a maintainer of the project decides; ask them (project_status lists the members and roles)",
  "unknown-branch": "project_status lists the branches of each document",
  "main-moved": "main changed since the copy was made: review it, then force true to accept anyway",
  "nothing-to-propose": "the copy is identical to the current version: change it first",
  "not-proposed": "project_requests lists the pending requests",
  "no-version": "publish a first version of the document (project_publish_version)",
  "no-copy": "project_fork makes a personal copy of the document; change it, then project_propose",
  "read-only": "this tab is an old version (read only): project_open with document opens the current one",
  "folder-taken": "that folder holds another project: give another folder",
  "no-project-here": "no project in that folder: project_open without arguments lists the choices",
  "unknown-task": "project_tasks action list gives the task ids",
  "unknown-page": "project_discussion action list gives the page ids",
  "unknown-poll": "project_discussion action read gives the polls of a page",
  "unknown-revision": "project_wiki action history lists the revisions (index 0 = the oldest)",
  "poll-closed": "the poll is closed: votes are no longer accepted",
  "bad-format": "a value is missing or invalid (see the input schema)",
  choose: "call again with one of the choices",
  "not-online": "this works on an online project only (Project panel › Share online, or project_open with id)",
  offline: "the server cannot be reached: try again later",
  banned: "the user is banned from this project: they can read it, nothing else; only its managers lift the ban",
  suspended: "the account is suspended from every public project by the cadycam moderators: nothing to do here",
  hidden: "this content is hidden while the moderators decide: only a manager changes or shows it again",
  rate_limited: "too many reports from this account: try again in an hour",
  not_found: "project_moderation action list (managers) or project_status / project_discussion give the names and ids",
  banned_account: "that account is banned from the project: project_moderation action unban first",
  "unknown-badge": "project_badges action list gives the badges of the project (ids and names)",
};

/** Refusal readable by the assistant. */
function fail(code: string, error: string, extra: Record<string, unknown> = {}): AiToolOutcome {
  return text({ error, code, ...extra, ...(NEXT[code] ? { next: NEXT[code] } : {}) }, true);
}

/** Refusal from what a store command told: its last message and the code of its last error (or `fallback`). */
function refused(t: Told, fallback: string, fallbackText: string): AiToolOutcome {
  const code = t.errors.at(-1) ?? fallback;
  return fail(code, t.messages.filter(Boolean).at(-1) ?? fallbackText);
}

const told = (t: Told) => t.messages.filter(Boolean).at(-1);

const brief = (v: Version | undefined) => (v ? { id: shortId(v.id), branch: v.branch, author: v.author, at: v.at, message: v.message, parents: v.parents.map(shortId) } : null);

const noProject = () => fail("no-project", "no project open");

/** Open document whose name, path or id is `s` (tabs of the workspace). */
function openTab(s: string): string | null {
  const low = s.toLowerCase();
  return ws.entries.find((e) => e.id === s)?.id ?? ws.entries.find((e) => nameOf(e.id).toLowerCase() === low)?.id ?? null;
}

/** Project document from a name, path or id (default: the active document). */
function docArg(v: unknown): { doc: ProjectDocument; appId: string | null } | AiToolOutcome {
  const p = project();
  if (!p) return noProject();
  const s = String(v ?? "").trim();
  if (!s) {
    const l = linkOf(editedDoc());
    return l ? { doc: l.doc, appId: editedDoc() } : fail("not-in-project", "the active document is not in the project: give document");
  }
  const low = s.toLowerCase();
  const doc = p.documents.find((d) => d.id === s) ?? p.documents.find((d) => d.name.toLowerCase() === low) ?? p.documents.find((d) => d.path.toLowerCase() === low);
  if (!doc) return fail("unknown-document", `document "${s}" not found`, { documents: p.documents.map((d) => d.name) });
  // Open document on the main branch, or the active one when it is a branch of this document.
  const active = linkOf(editedDoc());
  const appId = active?.doc.id === doc.id && !active.snapshot ? editedDoc() : (docAtPath(fullPath(doc.path)) ?? null);
  return { doc, appId: appId && ws.entries.some((e) => e.id === appId) ? appId : null };
}
const isOutcome = (v: unknown): v is AiToolOutcome => !!v && typeof v === "object" && "content" in v;

function status(doc: ProjectDocument) {
  const st = docStatus(doc.id);
  const r = st.info?.reservation;
  return {
    name: doc.name,
    id: doc.id,
    kind: doc.kind,
    path: doc.path,
    state: st.state,
    ...(r ? { reservedBy: r.by, since: r.since, message: r.message, idleDays: st.info!.idleDays, ...(r.due ? { due: r.due } : {}) } : {}),
    last: brief(headVersion(doc.id)),
    branches: branchesOf(doc.id).map((b) => ({ name: b.name, head: b.head ? shortId(b.head) : null, fork: b.fork, status: b.status })),
    badges: badgesBrief(doc.id),
  };
}

/** Badges of a document for the assistant: its state and markers, with who set them and when. */
function badgesBrief(docId: string) {
  const v = badgesOf(docId);
  return {
    state: v.state ? { id: v.state.id, name: badgeLabel(v.state.id), by: v.state.by, at: v.state.at } : null,
    marks: v.marks.map((m) => ({ id: m.id, name: badgeLabel(m.id), by: m.by, at: m.at })),
  };
}

/** Where the project lives: local folder, online (with the role of the user), and the last synchronisation. */
function where() {
  const b = backend();
  const sync = syncState();
  return {
    storage: isOnline() ? "online" : docFs.kind === "snapshot" || docFs.kind === "storage" ? "browser-storage" : "local-folder",
    ...(isOnline() ? { lastSync: sync.at ? new Date(sync.at).toISOString() : null, ...(sync.error ? { syncError: sync.error } : {}) } : {}),
    ...(b && "info" in b && (b as { info?: { me?: { role?: string }; visibility?: string } }).info
      ? { role: (b as { info?: { me?: { role?: string } } }).info?.me?.role ?? null, visibility: (b as { info?: { visibility?: string } }).info?.visibility ?? null }
      : {}),
  };
}

// --- Status, open, join ------------------------------------------------------------------------------------------------------------

/** Documents listed by project_status at most, by default (a project of a thousand documents gave 300 KB). */
export const STATUS_PAGE = 100;

async function statusTool(a: Args): Promise<AiToolOutcome> {
  // project.json changed outside the application (script, editor, git): read again first.
  const reloaded = await reloadIfChanged().catch(() => false);
  const p = project();
  if (!p) return fail("no-project", "no project open", { invitations: invitations().map((i) => ({ id: i.id, project: i.projectName, projectId: i.projectId })) });
  if (a.document) {
    const d = docArg(a.document);
    return isOutcome(d) ? d : text(status(d.doc));
  }
  const active = linkOf(editedDoc());
  const pending = requests().filter((r) => r.state === "pending").length;
  // Documents: filtered (query: name or path) and paged (offset, limit).
  const q = String(a.query ?? "").trim().toLowerCase();
  const all = q ? p.documents.filter((d) => d.name.toLowerCase().includes(q) || d.path.toLowerCase().includes(q)) : p.documents;
  const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
  const limit = Math.max(1, Math.min(1000, Math.floor(Number(a.limit) || STATUS_PAGE)));
  const page = all.slice(offset, offset + limit);
  const more = offset + page.length < all.length;
  return text({
    ...(reloaded ? { reloaded: "project.json had changed on disk: read again" } : {}),
    project: p.name,
    id: p.id,
    user: currentUser(),
    ...where(),
    canDecide: canDecide(),
    // Official project of the team (the server's word): every Premium tool, MCP tools included, while the active
    // document is one of its documents; a fork is a project of its own, not official.
    ...(isOnline() ? { official: isOfficial(online()?.id) } : {}),
    premiumToolsOffered: activeGrant()?.id === "project.official",
    members: p.members.map((m) => ({ name: m.name, role: m.role })),
    reservationDays: p.settings.reservationDays,
    pendingRequests: pending,
    active: active ? { document: active.doc.name, branch: active.branch ?? MAIN, readOnlyVersion: active.snapshot ? shortId(active.snapshot) : null, unpublished: unpublished(editedDoc()) } : null,
    documentCount: p.documents.length,
    ...(q ? { matching: all.length } : {}),
    ...(offset || more ? { offset, ...(more ? { nextOffset: offset + page.length } : {}) } : {}),
    documents: a.names === true ? page.map((d) => ({ name: d.name, id: d.id, kind: d.kind, path: d.path })) : page.map(status),
  });
}

async function reloadTool(): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const before = project()!.documents.length;
  const t = await withMessages(async () => void (isOnline() ? await pull({ manual: true }) : await refresh()));
  if (!project()) return noProject();
  return text({ project: project()!.name, documents: project()!.documents.length, before, ...(told(t) ? { told: told(t) } : {}) });
}

/** Choices to open a project: online ones of the account, folders of the browser's storage. */
async function openChoices(): Promise<Record<string, unknown>> {
  const online = signedIn() ? await listProjectsOnline("mine").catch(() => []) : [];
  const folders = await storageProjectFolders().catch(() => []);
  return {
    ...(online.length ? { online: online.map((o) => ({ id: o.id, name: o.name, role: o.role, documents: o.documents })) } : {}),
    ...(folders.length ? { folders } : {}),
    ...(signedIn() ? {} : { note: "not signed in: online projects are not listed" }),
    ...(docFs.kind === "desktop" ? { hint: "on the desktop, folder is the absolute path of the project folder" } : {}),
  };
}

async function openTool(a: Args): Promise<AiToolOutcome> {
  const id = String(a.id ?? "").trim();
  const folder = typeof a.folder === "string" ? a.folder : undefined;
  const create = String(a.create ?? "").trim();
  const docName = String(a.document ?? "").trim();
  if (!id && folder === undefined && !create) {
    if (!docName) {
      const choices = await openChoices();
      return fail("choose", "give id (online project), folder, or create (new project name)", { choices, ...(project() ? { current: project()!.name } : {}) });
    }
    // A document of the project open: its main working file, or a branch.
    const d = docArg(docName);
    if (isOutcome(d)) return d;
    const branch = String(a.branch ?? "").trim() || MAIN;
    if (branch !== MAIN && !refsOf(d.doc.id)?.branches[branch]) return fail("unknown-branch", `branch "${branch}" not found`, { branches: branchesOf(d.doc.id).map((b) => b.name) });
    const t = await withMessages(() => (branch === MAIN ? openProjectDoc(d.doc.id) : openBranch(d.doc.id, branch)));
    return t.value ? text({ document: d.doc.name, branch, opened: true }) : refused(t, "not-open", "document not opened");
  }
  // A new project needs an account (its git history is authored by it); opening an existing one does not.
  if (create && !signedIn()) return fail("sign-in", "creating a project needs a signed-in cadycam account");
  // A new project without a folder: the default projects folder on the desktop (no picker; the web keeps its own).
  const createRoot = folder ?? (create && docFs.kind === "desktop" ? ((await projectsFolder(create)) ?? undefined) : undefined);
  const t = await withMessages(async () => (create ? createProject(create, createRoot !== undefined ? { root: createRoot } : {}) : id ? openOnline(id, "open", folder !== undefined ? { root: folder } : {}) : openProjectAt(folder!)));
  if (!t.value || !project()) return refused(t, id ? "not-member" : "no-project-here", "project not opened");
  const r = await statusTool({});
  return text({ opened: project()!.name, ...(told(t) ? { told: told(t) } : {}), status: JSON.parse((r.content[0] as { text: string }).text) as unknown });
}

async function joinTool(a: Args): Promise<AiToolOutcome> {
  if (!signedIn()) return fail("sign-in", "not signed in");
  const inv = String(a.invitation ?? "").trim();
  const id = String(a.id ?? "").trim();
  const root = typeof a.folder === "string" ? { root: a.folder } : {};
  if (!inv && !id) {
    // The open public project, when the user is not a member yet.
    const list = await receivedInvitations().catch(() => []);
    const pub = await listProjectsOnline("public", String(a.query ?? "")).catch(() => []);
    return fail("choose", "give invitation (id or project name) or id (public project)", {
      invitations: list.map((i) => ({ id: i.id, project: i.projectName, projectId: i.projectId, invitedBy: i.invitedBy, role: i.role })),
      public: pub.slice(0, 30).map((o) => ({ id: o.id, name: o.name, owner: o.owner, members: o.members, documents: o.documents, member: !!o.role })),
    });
  }
  let t: Told & { value: boolean };
  if (inv) {
    const list = await receivedInvitations().catch(() => []);
    const low = inv.toLowerCase();
    const found = list.find((i) => i.id === inv || i.projectId === inv) ?? list.find((i) => i.projectName.toLowerCase() === low);
    if (!found) return fail("choose", `invitation "${inv}" not found`, { invitations: list.map((i) => ({ id: i.id, project: i.projectName })) });
    t = await withMessages(() => acceptAndOpen(found, root));
  } else if (project()?.id === id && isOnline()) t = await withMessages(() => joinCurrent());
  else t = await withMessages(() => openOnline(id, "join", root));
  if (!t.value || !project()) return refused(t, "not-member", "not joined");
  return text({ joined: project()!.name, user: currentUser(), ...(told(t) ? { told: told(t) } : {}), documents: project()!.documents.map((d) => d.name), active: linkOf(editedDoc())?.doc.name ?? null });
}

/** Community projects (Home tab): official ones by default, every public one with all; no account needed to list. */
async function communityTool(a: Args): Promise<AiToolOutcome> {
  const api = projectApi();
  if (!api.url) return fail("offline", "no server configured");
  let list: CommunityProject[];
  try {
    list = await listCommunity(api, { official: a.all !== true, lang: uiLang(), ...(typeof a.query === "string" && a.query.trim() ? { q: a.query.trim() } : {}) });
  } catch {
    return fail("offline", "community projects not reachable");
  }
  const mine = signedIn() ? new Set((await listProjectsOnline("mine").catch(() => [])).map((p) => p.id)) : new Set<string>();
  return text({
    signedIn: signedIn(),
    projects: list.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      official: p.official,
      ...(p.official ? { premiumToolsOffered: true } : {}),
      owner: p.owner,
      members: p.members,
      openRequests: p.openRequests,
      openTasks: p.openTasks,
      progress: p.progress,
      documents: p.documents,
      updatedAt: p.updatedAt,
      member: mine.has(p.id),
    })),
    next: signedIn() ? "project_join with id joins one (opens it and its main document); project_open with id opens one the user is already a member of" : "the user must sign in to join (account menu)",
  });
}

// --- Documents, versions, copies -----------------------------------------------------------------------------------------------------

async function addTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  await reloadIfChanged().catch(() => false);
  // Files of the project folder, by path relative to its root (not opened, not activated).
  const paths = typeof a.path === "string" ? [a.path] : Array.isArray(a.path) ? a.path.map(String) : [];
  if (paths.length) {
    const added: unknown[] = [];
    const refusedPaths: { path: string; error: string; code: string }[] = [];
    for (const rel of paths) {
      const t = await withMessages(() => addDocumentAt(rel));
      if (t.value) added.push({ name: t.value.name, id: t.value.id, kind: t.value.kind, path: t.value.path });
      else refusedPaths.push({ path: rel, error: told(t) ?? "not added", code: t.errors.at(-1) ?? "refused" });
    }
    const out = { added, ...(refusedPaths.length ? { refused: refusedPaths } : {}), documents: project()!.documents.length };
    return text(out, !added.length);
  }
  if (a.all === true) {
    const t = await withMessages(() => addOpenDocuments());
    return text({ added: t.value, documents: project()!.documents.map((d) => d.name), ...(told(t) ? { told: told(t) } : {}) });
  }
  const s = String(a.document ?? "").trim();
  const appId = s ? openTab(s) : editedDoc();
  if (!appId) return fail("not-open", `no open document "${s}"`, { open: ws.entries.map((e) => nameOf(e.id)) });
  if (!kindOf(appId)) return fail("bad-format", `"${nameOf(appId)}" cannot be added (part, assembly or drawing only)`);
  const t = await withMessages(() => addDocument(appId, { noPicker: true }));
  return t.value ? text({ added: status(t.value) }) : refused(t, "refused", "document not added");
}

async function publishTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  let appId = editedDoc();
  if (a.document) {
    const d = docArg(a.document);
    if (isOutcome(d)) return d;
    if (!d.appId) return fail("not-open", `"${d.doc.name}" is not open`);
    appId = d.appId;
  }
  const l = linkOf(appId);
  if (l?.snapshot) return fail("read-only", `this tab is version ${shortId(l.snapshot)} of "${l.doc.name}" (read only)`);
  const onStale = a.on_stale === "propose" || a.on_stale === "reload" ? a.on_stale : "cancel";
  const t = await withMessages(() => publishVersion(appId, String(a.message ?? ""), { onStale, noPicker: true }));
  if (t.value) return text({ published: brief(t.value), document: linkOf(appId)?.doc.name });
  if (t.errors.includes("stale")) {
    const doc = linkOf(appId)?.doc;
    if (onStale === "propose" || onStale === "reload")
      return text({ published: null, stale: true, handled: onStale, ...(told(t) ? { told: told(t) } : {}), ...(doc ? { head: brief(headVersion(doc.id)) } : {}) });
    return fail("stale", told(t) ?? "a newer version exists", doc ? { head: brief(headVersion(doc.id)) } : {});
  }
  if (!t.errors.length && t.messages.some((m) => m)) return fail("nothing-new", told(t) ?? "nothing new since the last version");
  return refused(t, "refused", "not published");
}

async function historyTool(a: Args): Promise<AiToolOutcome> {
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const branch = typeof a.branch === "string" && a.branch ? a.branch : null;
  const list = historyOf(d.doc.id).filter((v) => !branch || v.branch === branch);
  return text({ document: d.doc.name, versions: list.slice(0, Number(a.limit) || 50).map(brief) });
}

async function reserveTool(a: Args): Promise<AiToolOutcome> {
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const t = await withMessages(() => (a.release === true ? releaseDoc(d.doc.id) : reserveDoc(d.doc.id, String(a.message ?? ""), Number(a.dueDays) || undefined)));
  if (t.value) return text(status(d.doc));
  const st = status(d.doc);
  return refused(t, st.state === "reserved" ? "reserved" : "refused", st.state === "reserved" ? `${st.reservedBy} takes care of it` : "refused");
}

async function branchTool(a: Args): Promise<AiToolOutcome> {
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const name = String(a.name ?? "").trim();
  if (a.switch === true) {
    const branch = name || MAIN;
    // An unknown branch is not created by opening it.
    if (branch !== MAIN && !refsOf(d.doc.id)?.branches[branch]) return fail("unknown-branch", `branch "${branch}" not found`, { branches: branchesOf(d.doc.id).map((b) => b.name) });
    const t = await withMessages(() => openBranch(d.doc.id, branch));
    return t.value ? text({ document: d.doc.name, branch, opened: true }) : refused(t, "not-open", "branch not opened");
  }
  if (!d.appId) return fail("not-open", `"${d.doc.name}" is not open`);
  const t = await withMessages(() => createBranch(d.appId!, name, a.fork === true));
  const l = t.value ? linkOf(t.value) : null;
  return l ? text({ document: d.doc.name, branch: l.branch, from: brief(headVersion(d.doc.id, l.branch ?? MAIN)), opened: true }) : refused(t, "refused", "branch not created");
}

async function forkTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  if (a.whole_project === true) {
    if (!isOnline()) return fail("not-online", "only an online project can be forked as a whole");
    const t = await withMessages(() => forkCurrent());
    return t.value ? text({ forkedProject: project()!.name, id: project()!.id, ...(told(t) ? { told: told(t) } : {}) }) : refused(t, "refused", "project not forked");
  }
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const t = await withMessages(() => forkDocument(d.doc.id, String(a.message ?? "")));
  const l = t.value ? linkOf(t.value) : null;
  return l
    ? text({ document: d.doc.name, copy: l.branch, from: brief(headVersion(d.doc.id)), opened: true, next: "change the copy (it is the active document), then project_propose with a message" })
    : refused(t, "refused", "copy not made");
}

async function shareTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  if (!signedIn()) return fail("sign-in", "not signed in");
  const visibility = a.visibility === "public" ? "public" : "private";
  if (!isOnline()) {
    const t = await withMessages(() => shareOnline(visibility));
    if (!t.value) return refused(t, "refused", "not shared");
  }
  const emails = (Array.isArray(a.invite) ? a.invite : a.invite ? [a.invite] : []).map((e) => String(e).trim()).filter(Boolean);
  const invited: string[] = [];
  for (const e of emails) {
    const t = await withMessages(() => addMember(e));
    if (!t.value) return refused(t, "refused", `${e} not invited`);
    invited.push(e);
  }
  return text({ online: true, project: project()!.name, id: project()!.id, ...where(), invited });
}

async function syncTool(): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  if (!isOnline()) {
    await refresh();
    return text({ storage: "local", synced: true, note: "local project: read again from its folder" });
  }
  const t = await withMessages(() => pull({ manual: true }));
  if (!t.value) return refused(t, "offline", syncState().error ?? "synchronisation failed");
  return text({ synced: true, ...(told(t) ? { told: told(t) } : {}), pendingRequests: requests().filter((r) => r.state === "pending").length, documents: project()!.documents.map((d) => ({ name: d.name, state: docStatus(d.id).state, last: brief(headVersion(d.id)) })) });
}

// --- Change requests ------------------------------------------------------------------------------------------------------------------

/**
 * Votes on change requests: the polls of the discussion attached to a request (`proposal: <docId>/<branch>`), and an
 * extension point for a vote of the request itself (another lot may register it).
 */
/** Votes of the request itself (👍 / 👎 of the members) against the rule of the project. */
const builtinVotes = (r: ChangeRequest): unknown => {
  const t = tallyOfRequest(r);
  const votes = r.votes ?? {};
  return {
    rule: t?.rule ?? "owner",
    up: t?.up ?? [],
    down: t?.down ?? [],
    needed: t?.needed ?? 0,
    ready: t?.ready ?? false,
    ...(votes[currentUser()] ? { mine: votes[currentUser()]!.vote } : {}),
    comments: Object.entries(votes)
      .filter(([, v]) => v.comment)
      .map(([who, v]) => ({ by: who, vote: v.vote, comment: v.comment })),
  };
};
let requestVotes: ((r: ChangeRequest) => unknown) | null = builtinVotes;
export function setRequestVotes(fn: ((r: ChangeRequest) => unknown) | null): void {
  requestVotes = fn;
}

function pollsOfRequest(r: ChangeRequest) {
  const key = `${r.docId}/${r.branch}`;
  const out: unknown[] = [];
  for (const pg of pages())
    for (const p of pollsOf(pg.text))
      if (p.proposal === key) out.push({ page: pg.id, poll: p.id, question: p.question, closed: pollClosed(team(), p, nowIso()), result: pollResult(team(), p).counts });
  return out;
}

const requestView = (r: ChangeRequest) => {
  const polls = pollsOfRequest(r);
  const votes = requestVotes?.(r);
  return {
    document: r.docName,
    docId: r.docId,
    branch: r.branch,
    state: r.state,
    author: r.author,
    message: r.message,
    at: r.at,
    head: r.head ? shortId(r.head) : null,
    mainMoved: r.mainMoved,
    ...(r.proposal?.decidedBy ? { decidedBy: r.proposal.decidedBy } : {}),
    ...(r.proposal?.reason ? { reason: r.proposal.reason } : {}),
    ...(polls.length ? { polls } : {}),
    ...(votes !== undefined ? { votes } : {}),
  };
};

async function proposeTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const active = linkOf(editedDoc());
  let branch = String(a.branch ?? "").trim();
  if (!branch && active?.doc.id === d.doc.id && active.branch && active.branch !== MAIN) branch = active.branch;
  // Otherwise: the newest copy of the user still open.
  if (!branch) {
    const mine = branchesOf(d.doc.id).filter((b) => b.fork && b.name !== MAIN && b.status === "active" && b.createdBy === currentUser());
    branch = mine.at(-1)?.name ?? "";
  }
  if (!branch || branch === MAIN) return fail("no-copy", `no personal copy of "${d.doc.name}" to propose`);
  if (!refsOf(d.doc.id)?.branches[branch]) return fail("unknown-branch", `branch "${branch}" not found`, { branches: branchesOf(d.doc.id).map((b) => b.name) });
  const message = String(a.message ?? "").trim();
  if (!message) return fail("bad-format", "message is required: what changed and why");
  const t = await withMessages(() => proposeBranch(d.doc.id, branch, message));
  if (!t.value) return refused(t, t.messages.length ? "nothing-to-propose" : "refused", "not proposed");
  const r = requests().find((x) => x.docId === d.doc.id && x.branch === branch);
  return text({ proposed: r ? requestView(r) : { document: d.doc.name, branch }, next: "a manager reviews it (project_requests, project_review)" });
}

async function voteTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const v = String(a.vote ?? "");
  if (v !== "up" && v !== "down" && v !== "none") return fail("bad-format", "vote must be up, down or none (withdraw)");
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const pending = requests().filter((r) => r.docId === d.doc.id && r.state === "pending");
  const branch = String(a.branch ?? "").trim() || (pending.length === 1 ? pending[0]!.branch : "");
  const r = pending.find((x) => x.branch === branch);
  if (!r) return fail("not-proposed", branch ? `no pending request for branch "${branch}" of "${d.doc.name}"` : `give branch: ${pending.length} pending requests for "${d.doc.name}"`, { pending: pending.map((x) => x.branch) });
  if (r.author === currentUser()) return fail("not-allowed", "the author does not vote on their own change");
  const t = await withMessages(() => voteRequest(r, v === "none" ? null : v, String(a.comment ?? "")));
  if (!t.value) return refused(t, "refused", "vote not recorded");
  const now = requests().find((x) => x.docId === r.docId && x.branch === r.branch) ?? r;
  return text({ voted: v, request: requestView(now), ...(told(t) ? { told: told(t) } : {}) });
}

async function requestsTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const which = a.state === "all" ? null : String(a.state ?? "pending");
  const list = requests().filter((r) => !which || r.state === which);
  return text({ canDecide: canDecide(), user: currentUser(), requests: list.map(requestView) });
}

async function reviewTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const decision = String(a.decision ?? "");
  if (decision !== "accept" && decision !== "reject") return fail("bad-format", "decision must be accept or reject");
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const pending = requests().filter((r) => r.docId === d.doc.id && r.state === "pending");
  const branch = String(a.branch ?? "").trim() || (pending.length === 1 ? pending[0]!.branch : "");
  const r = pending.find((x) => x.branch === branch);
  if (!r) return fail("not-proposed", branch ? `no pending request for branch "${branch}" of "${d.doc.name}"` : `give branch: ${pending.length} pending requests for "${d.doc.name}"`, { pending: pending.map((x) => x.branch) });
  if (!canDecide()) return fail("not-allowed", `${currentUser()} is not the owner or a maintainer of "${project()!.name}"`, { managers: project()!.members.filter((m) => m.role !== "contributor").map((m) => m.name) });
  if (decision === "reject") {
    const reason = String(a.reason ?? "").trim();
    if (!reason) return fail("bad-format", "reason is required to reject (the author reads it)");
    const t = await withMessages(() => rejectRequest(d.doc.id, branch, reason));
    return t.value ? text({ rejected: requestView(requests().find((x) => x.docId === d.doc.id && x.branch === branch) ?? r) }) : refused(t, "refused", "not rejected");
  }
  if (r.mainMoved && a.force !== true) return fail("main-moved", `main of "${d.doc.name}" changed since this copy was made`);
  const t = await withMessages(() => acceptRequest(d.doc.id, branch, a.force === true));
  return t.value ? text({ accepted: { document: d.doc.name, branch, main: brief(headVersion(d.doc.id)) }, ...(told(t) ? { told: told(t) } : {}) }) : refused(t, "refused", "not accepted");
}

// --- Tasks -------------------------------------------------------------------------------------------------------------------------

const taskView = (t: Task) => ({
  id: t.id,
  title: t.title,
  document: project()?.documents.find((d) => d.id === t.node.split(":")[0])?.name ?? t.node,
  node: t.node,
  status: t.status,
  progress: t.progress,
  ...(t.assignee ? { assignee: t.assignee } : {}),
  ...(t.due ? { due: t.due } : {}),
  ...(t.dependsOn.length ? { dependsOn: t.dependsOn } : {}),
});

/** Node of a task: a document (name, path or id), default the active document. */
function nodeArg(v: unknown): string | AiToolOutcome {
  const d = docArg(v);
  return isOutcome(d) ? d : d.doc.id;
}

async function tasksTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const action = String(a.action ?? "list");
  if (action === "list") {
    let list = tasks();
    if (a.document) {
      const n = nodeArg(a.document);
      if (isOutcome(n)) return n;
      list = list.filter((t) => t.node.split(":")[0] === n);
    }
    if (a.mine === true) list = list.filter((t) => t.assignee === currentUser());
    return text({ user: currentUser(), tasks: list.map(taskView) });
  }
  const status = a.status === undefined ? undefined : String(a.status);
  if (status !== undefined && !TASK_STATUSES.includes(status as TaskStatus)) return fail("bad-format", `status must be one of ${TASK_STATUSES.join(", ")}`);
  if (action === "create") {
    const title = String(a.title ?? "").trim();
    if (!title) return fail("bad-format", "title is required");
    const node = nodeArg(a.document);
    if (isOutcome(node)) return node;
    const t = await withMessages(() =>
      createTask({ title, node, ...(a.assignee ? { assignee: String(a.assignee) } : {}), ...(status ? { status: status as TaskStatus } : {}), ...(a.progress !== undefined ? { progress: Number(a.progress) } : {}), ...(a.due ? { due: String(a.due) } : {}) }),
    );
    const created = t.value ? tasks().find((x) => x.id === t.value) : undefined;
    return created ? text({ created: taskView(created) }) : refused(t, "refused", "task not created");
  }
  const id = String(a.task ?? "").trim();
  const cur = tasks().find((x) => x.id === id);
  if (!cur) return fail("unknown-task", `task "${id}" not found`);
  if (action === "update") {
    const patch: TaskPatch = {
      ...(a.title !== undefined ? { title: String(a.title) } : {}),
      ...(status ? { status: status as TaskStatus } : {}),
      ...(a.progress !== undefined ? { progress: Number(a.progress) } : {}),
      ...(a.assignee !== undefined ? { assignee: a.assignee === null || a.assignee === "" ? null : String(a.assignee) } : {}),
      ...(a.due !== undefined ? { due: a.due === null || a.due === "" ? null : String(a.due) } : {}),
    };
    if (!Object.keys(patch).length) return fail("bad-format", "nothing to change: give title, status, progress, assignee or due");
    const t = await withMessages(() => updateTask(id, patch));
    return t.value ? text({ updated: taskView(tasks().find((x) => x.id === id) ?? cur) }) : refused(t, "refused", "task not updated");
  }
  if (action === "comment") {
    const body = String(a.text ?? "").trim();
    if (!body) return fail("bad-format", "text is required");
    const t = await withMessages(() => addComment(cur.node, body, id));
    return t.value ? text({ commented: id, comments: commentsOf(team(), cur.node, id).map((c) => ({ author: c.author, at: c.created, text: c.text })) }) : refused(t, "refused", "comment not added");
  }
  if (action === "comments") return text({ task: id, comments: commentsOf(team(), cur.node, id).map((c) => ({ id: c.id, author: c.author, at: c.created, text: c.text })) });
  return fail("bad-format", "action must be list, create, update, comment or comments");
}

// --- Discussion ----------------------------------------------------------------------------------------------------------------------

function pageArg(v: unknown): Page | AiToolOutcome {
  const s = String(v ?? "").trim();
  const low = s.toLowerCase();
  const pg = pages().find((p) => p.id === s) ?? pages().find((p) => p.title.toLowerCase() === low);
  return pg ?? fail("unknown-page", `page "${s}" not found`, { pages: pages().map((p) => ({ id: p.id, title: p.title })) });
}

const pageView = (pg: Page) => ({
  id: pg.id,
  title: pg.title,
  author: pg.author,
  updated: pg.updated,
  updatedBy: pg.updatedBy,
  text: pg.text,
  polls: pollsOf(pg.text).map((p) => {
    const r = pollResult(team(), p);
    return {
      id: p.id,
      question: p.question,
      options: p.options,
      multiple: p.multiple,
      ...(closesAt(p) ? { closes: closesAt(p) } : {}),
      closed: pollClosed(team(), p, nowIso()),
      ...(p.anonymous ? { anonymous: true } : {}),
      ...(p.voters === "managers" ? { whoVotes: "managers" } : {}),
      ...(p.by ? { by: p.by } : {}),
      ...(p.proposal ? { proposal: p.proposal } : {}),
      counts: r.counts,
      voters: r.voters,
      mine: r.votes[currentUser()] ?? [],
      // Names of the voters, unless the poll is anonymous.
      ...(p.anonymous ? {} : { votes: r.votes }),
    };
  }),
});

async function discussionTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const action = String(a.action ?? "list");
  if (action === "list") return text({ pages: pages().map((p) => ({ id: p.id, title: p.title, updated: p.updated, updatedBy: p.updatedBy, polls: pollsOf(p.text).length })) });
  if (action === "create") {
    const title = String(a.title ?? "").trim();
    if (!title) return fail("bad-format", "title is required");
    const t = await withMessages(() => createPage(title, a.text === undefined ? undefined : String(a.text)));
    const pg = t.value ? pages().find((p) => p.id === t.value) : undefined;
    return pg ? text({ created: pageView(pg) }) : refused(t, "refused", "page not created");
  }
  if (action === "poll") {
    const question = String(a.question ?? "").trim();
    const options = [...new Set((Array.isArray(a.options) ? a.options : []).map((o) => String(o).trim()).filter(Boolean))];
    if (!question || options.length < 2) return fail("bad-format", "give question and at least two different options");
    if (options.length > 30 || options.some((o) => o.length > 200) || question.length > 500) return fail("bad-format", "30 options of 200 characters at most, a question of 500");
    const closes = a.closes === undefined || a.closes === null || a.closes === "" ? undefined : String(a.closes);
    if (closes !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(closes)) return fail("bad-format", "closes is a day, YYYY-MM-DD");
    let proposal: string | undefined;
    if (a.request !== undefined && a.request !== null && a.request !== "") {
      const key = String(a.request);
      const r = requests().find((x) => `${x.docId}/${x.branch}` === key || x.branch === key);
      if (!r) return fail("bad-format", `change request "${key}" not found`, { requests: requests().filter((x) => x.state === "pending").map((x) => ({ request: `${x.docId}/${x.branch}`, document: x.docName, message: x.message })) });
      proposal = `${r.docId}/${r.branch}`;
    }
    let target: Page | null = null;
    if (a.page !== undefined && a.page !== null && a.page !== "") {
      const pg = pageArg(a.page);
      if (isOutcome(pg)) return pg;
      target = pg;
    }
    const def: PollDef = {
      id: newTeamId("v"),
      question,
      options,
      multiple: a.multiple === true,
      ...(closes ? { closes } : {}),
      ...(a.anonymous === true ? { anonymous: true } : {}),
      ...(a.whoVotes === "managers" ? { voters: "managers" as const } : {}),
      by: currentUser(),
      ...(proposal ? { proposal } : {}),
    };
    const t = await withMessages(() => savePoll(def, target?.id ?? null));
    const now = t.value ? pages().find((p) => p.id === t.value) : undefined;
    return now ? text({ created: pageView(now).polls.find((p) => p.id === def.id), page: { id: now.id, title: now.title } }) : refused(t, "refused", "poll not created");
  }
  const pg = pageArg(a.page);
  if (isOutcome(pg)) return pg;
  if (action === "read") return text(pageView(pg));
  if (action === "write") {
    if (a.text === undefined && a.title === undefined) return fail("bad-format", "give text (whole Markdown of the page) or title");
    const t = await withMessages(() => savePage(pg.id, { ...(a.title !== undefined ? { title: String(a.title) } : {}), ...(a.text !== undefined ? { text: String(a.text) } : {}) }));
    const now = pages().find((p) => p.id === pg.id);
    return t.value && now ? text({ saved: pageView(now) }) : refused(t, "refused", "page not saved");
  }
  if (action === "vote") {
    const polls = pollsOf(pg.text);
    const poll = polls.find((p) => p.id === String(a.poll ?? "")) ?? (polls.length === 1 && !a.poll ? polls[0] : undefined);
    if (!poll) return fail("unknown-poll", `poll "${String(a.poll ?? "")}" not found on "${pg.title}"`, { polls: polls.map((p) => ({ id: p.id, question: p.question, options: p.options })) });
    const choices = (Array.isArray(a.choices) ? a.choices : a.choices === undefined ? [] : [a.choices]).map(String);
    const bad = choices.filter((c) => !poll.options.includes(c));
    if (bad.length) return fail("bad-format", `unknown option ${bad.map((c) => `"${c}"`).join(", ")}`, { options: poll.options });
    if (!poll.multiple && choices.length > 1) return fail("bad-format", "one choice only for this poll");
    const t = await withMessages(() => vote(poll.id, pg.id, choices));
    const now = pages().find((p) => p.id === pg.id) ?? pg;
    return t.value ? text({ voted: choices, poll: pageView(now).polls.find((p) => p.id === poll.id) }) : refused(t, "refused", "vote not recorded");
  }
  if (action === "close") {
    const polls = pollsOf(pg.text);
    const poll = polls.find((p) => p.id === String(a.poll ?? "")) ?? (polls.length === 1 && !a.poll ? polls[0] : undefined);
    if (!poll) return fail("unknown-poll", `poll "${String(a.poll ?? "")}" not found on "${pg.title}"`, { polls: polls.map((p) => ({ id: p.id, question: p.question })) });
    if (!mayClosePoll(project() ?? undefined, pg, poll, currentUser())) return fail("forbidden", "only the author of the poll or of its page, the owner or an admin closes it");
    const t = await withMessages(() => closePoll(poll.id, pg.id));
    const now = pages().find((p) => p.id === pg.id) ?? pg;
    return t.value ? text({ closed: pageView(now).polls.find((p) => p.id === poll.id) }) : refused(t, "refused", "poll not closed");
  }
  return fail("bad-format", "action must be list, read, create, write, poll, vote or close");
}

// --- Wiki of the documents --------------------------------------------------------------------------------------------------------

async function wikiTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  const d = docArg(a.document);
  if (isOutcome(d)) return d;
  const action = String(a.action ?? "read");
  const page = () => wikiPage(d.doc.id);
  const history = () => (page()?.history ?? []).map((r, i) => ({ index: i, by: r.by, at: r.at, size: r.size, ...(r.restored ? { restored: r.restored } : {}), kept: !!r.rev }));
  if (action === "read") {
    const pg = page();
    const props = await docProps(d.doc);
    return text({
      document: { id: d.doc.id, name: d.doc.name, kind: d.doc.kind },
      properties: { number: props.number || null, material: props.material || null, massKg: props.mass, addedBy: props.author, lastVersion: props.version || null },
      text: pg?.text ?? "",
      ...(pg ? { updated: pg.updated, updatedBy: pg.updatedBy, revisions: pg.history?.length ?? 0 } : { empty: true }),
    });
  }
  if (action === "history") return text({ document: d.doc.name, revisions: history() });
  if (action === "write") {
    if (typeof a.text !== "string") return fail("bad-format", "text is required (whole Markdown of the page)");
    const t = await withMessages(() => saveWiki(d.doc.id, a.text as string));
    return t.value ? text({ saved: d.doc.name, revisions: history().length, updated: page()?.updated }) : refused(t, "refused", "wiki not saved");
  }
  if (action === "restore") {
    const list = page()?.history ?? [];
    const i = typeof a.revision === "number" ? a.revision : list.findIndex((r) => r.at === String(a.revision ?? ""));
    const r = list[i];
    if (!r) return fail("unknown-revision", `revision "${String(a.revision ?? "")}" not found`, { revisions: history() });
    const old = r.rev ? await textOfRevision(r.rev) : null;
    if (old === null) return fail("unknown-revision", "the text of this revision was not kept", { revisions: history() });
    const t = await withMessages(() => saveWiki(d.doc.id, old, r.at));
    return t.value ? text({ restored: { index: i, by: r.by, at: r.at }, revisions: history().length }) : refused(t, "refused", "revision not restored");
  }
  return fail("bad-format", "action must be read, write, history or restore");
}

// --- Badges of the documents (lot 12) -------------------------------------------------------------------------------------------

/** Badge from its id, its English name or its name in the interface language, or the name of a project badge. */
function badgeArg(v: unknown): string | null {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return null;
  const all = [...BADGE_STATES, ...BADGE_MARKS, ...badgeDefs().map((d) => d.id)];
  return all.find((id) => id === s) ?? all.find((id) => badgeLabel(id).toLowerCase() === s || (BADGE_EN[id] ?? "").toLowerCase() === s) ?? null;
}

/** English names of the predefined badges (the assistant may use them whatever the interface language). */
const BADGE_EN: Record<string, string> = {
  todo: "To start",
  draft: "Draft",
  doing: "In progress",
  review: "To review",
  done: "Done",
  simplified: "Simplified representation",
  "check-dims": "Dimension to check",
  "missing-source": "Missing source",
  purchased: "Purchased part",
  blocked: "Blocked",
  help: "Help wanted",
};

const badgeList = (v: unknown): string[] | null => {
  const raw = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
  const out: string[] = [];
  for (const x of raw) {
    const id = badgeArg(x);
    if (!id) return null;
    out.push(id);
  }
  return out;
};

const allBadgeChoices = () => [...BADGE_STATES, ...BADGE_MARKS, ...badgeDefs().map((d) => d.id)].map((id) => ({ id, name: badgeLabel(id), ...(isBadgeState(id) ? { state: true } : {}) }));

async function badgesTool(a: Args): Promise<AiToolOutcome> {
  const p = project();
  if (!p) return noProject();
  const action = String(a.action ?? "list");
  if (action === "list") {
    if (a.document) {
      const d = docArg(a.document);
      if (isOutcome(d)) return d;
      return text({ document: d.doc.name, ...badgesBrief(d.doc.id), log: badgeLog(d.doc.id).slice(0, 20) });
    }
    const counts = countsByBadge();
    return text({
      badges: allBadgeChoices().map((b) => ({ ...b, documents: counts[b.id] ?? 0 })),
      withoutState: counts.none ?? 0,
      documents: p.documents.map((d) => ({ name: d.name, id: d.id, ...badgesBrief(d.id) })).filter((x) => x.state || x.marks.length),
      canEdit: canSetBadges(),
      canDefine: canDefineBadges(),
    });
  }
  if (action === "filter") {
    const id = a.badge === "none" ? "none" : badgeArg(a.badge);
    if (!id) return fail("unknown-badge", `badge "${String(a.badge ?? "")}" not found`, { badges: allBadgeChoices() });
    const docs = p.documents.filter((d) => {
      const v = badgesOf(d.id);
      return id === "none" ? !v.state : v.state?.id === id || v.marks.some((m) => m.id === id);
    });
    return text({ badge: id === "none" ? "none" : badgeLabel(id), documents: docs.map((d) => ({ name: d.name, id: d.id, ...badgesBrief(d.id) })) });
  }
  if (action === "set" || action === "remove") {
    if (!canSetBadges()) return fail(isOnline() ? "not-member" : "forbidden", "only the members of the project set badges");
    const d = docArg(a.document);
    if (isOutcome(d)) return d;
    const list = badgeList(a.badges ?? a.badge);
    if (!list) return fail("unknown-badge", "a badge was not found", { badges: allBadgeChoices() });
    if (!list.length) return fail("bad-format", "badges is required (ids or names)");
    let change: { state?: null; add?: string[]; remove?: string[] };
    if (action === "set") {
      if (list.filter(isBadgeState).length > 1) return fail("bad-format", "one state at most (to start, draft, in progress, to review, done: they exclude each other)");
      change = { add: list };
    } else change = { remove: list };
    const t = await withMessages(() => applyBadges(d.doc.id, change));
    return t.value ? text({ document: d.doc.name, ...badgesBrief(d.doc.id) }) : refused(t, "refused", "badges not changed");
  }
  if (action === "define" || action === "undefine") {
    if (!canDefineBadges()) return fail("forbidden", "only the owner or an admin of the project creates or deletes project badges");
    if (action === "define") {
      const name = String(a.name ?? "").trim();
      if (!name) return fail("bad-format", "name is required");
      const color = typeof a.color === "string" && /^#[0-9a-fA-F]{6}$/.test(a.color) ? a.color : "#8a94a6";
      const t = await withMessages(() => createBadgeDef(name, color));
      return t.value ? text({ defined: badgeDefs().at(-1) ?? { name, color } }) : refused(t, "refused", "badge not created");
    }
    const id = badgeArg(a.badge ?? a.name);
    if (!id || !badgeDefs().some((x) => x.id === id)) return fail("unknown-badge", "not a project badge", { projectBadges: badgeDefs() });
    const t = await withMessages(() => deleteBadgeDef(id));
    return t.value ? text({ deleted: id }) : refused(t, "refused", "badge not deleted");
  }
  return fail("bad-format", "action must be list, filter, set, remove, define or undefine");
}

// --- Reports and bans (lot 11) ----------------------------------------------------------------------------------------------------

const REASONS = ["spam", "abuse", "illegal", "off_topic", "other"] as const;
const KINDS = ["member", "comment", "page", "request", "project"] as const;
const modFail = (r: { code: string; message: string }) => fail(r.code, r.message);

async function moderationTool(a: Args): Promise<AiToolOutcome> {
  if (!project()) return noProject();
  if (!isOnline()) return fail("not-online", "reports and bans exist in online projects only");
  const action = String(a.action ?? "status");
  const m = moderation();
  if (action === "status") return text({ canModerate: !!m?.canModerate, banned: m?.banned ?? null, openReports: m?.openReports ?? 0, hidden: m?.hidden ?? { comments: [], pages: [], authors: [] } });
  if (action === "report") {
    const kind = String(a.kind ?? "");
    if (!(KINDS as readonly string[]).includes(kind)) return fail("bad-format", `kind is one of ${KINDS.join(", ")}`);
    const reason = String(a.reason ?? "");
    if (!(REASONS as readonly string[]).includes(reason)) return fail("bad-format", `reason is one of ${REASONS.join(", ")}`);
    const details = a.details === undefined ? "" : String(a.details);
    if (reason === "other" && details.trim().length < 5) return fail("bad-format", "reason other: say why in details (5 characters at least)");
    let key: string | undefined = a.target === undefined || a.target === null ? undefined : String(a.target);
    if (kind !== "project" && !key) return fail("bad-format", "target is required: member name, comment id, page id or title, change request <docId>/<branch>");
    if (kind === "page" && key) key = pages().find((p) => p.id === key || p.title === key)?.id ?? key;
    // Change requests are named <docId>/<branch> by the other tools; the server reads <docId>:<branch>.
    if (kind === "request" && key && !key.includes(":")) {
      const r = requests().find((x) => `${x.docId}/${x.branch}` === key || x.branch === key);
      if (!r) return fail("not_found", `change request "${key}" not found`, { requests: requests().map((x) => `${x.docId}/${x.branch}`) });
      key = `${r.docId}:${r.branch}`;
    }
    const r = await sendReport({ kind: kind as (typeof KINDS)[number], ...(key !== undefined && kind !== "project" ? { key } : {}), label: key ?? project()!.name }, reason as (typeof REASONS)[number], details);
    return r.ok ? text({ reported: { kind, target: key ?? null, reason }, ...r.value }) : modFail(r);
  }
  if (!m?.canModerate) return fail("forbidden", "only the managers of the project (owner and maintainers; official project: its owner and designated moderators) and the cadycam moderators handle reports and bans");
  if (action === "list") {
    const r = await loadModeration();
    if (!r.ok) return modFail(r);
    const v = r.value;
    return text({
      reports: v.reports.map((x) => ({ id: x.id, kind: x.kind, target: x.target, author: x.targetName, reason: x.reason, details: x.details, excerpt: x.excerpt, reports: x.openReportsOnTarget, at: x.createdAt, ...(x.reporter ? { reporter: x.reporter } : {}) })),
      banned: v.bans.filter((b) => b.active).map((b) => ({ name: b.name, userId: b.userId, reason: b.reason, until: b.until, hideContent: b.hideContent, canLift: b.canLift })),
      hidden: v.hidden,
      log: v.log.slice(0, 30),
    });
  }
  if (action === "ban" || action === "unban") {
    const name = String(a.member ?? "").trim();
    if (!name) return fail("bad-format", "member (name in the project) is required");
    if (action === "unban") {
      const ban = panel()?.bans.find((b) => b.name === name) ?? (await loadModeration().then((r) => (r.ok ? r.value.bans.find((b) => b.name === name) : undefined)));
      if (!ban) return fail("not_found", `no ban of "${name}"`);
      const r = await unbanMember(ban.userId, ban.name);
      return r.ok ? text({ unbanned: name }) : modFail(r);
    }
    const reason = String(a.reason ?? "").trim();
    if (!reason) return fail("bad-format", "reason is required (shown to the member)");
    const days = a.days === undefined || a.days === null ? null : Number(a.days);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) return fail("bad-format", "days: an integer from 1 to 3650, or omitted for good");
    const r = await banMember({ name, userId: userIdOf(name), ...(a.report ? { report: String(a.report) } : {}) }, reason, days, a.hideContent === true);
    return r.ok ? text({ banned: name, until: days ? `${days} days` : "for good", hideContent: a.hideContent === true }) : modFail(r);
  }
  if (action === "hide" || action === "show") {
    const kind = String(a.kind ?? "");
    if (kind !== "comment" && kind !== "page") return fail("bad-format", "kind is comment or page");
    let key = String(a.target ?? "");
    if (kind === "page") key = pages().find((p) => p.id === key || p.title === key)?.id ?? key;
    if (!key) return fail("bad-format", "target (comment id, page id or title) is required");
    const r = await setContentHidden(kind, key, action === "hide");
    return r.ok ? text({ [action === "hide" ? "hidden" : "shown"]: { kind, target: key } }) : modFail(r);
  }
  if (action === "dismiss" || action === "resolve") {
    const id = String(a.report ?? "");
    if (!id) return fail("bad-format", "report (id from action list) is required");
    const r = await resolveReport(id, action === "dismiss" ? "dismissed" : "actioned");
    return r.ok ? text({ [action === "dismiss" ? "dismissed" : "resolved"]: id }) : modFail(r);
  }
  return fail("bad-format", "action must be status, report, list, ban, unban, hide, show, dismiss or resolve");
}

// --- Specs ---------------------------------------------------------------------------------------------------------------------------

const documentProp = { type: "string", description: "Project document: name, path or id (default: the active document)" };
const folderProp = {
  type: "string",
  description: "Folder of the project: absolute path on the desktop, a folder name from the choices in a browser's storage, \"\" for the folder already chosen on the web. Omitted: the default projects folder (Documents/cadycam/Projets/<name> on the desktop, the browser's storage or Projets/<name> in the chosen web folder), no picker.",
};

type Tool = { spec: AiToolSpec; run: (a: Args) => Promise<AiToolOutcome> };

export const projectAiTools: Tool[] = [
  {
    spec: {
      name: "project_status",
      description:
        "Versioned project (Project tab): name, current user, where it lives (local folder, browser storage, online with the role of the user and last sync), members and roles, " +
        "whether the user can accept change requests, pending requests, the active document, and per document its state (free, reserved by someone, dormant), " +
        "last published version of main and its branches (personal copies included), its badges (state and markers, who set them: project_badges changes them). official / premiumToolsOffered: in an official project of the cadycam team, every Premium tool " +
        "(and the AI tools of the Premium modules) is offered while the active document is one of the project (not in a copy of the whole project made with project_fork or Make my copy). " +
        "With document: that document only. No project open: error no-project with the invitations. " +
        "Documents are paged: limit (default 100), offset (nextOffset when more remain), query (name or path contains), names true (name, id, kind, path only); documentCount gives the total. " +
        "project.json changed on disk (script, editor, git) is read again first (reloaded).",
      input_schema: {
        type: "object",
        properties: {
          document: documentProp,
          query: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
          names: { type: "boolean", description: "Only name, id, kind and path per document" },
        },
      },
      annotations: { title: "Project status", readOnlyHint: true },
    },
    run: statusTool,
  },
  {
    spec: {
      name: "project_open",
      description:
        "Opens a project: id (online project of the account), folder (local project), or create (new local project with this name, the open documents of its folder added). " +
        "With a project open, document (and branch) opens one of its documents in a tab. Without arguments: the choices (online projects, folders of the browser's storage).",
      input_schema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Online project id" },
          folder: folderProp,
          create: { type: "string", description: "Name of a new project (needs a signed-in account; a git repository is initialised when git is available)" },
          document: { type: "string", description: "Document of the open project to open (name, path or id)" },
          branch: { type: "string", description: "Branch of that document (default main)" },
        },
      },
      annotations: { title: "Open a project or one of its documents" },
    },
    run: openTool,
  },
  {
    spec: {
      name: "project_join",
      description:
        "Joins an online project: invitation (id or project name: accepted) or id (public project: joined as contributor), then opens it and its main document. " +
        "Without arguments: the invitations received and the public projects (query filters them). Needs the user signed in.",
      input_schema: { type: "object", properties: { invitation: { type: "string" }, id: { type: "string", description: "Public project id" }, folder: folderProp, query: { type: "string" } } },
      annotations: { title: "Join a project", openWorldHint: true },
    },
    run: joinTool,
  },
  {
    spec: {
      name: "project_community",
      description:
        "Community projects shown on the Home tab: official projects of the cadycam team by default (all: every public project; query filters by name), with their description, " +
        "members, change requests waiting for a decision, open tasks, progress (mean of the tasks, %) and whether the user is already a member. In an official project every " +
        "Premium tool is offered (premiumToolsOffered) for its documents, without a paid plan. Read only, no account needed; " +
        "project_join with id joins one.",
      input_schema: { type: "object", properties: { all: { type: "boolean", description: "Every public project, not only the official ones" }, query: { type: "string" } } },
      annotations: { title: "Community projects", readOnlyHint: true, openWorldHint: true },
    },
    run: communityTool,
  },
  {
    spec: {
      name: "project_reload",
      description:
        "Reads the project again: .cadycam/project.json and the files next to it for a local project (changed by a script, an editor, git or another user of a shared folder), " +
        "a synchronisation for an online project. Gives the number of documents before and after.",
      input_schema: { type: "object", properties: {} },
      annotations: { title: "Reload the project", idempotentHint: true },
    },
    run: reloadTool,
  },
  {
    spec: {
      name: "project_add_document",
      description:
        "Adds documents to the project. document: an open document (name or id of its tab, default the active one), saved first in the project folder if needed. " +
        "path: a file of the project folder (or a list of them), relative to the project root, e.g. \"P12/Moyeu.vpart\": added without being opened or activated " +
        "(its id and name are read from the file); a path outside the project folder (.., absolute) is refused. all true: every open document saved in the project folder.",
      input_schema: {
        type: "object",
        properties: {
          document: { type: "string", description: "Open document (tab name or id)" },
          path: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "File(s) relative to the project root" },
          all: { type: "boolean" },
        },
      },
      annotations: { title: "Add a document" },
    },
    run: addTool,
  },
  {
    spec: {
      name: "project_publish_version",
      description:
        "Publishes a version of an open project document (default: the active one) on its branch (main, or the branch of the open copy): saved, content stored by hash, recorded with its base version as parent. " +
        "Refused with code stale when someone published meanwhile (nothing is overwritten): on_stale 'propose' keeps this version as a change request (main only), 'reload' takes the latest instead.",
      input_schema: {
        type: "object",
        properties: { document: documentProp, message: { type: "string", description: "What changed (version message)" }, on_stale: { type: "string", enum: ["cancel", "propose", "reload"], description: "When a newer version exists (default cancel)" } },
        required: ["message"],
      },
      annotations: { title: "Publish a version" },
    },
    run: publishTool,
  },
  {
    spec: {
      name: "project_history",
      description: "Published versions of a project document, newest first (all branches, or one): short id, branch, author, date, message, parents.",
      input_schema: { type: "object", properties: { document: documentProp, branch: { type: "string", description: "Only this branch" }, limit: { type: "number", description: "Maximum (default 50)" } } },
      annotations: { title: "Version history", readOnlyHint: true },
    },
    run: historyTool,
  },
  {
    spec: {
      name: "project_reserve",
      description:
        "\"I'm taking care of this document\": reservation with a message and an optional due date, visible to everyone, blocking nothing. Refused (code reserved) while someone else holds an active one: " +
        "project_fork instead. release true: releases it (its author, the owner, or anyone once asleep). A reservation falls asleep after the project's number of days without a version of its author.",
      input_schema: { type: "object", properties: { document: documentProp, message: { type: "string" }, dueDays: { type: "number", description: "Due in N days" }, release: { type: "boolean", description: "Release instead" } } },
      annotations: { title: "Reserve a document" },
    },
    run: reserveTool,
  },
  {
    spec: {
      name: "project_branch",
      description:
        "Creates a branch of an open project document from the head of the branch open (fork true: personal copy fork/<user>/<name>) and opens its working copy; " +
        "switch true: opens an existing branch (name, default main) instead (an unknown name is refused).",
      input_schema: {
        type: "object",
        properties: { document: documentProp, name: { type: "string", description: "Branch name (letters, digits, - _ . /); for a fork, a short name" }, fork: { type: "boolean" }, switch: { type: "boolean" } },
      },
      annotations: { title: "Branch or switch branch" },
    },
    run: branchTool,
  },
  {
    spec: {
      name: "project_fork",
      description:
        "Makes a personal copy of a project document (from the latest version of main, even when someone else reserved it) and opens it: change it, then project_propose. " +
        "whole_project true: forks the whole online project instead (a project of the user's own).",
      input_schema: { type: "object", properties: { document: documentProp, message: { type: "string", description: "Short name of the change (names the copy)" }, whole_project: { type: "boolean" } } },
      annotations: { title: "Personal copy" },
    },
    run: forkTool,
  },
  {
    spec: {
      name: "project_share",
      description:
        "Puts the open local project online (private by default, or public: anyone can join as contributor) and/or invites people by e-mail (the owner only; they accept with project_join). " +
        "Private online projects need a Premium account (5 at most without a subscription): refused with code premium_required or private_limit; never switch to public without asking the user. " +
        "Already online: only the invitations. Needs the user signed in.",
      input_schema: { type: "object", properties: { visibility: { type: "string", enum: ["private", "public"] }, invite: { type: "array", items: { type: "string" }, description: "E-mail addresses" } } },
      annotations: { title: "Share online and invite", openWorldHint: true },
    },
    run: shareTool,
  },
  {
    spec: {
      name: "project_sync",
      description: "Online project: reads what the others changed (versions, copies, reservations, tasks, pages) and brings the working files up to date; tells what was updated. Local project: reads its folder again.",
      input_schema: { type: "object", properties: {} },
      annotations: { title: "Synchronise", openWorldHint: true },
    },
    run: syncTool,
  },
  {
    spec: {
      name: "project_propose",
      description:
        "Sends the changes of a personal copy for review (change request): the copy is saved and published first. document (default: the active one), branch (default: the open copy, " +
        "else the newest copy of the user), message (required: what changed and why). Refused when the copy is identical to main.",
      input_schema: { type: "object", properties: { document: documentProp, branch: { type: "string" }, message: { type: "string" } }, required: ["message"] },
      annotations: { title: "Propose a change" },
    },
    run: proposeTool,
  },
  {
    spec: {
      name: "project_requests",
      description: "Change requests of the project (default pending; state accepted, rejected, or all): document, copy (branch), author, message, whether main moved meanwhile, attached polls, votes (👍 / 👎 with the rule of the project: needed, ready); and whether the user can decide. Vote with project_vote.",
      input_schema: { type: "object", properties: { state: { type: "string", enum: ["pending", "accepted", "rejected", "all"] } } },
      annotations: { title: "Change requests", readOnlyHint: true },
    },
    run: requestsTool,
  },
  {
    spec: {
      name: "project_vote",
      description:
        "Votes on a pending change request of the project: up (for), down (against) or none (withdraw), with an optional comment; one vote per member, changed at will, never by its author. " +
        "Returns the count against the rule of the project (owner / review / vote: needed, ready).",
      input_schema: {
        type: "object",
        properties: { document: documentProp, branch: { type: "string", description: "Copy proposed (default: the only pending one of the document)" }, vote: { type: "string", enum: ["up", "down", "none"] }, comment: { type: "string" } },
        required: ["vote"],
      },
      annotations: { title: "Vote on a change" },
    },
    run: voteTool,
  },
  {
    spec: {
      name: "project_review",
      description:
        "Accepts or rejects a pending change request (owner or maintainer only: others get code not-allowed). accept: the copy becomes the new version of main, the working files follow; " +
        "force true when main moved since the copy was made. reject: reason required.",
      input_schema: {
        type: "object",
        properties: { document: documentProp, branch: { type: "string", description: "Copy proposed (default: the only pending one of the document)" }, decision: { type: "string", enum: ["accept", "reject"] }, reason: { type: "string" }, force: { type: "boolean" } },
        required: ["decision"],
      },
      annotations: { title: "Accept or reject a change" },
    },
    run: reviewTool,
  },
  {
    spec: {
      name: "project_tasks",
      description:
        "Tasks of the project. action list (document, mine filter), create (title, document, assignee, status, progress, due), update (task, then title, status todo/doing/review/done, progress 0-100, assignee, due; null clears), " +
        "comment (task, text), comments (task).",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "update", "comment", "comments"] },
          task: { type: "string", description: "Task id" },
          document: documentProp,
          title: { type: "string" },
          status: { type: "string", enum: [...TASK_STATUSES] },
          progress: { type: "number" },
          assignee: { type: ["string", "null"] },
          due: { type: ["string", "null"], description: "ISO date" },
          text: { type: "string" },
          mine: { type: "boolean" },
        },
        required: ["action"],
      },
      annotations: { title: "Tasks" },
    },
    run: tasksTool,
  },
  {
    spec: {
      name: "project_discussion",
      description:
        "Discussion pages of the project (Markdown) and their polls. action list, read (page: id or title; text and polls with counts, the user's vote, the names unless anonymous), create (title, text), " +
        "write (page, text = whole new Markdown, and/or title; keep the ```poll blocks as they are), " +
        "poll (new poll: question, options, multiple, closes YYYY-MM-DD, anonymous, whoVotes all|managers, request <docId>/<branch> of a change request; page optional, default the page Polls), " +
        "vote (page, poll id, choices: option texts; [] withdraws the vote), close (page, poll: by its author, the author of the page, the owner or an admin). " +
        "Markdown: [[Part name]] links a part of the project, @Name mentions a member.",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "read", "create", "write", "poll", "vote", "close"] },
          page: { type: "string" },
          title: { type: "string" },
          text: { type: "string" },
          poll: { type: "string" },
          choices: { type: "array", items: { type: "string" } },
          question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          multiple: { type: "boolean" },
          closes: { type: "string", description: "Last day of the vote, YYYY-MM-DD (closes at the end of it, UTC)" },
          anonymous: { type: "boolean", description: "Names of the voters not shown" },
          whoVotes: { type: "string", enum: ["all", "managers"] },
          request: { type: "string", description: "Change request the poll is about: <docId>/<branch> (project_requests list)" },
        },
        required: ["action"],
      },
      annotations: { title: "Discussion and polls" },
    },
    run: discussionTool,
  },
  {
    spec: {
      name: "project_wiki",
      description:
        "Wiki page of a part or an assembly of the project (design notes, choices, material, suppliers, links, pictures). action read (document: name, path or id, default the active one; " +
        "properties read-only: number, material, mass, author, last version; the Markdown text), write (text = whole new Markdown; any member writes it, each save is a revision), " +
        "history (revisions: index, who, when, size), restore (revision: index from history or its date; the current text stays in the history). " +
        "Markdown: [[Part name]] links a part, @Name mentions a member.",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["read", "write", "history", "restore"] },
          document: documentProp,
          text: { type: "string" },
          revision: { type: ["integer", "string"], description: "Index from history (0 = oldest) or date of the revision" },
        },
        required: ["action"],
      },
      annotations: { title: "Wiki of a part" },
    },
    run: wikiTool,
  },
  {
    spec: {
      name: "project_moderation",
      description:
        "Reports and bans in an online project. action status (can the user moderate, is the user banned, open reports, hidden contents); " +
        "report (any reader: kind member|comment|page|request|project, target = member name, comment id, page id or title, change request <docId>/<branch>; " +
        "reason spam|abuse|illegal|off_topic|other (other: say why in details); once per target, 20 per hour). " +
        "For the managers (owner and maintainers; in an official project its owner and the designated moderators; the cadycam moderators): list (reports, banned members, hidden contents, log), " +
        "ban (member, reason shown to them, days omitted = for good, hideContent hides their comments and pages, report = id it answers; a maintainer cannot ban the owner or another maintainer), " +
        "unban (member), hide / show (kind comment|page, target), dismiss / resolve (report id). Ask the user before banning someone.",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["status", "report", "list", "ban", "unban", "hide", "show", "dismiss", "resolve"] },
          kind: { type: "string", enum: ["member", "comment", "page", "request", "project"] },
          target: { type: "string" },
          reason: { type: "string", description: "report: spam|abuse|illegal|off_topic|other; ban: free text shown to the member" },
          details: { type: "string" },
          member: { type: "string", description: "Name of the member in the project (ban, unban)" },
          days: { type: "integer", description: "Length of a ban in days (omitted: for good)" },
          hideContent: { type: "boolean" },
          report: { type: "string", description: "Report id (action list)" },
        },
        required: ["action"],
      },
      annotations: { title: "Reports and bans", destructiveHint: true },
    },
    run: moderationTool,
  },
  {
    spec: {
      name: "project_badges",
      description:
        "Badges of the documents of the project: where a part stands and what to look at. A state (exclusive): to start, draft, in progress, to review, done (done counts 100 % in the progress); " +
        "markers that add up: simplified representation, dimension to check, missing source, purchased part, blocked, help wanted; and the project's own badges. Any member sets them directly. " +
        "action list (no document: every badge with its count and the documents carrying badges; with document: its badges, who set them and when, and the log), " +
        "filter (badge, or none for the documents without a state), set / remove (document, badges: ids or names; setting a state replaces the previous one), " +
        "define (owner and admins: name, color #rrggbb) / undefine (badge) for the project badges.",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "filter", "set", "remove", "define", "undefine"] },
          document: documentProp,
          badges: { type: "array", items: { type: "string" }, description: "Ids (todo, draft, doing, review, done, simplified, check-dims, missing-source, purchased, blocked, help, c-…) or names" },
          badge: { type: "string" },
          name: { type: "string" },
          color: { type: "string" },
        },
        required: ["action"],
      },
      annotations: { title: "Badges of the documents" },
    },
    run: badgesTool,
  },
];
