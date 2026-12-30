import { emptyTeam, readClosing, readDocBadges, readPage, readVote, voteKey, ProjectError, readProject, readRefs, readReservations, readTask, readThread, readVersion, type Team, type Actor, type ContentObject, type DocRefs, type Project, type ProjectErrorCode, type ProjectOp, type ProjectState, type Version } from "../engine/index.ts";
import type { ProjectBackend } from "./backend.ts";

/**
 * Project held by the server (`/projects` routes of the library server, free for every account; private ones need
 * Premium, private-allowance.ts): the same operations
 * as a local folder, applied there by the same engine under the identity of the token. The working files stay in a
 * local folder (`root`), whose `.cadycam/remote.json` names the online project.
 *
 * Push: every operation goes to the server at once (a stale branch head is refused there, 409 `project:stale`).
 * Pull: `sync()` reads what changed since the last cursor (other members' versions, reservations, branches).
 */

/** Server and token of the signed-in account (`libraryAccess()` of the application). */
export interface ProjectApi {
  url: string;
  token(): string | null;
  /** Injected by the tests. */
  fetch?: typeof fetch;
}

import type { PrivateAllowance } from "./private-allowance.ts";

export type Visibility = "public" | "private";
export type OnlineRole = "owner" | "maintainer" | "contributor";

export interface OnlineMember {
  /** Absent for a reader of a public project who is not a member (names only). */
  userId?: string;
  name: string;
  role: OnlineRole;
  since: string;
  /** Designated moderator of an official project (lot 11). */
  moderator?: boolean;
}

/** Reports and bans (lot 11): what the account may do in the project, its ban, what is hidden. */
export interface OnlineModeration {
  /** Sees the reports, bans and hides: owner and maintainers (official project: owner, designated moderators), cadycam. */
  canModerate: boolean;
  /** Moderation team of cadycam. */
  platform?: boolean;
  /** Banned from this project, or suspended from every public project (`suspended`); `until` null: for good. */
  banned: { reason: string; until: string | null; suspended?: boolean } | null;
  /** Open reports (managers only). */
  openReports?: number;
  /** Hidden comments and pages; names whose comments and discussion pages are hidden. */
  hidden: { comments: string[]; pages: string[]; authors: string[] };
}

export type ReportKind = "member" | "comment" | "page" | "request" | "project";
export type ReportReason = "spam" | "abuse" | "illegal" | "off_topic" | "other";
export const REPORT_REASONS: readonly ReportReason[] = ["spam", "abuse", "illegal", "off_topic", "other"];

/** A report as the managers see it (GET /projects/:id/moderation). */
export interface ProjectReport {
  id: string;
  kind: ReportKind;
  /** Member name, comment id, page id, `<docId>:<branch>`, or the project id. */
  target: string;
  /** Name of the author of what was reported. */
  targetName: string;
  targetUserId?: string;
  reason: ReportReason;
  details: string;
  /** What was reported, as it was then. */
  excerpt: string;
  status: "open" | "dismissed" | "actioned";
  createdAt: string;
  handledAt: string | null;
  openReportsOnTarget: number;
  /** Who reported: the cadycam moderation only. */
  reporter?: string;
}

export interface ProjectBan {
  userId: string;
  name: string;
  reason: string;
  until: string | null;
  active: boolean;
  hideContent: boolean;
  byRank: number;
  by: string;
  createdAt: string;
  canLift: boolean;
}

/** Moderation of a project for its managers: reports, bans, hidden contents, journal. */
export interface ModerationPanel {
  rank: number;
  platform: boolean;
  reports: ProjectReport[];
  handled: ProjectReport[];
  bans: ProjectBan[];
  hidden: { kind: "comment" | "page"; key: string; cause: "reports" | "manual"; createdAt: string; canShow: boolean }[];
  log: { actor: string; action: string; target: string; reason: string; until: string | null; at: string }[];
}

/** Answer of GET /projects/:id (and of every write). */
export interface OnlineView {
  id: string;
  name: string;
  visibility: Visibility;
  forkedFrom: string | null;
  /**
   * Official project of the team (badge set by the server's administrators only): its documents get every Premium
   * tool (official-grant.ts). Absent from older servers and from partial answers.
   */
  official?: boolean;
  /** Discord channel or invitation of the project (lot C), null: none; absent from older servers. */
  discordUrl?: string | null;
  cursor: number;
  me: { name: string; role: OnlineRole } | null;
  members: OnlineMember[];
  project: Project;
  reservations: unknown;
  refs: Record<string, unknown>;
  versions?: Version[];
  /**
   * Tasks, comment threads and hand-set progress: all of them (GET), those changed since the cursor (/changes), or
   * those the operation changed (/ops). Merged into what the client already holds.
   */
  team?: { tasks?: unknown[]; threads?: unknown[]; progress?: Record<string, number>; pages?: unknown[]; votes?: unknown[]; closings?: unknown[]; badges?: unknown[] };
  unchanged?: boolean;
  more?: boolean;
  /** Pending invitations (owner only: the addresses he typed). */
  invitations?: SentInvitation[];
  /** Reports and bans (lot 11); absent from older servers. */
  moderation?: OnlineModeration;
}

export interface SentInvitation {
  id: string;
  email: string;
  role: OnlineRole;
  createdAt: string;
}

/** Invitation received by the account (GET /projects/invitations). */
export interface ReceivedInvitation {
  id: string;
  projectId: string;
  projectName: string;
  role: OnlineRole;
  invitedBy: string | null;
  createdAt: string;
}

/** Line of GET /projects. */
export interface OnlineProject {
  id: string;
  name: string;
  visibility: Visibility;
  forkedFrom: string | null;
  updatedAt: string;
  owner: string;
  role: OnlineRole | null;
  members: number;
  documents: number;
}

/** `.cadycam/remote.json`: the local folder is the working copy of this online project. */
export interface RemoteLink {
  format: 1;
  project: string;
  name: string;
}
export const REMOTE_FILE = ".cadycam/remote.json";

const ENGINE_CODES = new Set<ProjectErrorCode>([
  "bad-format",
  "duplicate-document",
  "duplicate-path",
  "unknown-document",
  "unknown-branch",
  "duplicate-branch",
  "bad-branch-name",
  "stale",
  "closed-branch",
  "reserved",
  "not-reserved",
  "forbidden",
  "no-version",
  "unknown-task",
  "duplicate-task",
  "unknown-comment",
  "duplicate-comment",
  "unknown-member",
  "cycle",
  "unknown-page",
  "duplicate-page",
  "unknown-poll",
  "poll-closed",
]);

/** Error of the server: a `project:<code>` of the engine becomes the same ProjectError as for a local project. */
export class OnlineError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** `details` of the server's error (end and reason of a ban…). */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "OnlineError";
  }
}

async function request<T>(api: ProjectApi, method: string, path: string, body?: unknown): Promise<T> {
  const base = api.url.replace(/\/$/, "");
  if (!base) throw new OnlineError(0, "offline", "offline");
  const token = api.token();
  if (!token) throw new OnlineError(401, "unauthenticated", "unauthenticated");
  const res = await (api.fetch ?? fetch)(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: { target?: string } & Record<string, unknown> } };
  if (!res.ok) {
    const code = data.error?.code ?? String(res.status);
    const engine = code.startsWith("project:") ? (code.slice(8) as ProjectErrorCode) : null;
    if (engine && ENGINE_CODES.has(engine)) throw new ProjectError(engine, data.error?.details?.target ?? "");
    throw new OnlineError(res.status, code, data.error?.message || code, data.error?.details);
  }
  return data as T;
}

// --- Projects (list, create, join, fork) ------------------------------------------------------------------------------------

export const listOnline = (api: ProjectApi, scope: "mine" | "public", q = ""): Promise<OnlineProject[]> =>
  request<{ projects: OnlineProject[] }>(api, "GET", `/projects?scope=${scope}${q ? `&q=${encodeURIComponent(q)}` : ""}`).then((r) => r.projects);

/** Card of GET /projects/community (public, no account needed). Counters read by the server from the real data. */
export interface CommunityProject {
  id: string;
  name: string;
  description: string;
  official: boolean;
  owner: string;
  members: number;
  openRequests: number;
  tasks: number;
  openTasks: number;
  /** Mean progress of the tasks, 0–100. */
  progress: number;
  documents: number;
  createdAt: string;
  updatedAt: string;
  /** Absolute address of the picture (null: none). */
  thumbnail: string | null;
}

/** Public projects of the community (official ones only with `official`), name and description in `lang`. Anonymous. */
export async function listCommunity(api: ProjectApi, opts: { official?: boolean; lang?: string; q?: string } = {}): Promise<CommunityProject[]> {
  const base = api.url.replace(/\/$/, "");
  if (!base) throw new OnlineError(0, "offline", "offline");
  const qs = new URLSearchParams();
  if (opts.official) qs.set("official", "1");
  if (opts.lang) qs.set("lang", opts.lang);
  if (opts.q) qs.set("q", opts.q);
  const res = await (api.fetch ?? fetch)(`${base}/projects/community?${qs}`);
  if (!res.ok) throw new OnlineError(res.status, String(res.status), "community");
  const data = (await res.json()) as { projects?: CommunityProject[] };
  return (data.projects ?? []).map((p) => ({ ...p, thumbnail: p.thumbnail ? base + p.thumbnail : null }));
}

export const createOnline = (api: ProjectApi, name: string, visibility: Visibility): Promise<OnlineView> => request(api, "POST", "/projects", { name, visibility });
/** Private online projects of the account: used, limit (null: none), allowed now (private-allowance.ts). */
export const getAllowance = (api: ProjectApi): Promise<PrivateAllowance> => request(api, "GET", "/projects/allowance");
/** State of an online project (with the pending invitations for its owner). */
export const getOnline = (api: ProjectApi, id: string): Promise<OnlineView> => request(api, "GET", `/projects/${encodeURIComponent(id)}`);
export const joinOnline = (api: ProjectApi, id: string): Promise<OnlineView> => request(api, "POST", `/projects/${encodeURIComponent(id)}/join`);
/** One-click copy of a project, owned by the account (documents, branches, versions; no reservation). */
export const forkOnline = (api: ProjectApi, id: string, name?: string): Promise<OnlineView> => request(api, "POST", `/projects/${encodeURIComponent(id)}/fork`, name ? { name } : {});
export const deleteOnline = (api: ProjectApi, id: string): Promise<unknown> => request(api, "DELETE", `/projects/${encodeURIComponent(id)}`);
/** Discord link of the project (null: none): owner and maintainers (official project: designated moderators too). */
export const setOnlineDiscord = (api: ProjectApi, id: string, url: string | null): Promise<OnlineView> => request(api, "PUT", `/projects/${encodeURIComponent(id)}/discord`, { url });
export const updateOnline = (api: ProjectApi, id: string, patch: { name?: string; visibility?: Visibility }): Promise<OnlineView> => request(api, "PATCH", `/projects/${encodeURIComponent(id)}`, patch);
/**
 * Invites an address (owner): the same answer whether an account has it or not; the account accepts the invitation
 * from its list (`listInvitations`).
 */
export const addMember = (api: ProjectApi, id: string, email: string, role: "maintainer" | "contributor" = "contributor"): Promise<OnlineView> =>
  request(api, "POST", `/projects/${encodeURIComponent(id)}/members`, { email, role });
export const listInvitations = (api: ProjectApi): Promise<ReceivedInvitation[]> => request<{ invitations: ReceivedInvitation[] }>(api, "GET", "/projects/invitations").then((r) => r.invitations);
export const acceptInvitation = (api: ProjectApi, invitationId: string): Promise<OnlineView> => request(api, "POST", `/projects/invitations/${encodeURIComponent(invitationId)}/accept`);
/** Declined by the invited account, or withdrawn by the owner. */
export const deleteInvitation = (api: ProjectApi, invitationId: string): Promise<unknown> => request(api, "DELETE", `/projects/invitations/${encodeURIComponent(invitationId)}`);
export const updateMember = (api: ProjectApi, id: string, userId: string, role: "maintainer" | "contributor"): Promise<OnlineView> =>
  request(api, "PATCH", `/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { role });
export const removeMember = (api: ProjectApi, id: string, userId: string): Promise<unknown> => request(api, "DELETE", `/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);

// --- Reports and bans (lot 11) --------------------------------------------------------------------------------------------------

const P = (id: string, rest: string) => `/projects/${encodeURIComponent(id)}${rest}`;
/** Reports a member (target: name), a comment or a page (id), a change request (`<docId>:<branch>`) or the project. */
export const reportOnline = (api: ProjectApi, id: string, r: { kind: ReportKind; target?: string; reason: ReportReason; details?: string }): Promise<{ id: string | null; alreadyReported: boolean; hidden: boolean }> =>
  request(api, "POST", P(id, "/reports"), { kind: r.kind, ...(r.target !== undefined ? { target: r.target } : {}), reason: r.reason, ...(r.details ? { details: r.details } : {}) });
export const getModeration = (api: ProjectApi, id: string): Promise<ModerationPanel> => request(api, "GET", P(id, "/moderation"));
export const resolveReportOnline = (api: ProjectApi, id: string, reportId: string, status: "dismissed" | "actioned"): Promise<unknown> =>
  request(api, "POST", P(id, `/reports/${encodeURIComponent(reportId)}`), { status });
/** Bans an account (by id, or its name in the project): `days` absent = for good. */
export const banOnline = (api: ProjectApi, id: string, b: { userId?: string; name?: string; reason: string; days?: number | null; hideContent?: boolean; report?: string }): Promise<OnlineView> =>
  request(api, "POST", P(id, "/bans"), b);
export const unbanOnline = (api: ProjectApi, id: string, userId: string): Promise<OnlineView> => request(api, "DELETE", P(id, `/bans/${encodeURIComponent(userId)}`));
export const setHiddenOnline = (api: ProjectApi, id: string, kind: "comment" | "page", key: string, hidden: boolean): Promise<OnlineView> => request(api, "POST", P(id, "/hidden"), { kind, key, hidden });

// --- Backend ------------------------------------------------------------------------------------------------------------------

export class ServerProjectBackend implements ProjectBackend {
  readonly kind = "server";
  /** Last answer of the server (members, visibility, my role). */
  info: OnlineView | null = null;
  private cursor = 0;
  private known = new Map<string, Version>();
  private objects = new Map<string, ContentObject>();
  /** Tasks and comments known so far (the server sends what changed). */
  private team: Team = emptyTeam();

  constructor(
    readonly root: string,
    readonly id: string,
    readonly api: ProjectApi,
  ) {}

  /** Name of the account in the project (author of its versions and reservations). */
  get userName(): string | undefined {
    return this.info?.me?.name;
  }

  private path(rest = ""): string {
    return `/projects/${encodeURIComponent(this.id)}${rest}`;
  }

  private take(v: OnlineView): ProjectState {
    this.info = { ...v, versions: undefined, team: undefined, invitations: v.invitations ?? this.info?.invitations };
    this.cursor = v.cursor;
    const refs: Record<string, DocRefs> = {};
    for (const [id, r] of Object.entries(v.refs)) refs[id] = readRefs(r);
    if (v.team) {
      const t: Team = { ...this.team, tasks: { ...this.team.tasks }, threads: { ...this.team.threads }, pages: { ...this.team.pages }, votes: { ...this.team.votes }, closings: { ...this.team.closings }, badges: { ...this.team.badges } };
      for (const raw of v.team.tasks ?? []) {
        const x = readTask(raw);
        t.tasks[x.id] = x;
      }
      for (const raw of v.team.threads ?? []) {
        const x = readThread(raw);
        t.threads[x.key] = x;
      }
      for (const raw of v.team.pages ?? []) {
        const x = readPage(raw);
        t.pages![x.id] = x;
      }
      for (const raw of v.team.votes ?? []) {
        const x = readVote(raw);
        t.votes![voteKey(x.poll, x.member)] = x;
      }
      for (const raw of v.team.closings ?? []) {
        const x = readClosing(raw);
        t.closings![x.poll] = x;
      }
      // Badges of the documents (lot 12): a team item per document, the whole file each time.
      for (const raw of v.team.badges ?? []) {
        try {
          const x = readDocBadges(raw);
          t.badges![x.docId] = x;
        } catch {
          // malformed: left out
        }
      }
      if (v.team.progress) t.progress = v.team.progress;
      this.team = t;
    }
    return { project: readProject(v.project), refs, reservations: readReservations(v.reservations), team: this.team };
  }

  /** Whole state, with every version (pages of /changes from the start: one request instead of one per version). */
  async load(): Promise<ProjectState> {
    this.cursor = 0;
    this.team = emptyTeam();
    const s = await this.sync(null);
    return s ?? this.take(await request<OnlineView>(this.api, "GET", this.path()));
  }

  /** The server reads its latest state, applies the operation (row locked) and answers the new state. */
  async run(op: ProjectOp, _actor: Actor, _versions: readonly Version[]): Promise<ProjectState> {
    // The answer carries only what this operation changed: the cursor stays where the last pull left it, otherwise
    // the tasks, comments, pages and votes the others changed meanwhile would never be pulled.
    const cursor = this.cursor;
    const s = this.take(await request<OnlineView>(this.api, "POST", this.path("/ops"), { op }));
    this.cursor = cursor;
    if (op.type === "publish") this.known.set(op.version.id, op.version);
    return s;
  }

  /**
   * Changes since the last cursor (pages of versions included): null when nothing changed. Refs not sent did not
   * change, so they are merged into `current`.
   */
  async sync(current: ProjectState | null): Promise<ProjectState | null> {
    let state = current;
    let changed = false;
    for (let page = 0; page < 50; page++) {
      const c = await request<OnlineView>(this.api, "GET", this.path(`/changes?since=${this.cursor}`));
      if (c.unchanged) {
        this.cursor = c.cursor;
        break;
      }
      changed = true;
      for (const v of c.versions ?? []) this.known.set(v.id, readVersion(v));
      const next = this.take(c);
      state = { ...next, refs: { ...(state?.refs ?? {}), ...next.refs } };
      if (!c.more) break;
    }
    return changed ? state : null;
  }

  async getVersion(_docId: string, id: string): Promise<Version | null> {
    const k = this.known.get(id);
    if (k) return k;
    try {
      const v = readVersion(await request(this.api, "GET", this.path(`/versions/${id}`)));
      this.known.set(id, v);
      return v;
    } catch (e) {
      if (e instanceof OnlineError && e.status === 404) return null;
      throw e;
    }
  }

  /** Hashes the server lacks (by pages of 1000). */
  async missing(hashes: readonly string[]): Promise<string[]> {
    const out: string[] = [];
    const list = [...new Set(hashes)];
    for (let i = 0; i < list.length; i += 1000) out.push(...(await request<{ missing: string[] }>(this.api, "POST", this.path("/objects/missing"), { hashes: list.slice(i, i + 1000) })).missing);
    return out;
  }

  async hasObject(hash: string): Promise<boolean> {
    return this.objects.has(hash) || !(await this.missing([hash])).length;
  }

  async getObject(hash: string): Promise<ContentObject> {
    const o = this.objects.get(hash) ?? (await request<ContentObject>(this.api, "GET", this.path(`/objects/${hash}`)));
    this.objects.set(hash, o);
    return o;
  }

  async putObject(hash: string, obj: ContentObject): Promise<void> {
    if (this.objects.has(hash)) return;
    await request(this.api, "PUT", this.path(`/objects/${hash}`), obj);
    this.objects.set(hash, obj);
  }

  /**
   * Publishes a local project into this (new, empty) online project: content objects first (only those the server
   * lacks), then the documents, branches, versions, tasks and comments in one request. Its reservations stay local.
   */
  async importFrom(source: ProjectBackend): Promise<ProjectState> {
    const local = await source.load();
    const versions = new Map<string, Version>();
    for (const r of Object.values(local.refs)) {
      const stack = Object.values(r.branches).map((b) => b.head).filter((h): h is string => !!h);
      while (stack.length) {
        const id = stack.pop()!;
        if (versions.has(id)) continue;
        const v = await source.getVersion(r.docId, id);
        if (!v) continue;
        versions.set(id, v);
        stack.push(...v.parents);
      }
    }
    // Pictures of the discussion pages are content objects too (`![…](obj:<hash>)`), and so are the texts of the
    // revisions of the wiki pages (a missing one is skipped: that revision only cannot be brought back).
    const pictures = Object.values(local.team?.pages ?? {}).flatMap((p) => [
      ...[...p.text.matchAll(/\]\(obj:([0-9a-f]{64})\)/g)].map((m) => m[1]!),
      ...(p.history ?? []).flatMap((r) => (r.rev ? [r.rev] : [])),
    ]);
    for (const h of await this.missing([...new Set([...[...versions.values()].map((v) => v.content), ...pictures])])) {
      const obj = await source.getObject(h).catch(() => null);
      if (obj) await this.putObject(h, obj);
      else if (!pictures.includes(h)) throw new Error(`object ${h} missing`);
    }
    // Tasks, comments and discussion pages go along (their authors as history; nobody in charge: local names are not
    // accounts, and for the same reason the votes stay local).
    const team = local.team
      ? { tasks: Object.values(local.team.tasks).map(({ assignee: _a, ...t }) => t), threads: Object.values(local.team.threads), progress: local.team.progress, pages: Object.values(local.team.pages ?? {}), badges: Object.values(local.team.badges ?? {}) }
      : undefined;
    const s = this.take(await request<OnlineView>(this.api, "POST", this.path("/import"), { project: local.project, refs: local.refs, versions: [...versions.values()], ...(team ? { team } : {}) }));
    for (const v of versions.values()) this.known.set(v.id, v);
    return s;
  }
}
