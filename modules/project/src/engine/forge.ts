// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import type { ChangeRequest } from "./proposals.ts";
import type { Task, TeamComment } from "./team.ts";
import { type ForgeKind } from "./forge-settings.ts";
import type { ForgeSettings } from "./types.ts";

/**
 * Level 2 of a third-party git repository: the API of its forge (GitHub; Gitea, Forgejo, Codeberg) on top of git. A proposal is a
 * pull request, its comment thread the PR conversation, a task an issue if wanted. Forge-agnostic: the interface stays
 * here, each forge has its adapter (forge-github.ts, forge-gitea.ts). No token here: the adapter asks its `token()` before each call,
 * the desktop keeps it in the system keychain, the web in memory for the session.
 */


export interface ForgeRepo {
  kind: ForgeKind;
  /** Host of the web pages ("github.com", "git.example.com:3000"). */
  host: string;
  owner: string;
  repo: string;
  /** Root of the REST API, without trailing slash. */
  api: string;
  /** Page of the repository. */
  web: string;
}

/** Host, owner and repository of a remote URL (https, ssh, scp-like); null if it is not `owner/repo` on a host. */
export function parseRemote(url: string): { host: string; owner: string; repo: string } | null {
  const u = url.trim();
  let host: string;
  let path: string;
  let m = /^https:\/\/([^/@]+)\/(.+)$/.exec(u);
  if (m) [host, path] = [m[1]!, m[2]!];
  else if ((m = /^ssh:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(u))) [host, path] = [m[1]!.replace(/:\d+$/, ""), m[2]!];
  else if ((m = /^[^@/]+@([^:/]+):(.+)$/.exec(u))) [host, path] = [m[1]!, m[2]!];
  else return null;
  const segs = path.replace(/\.git\/?$/, "").replace(/\/+$/, "").split("/");
  if (segs.length !== 2 || !segs.every((s) => /^[A-Za-z0-9._-]{1,100}$/.test(s) && s !== "." && s !== "..")) return null;
  return { host: host.toLowerCase(), owner: segs[0]!, repo: segs[1]! };
}

/** Public hosts of Gitea's API (Codeberg runs Forgejo, the same API v1). */
export const GITEA_HOSTS: readonly string[] = ["codeberg.org", "gitea.com"];

/**
 * Forge of a remote: github.com, codeberg.org / gitea.com, or the host the project settings name (GitHub Enterprise:
 * `/api/v3`; Gitea / Forgejo: `/api/v1`). Null: not a known forge (level 1 only, git alone).
 */
export function detectForge(url: string, settings?: Pick<ForgeSettings, "kind" | "host"> | null): ForgeRepo | null {
  const r = parseRemote(url);
  if (!r) return null;
  const custom = settings?.host?.trim().toLowerCase();
  let kind: ForgeKind | null = null;
  if (r.host === "github.com") kind = "github";
  else if (GITEA_HOSTS.includes(r.host)) kind = "gitea";
  else if (custom && custom === r.host) kind = settings?.kind ?? "github";
  if (!kind) return null;
  const web = `https://${r.host}/${r.owner}/${r.repo}`;
  const api = kind === "github" ? (r.host === "github.com" ? "https://api.github.com" : `https://${r.host}/api/v3`) : `https://${r.host}/api/v1`;
  return { kind, ...r, api, web };
}

/** Name shown for the forge of a repository. */
export const forgeName = (repo: Pick<ForgeRepo, "kind" | "host"> | null | undefined): string =>
  !repo ? "GitHub" : repo.kind === "github" ? "GitHub" : repo.host === "codeberg.org" ? "Codeberg" : "Gitea";

// --- Objects of a forge -------------------------------------------------------------------------------------------------

export type PullState = "open" | "closed" | "merged";

export interface ForgePull {
  number: number;
  url: string;
  state: PullState;
  title: string;
  body: string;
  /** Branch proposed, and the branch it goes to. */
  head: string;
  base: string;
  author: string;
  updatedAt: string;
}

export interface ForgeComment {
  /** Unique in the forge (`issue-123`, `review-456`). */
  id: string;
  author: string;
  body: string;
  at: string;
  url: string;
  /** Conversation of the PR, or a review comment on a file (`path`). */
  kind: "conversation" | "review";
  path?: string;
}

export interface ForgeIssue {
  number: number;
  url: string;
  title: string;
  state: "open" | "closed";
  assignees: string[];
  updatedAt: string;
}

export interface ForgeRepoInfo {
  defaultBranch: string;
  private: boolean;
  /** Rights of the token's user (the forge decides anyway). */
  canPush: boolean;
  canMerge: boolean;
}

export type ForgeErrorCode = "no-token" | "unauthorized" | "forbidden" | "not-found" | "rate-limited" | "not-mergeable" | "invalid" | "network" | "failed";

export class ForgeError extends Error {
  constructor(
    readonly code: ForgeErrorCode,
    readonly detail = "",
    /** Rate limit: when calls are possible again (ISO). */
    readonly resetAt?: string,
  ) {
    super(`${code}${detail ? `: ${detail}` : ""}`);
    this.name = "ForgeError";
  }
}

/**
 * What a forge adapter does (GitHub: forge-github.ts; Gitea, Forgejo, Codeberg: forge-gitea.ts). Every method throws a ForgeError; numbers are the
 * forge's PR / issue numbers. Pagination is the adapter's business (lists return everything up to a sane limit).
 */
export interface ForgeAdapter {
  readonly kind: ForgeKind;
  readonly repo: ForgeRepo;
  /** Login of the token's user. */
  whoami(): Promise<string>;
  repoInfo(): Promise<ForgeRepoInfo>;
  createPull(input: { head: string; base: string; title: string; body: string }): Promise<ForgePull>;
  getPull(n: number): Promise<ForgePull>;
  /** Pull requests whose head branch starts with `prefix` (the cadycam ones), open and closed. */
  listPulls(prefix: string): Promise<ForgePull[]>;
  /** Merge commit (never squash or rebase: the versions are tags of the commits). */
  mergePull(n: number, message: { title: string; body?: string }): Promise<{ sha: string }>;
  closePull(n: number): Promise<ForgePull>;
  /** Conversation and review comments, oldest first. */
  listComments(n: number): Promise<ForgeComment[]>;
  addComment(n: number, body: string): Promise<ForgeComment>;
  createIssue(input: { title: string; body: string; assignees?: string[] }): Promise<ForgeIssue>;
  getIssue(n: number): Promise<ForgeIssue>;
  updateIssue(n: number, patch: { title?: string; state?: "open" | "closed"; assignees?: string[] }): Promise<ForgeIssue>;
}

// --- Settings (forge-settings.ts: the project ops need them without the rest) ----------------------------------------

export { DEFAULT_FORGE, FORGE_KINDS, normalizeForge, type ForgeKind } from "./forge-settings.ts";

/** Repository uses Git LFS (a `filter=lfs` line in `.gitattributes`): the patterns it takes. */
export function lfsPatterns(gitattributes: string | null): string[] {
  return (gitattributes ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && /\sfilter=lfs(\s|$)/.test(l))
    .map((l) => l.split(/\s+/)[0]!);
}

// --- Proposals ↔ pull requests ------------------------------------------------------------------------------------------

/** Git branches of the pull requests made by cadycam. */
export const PR_BRANCH_PREFIX = "cadycam-pr/";

/** Git branch of the PR of a proposal (`cadycam-pr/<docId>/<branch>`), a name both git checks accept. */
export const prBranch = (docId: string, branch: string): string =>
  `${PR_BRANCH_PREFIX}${docId}/${branch
    .replace(/[^A-Za-z0-9._/-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\/{2,}/g, "/")
    .replace(/\.lock$/, "-lock")
    .replace(/[/.]+$/, "")}`.slice(0, 100);

const MARKER_RE = /<!--\s*cadycam:proposal doc=([A-Za-z0-9_-]{1,64}) branch=([A-Za-z0-9._/-]{1,120})\s*-->/;
const COMMENT_RE = /<!--\s*cadycam:comment id=([A-Za-z0-9_-]{1,64})\s*-->/;

/** Document and branch of a PR made by cadycam (hidden marker of its description). */
export function proposalOfPull(body: string): { docId: string; branch: string } | null {
  const m = MARKER_RE.exec(body ?? "");
  return m ? { docId: m[1]!, branch: m[2]! } : null;
}

/** Title and description of the PR of a change request; `link`: the document in the repository at the PR branch. */
export function pullDraft(r: Pick<ChangeRequest, "docId" | "docName" | "branch" | "message" | "author" | "head">, opts: { base: string; head: string; link: string; texts?: { title?: string; open?: string } }): {
  title: string;
  body: string;
  head: string;
  base: string;
} {
  const first = r.message.trim().split(/\r?\n/)[0] ?? "";
  const title = `${r.docName}: ${first || opts.texts?.title || r.branch}`.slice(0, 250);
  const body = [
    r.message.trim(),
    "",
    `**${r.docName}** · \`${r.branch}\` · ${r.author}${r.head ? ` · \`${r.head.slice(0, 12)}\`` : ""}`,
    `[${opts.texts?.open ?? "Open the document"}](${opts.link})`,
    "",
    `<!-- cadycam:proposal doc=${r.docId} branch=${r.branch} -->`,
  ]
    .join("\n")
    .replace(/^\n+/, "");
  return { title, body, head: opts.head, base: opts.base };
}

/**
 * Link to the unfolded folder of a document on the forge, at a branch (GitHub `/tree/<branch>/`; Gitea
 * `/src/branch/<branch>/`, `HEAD`: `/src/<folder>`, the default branch).
 */
export function docLink(repo: ForgeRepo, branch: string, folder: string): string {
  const f = folder.split("/").map(encodeURIComponent).join("/");
  const b = encodeURIComponent(branch).replace(/%2F/g, "/");
  if (repo.kind === "gitea") return branch === "HEAD" ? `${repo.web}/src/${f}` : `${repo.web}/src/branch/${b}/${f}`;
  return `${repo.web}/tree/${b}/${f}`;
}

/** What a pull request changes on its proposal, read back on open and refresh. */
export interface PullUpdate {
  docId: string;
  branch: string;
  pull: ForgePull;
  /**
   * accept / reject: the PR was merged / closed on the forge while the proposal is pending (a manager applies it);
   * link: the PR number or state stored on the proposal is not up to date; remote: an open PR whose proposal is not
   * in this copy yet (pull it, or merge it from here).
   */
  action: "accept" | "reject" | "link" | "remote";
}

export function pullUpdates(requests: readonly ChangeRequest[], pulls: readonly ForgePull[]): PullUpdate[] {
  const out: PullUpdate[] = [];
  for (const pull of pulls) {
    const at = proposalOfPull(pull.body);
    if (!at) continue;
    const r = requests.find((x) => x.docId === at.docId && x.branch === at.branch);
    if (!r) {
      if (pull.state === "open") out.push({ ...at, pull, action: "remote" });
      continue;
    }
    const f = r.proposal?.forge;
    // A newer PR for the same proposal (proposed again) wins over an old closed one.
    if (f && f.number !== pull.number && f.number > pull.number) continue;
    if (r.state === "pending" && pull.state === "merged") out.push({ ...at, pull, action: "accept" });
    else if (r.state === "pending" && pull.state === "closed") out.push({ ...at, pull, action: "reject" });
    else if (!f || f.number !== pull.number || f.state !== pull.state) out.push({ ...at, pull, action: "link" });
  }
  return out;
}

// --- Comment threads ----------------------------------------------------------------------------------------------------

/** Thread node of a change request (in the team threads: `<docId>:cr:<branch>`). */
export const requestNode = (docId: string, branch: string): string => `${docId}:cr:${branch}`;

/** Body of a cadycam comment posted to the forge: the text, the author, a hidden marker of its id. */
export const forgeCommentBody = (c: Pick<TeamComment, "id" | "author" | "text">): string => `${c.text}\n\n— ${c.author} (cadycam)\n<!-- cadycam:comment id=${c.id} -->`;

export interface ThreadItem {
  id: string;
  author: string;
  text: string;
  at: string;
  /** Comment of the forge (its login), not posted from cadycam. */
  forge?: { url: string; kind: ForgeComment["kind"]; path?: string };
}

/**
 * The thread of a change request: comments made here, and those of the PR not posted from here (a comment posted from
 * here is on both sides, shown once); oldest first.
 */
export function mergeThread(local: readonly TeamComment[], remote: readonly ForgeComment[]): ThreadItem[] {
  const ids = new Set(local.map((c) => c.id));
  const items: ThreadItem[] = local.filter((c) => !c.deleted).map((c) => ({ id: c.id, author: c.author, text: c.text, at: c.created }));
  for (const c of remote) {
    const mine = COMMENT_RE.exec(c.body)?.[1];
    if (mine && ids.has(mine)) continue;
    items.push({ id: c.id, author: c.author, text: c.body.replace(COMMENT_RE, "").trim(), at: c.at, forge: { url: c.url, kind: c.kind, ...(c.path ? { path: c.path } : {}) } });
  }
  return items.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** Comments of `user` here that the PR does not have yet (posted with their token; never someone else's). */
export function commentsToPost(local: readonly TeamComment[], remote: readonly ForgeComment[], user: string): TeamComment[] {
  const posted = new Set(remote.map((c) => COMMENT_RE.exec(c.body)?.[1]).filter(Boolean));
  return local.filter((c) => !c.deleted && c.author === user && !posted.has(c.id));
}

// --- Tasks ↔ issues -----------------------------------------------------------------------------------------------------

export type IssueAction =
  | { kind: "task"; task: string; patch: { status?: "done" | "todo"; title?: string } }
  | { kind: "issue"; issue: number; patch: { state?: "open" | "closed"; title?: string; assignees?: string[] } };

/**
 * Keeps tasks and their issues together: open / closed (done), title, assignee (when the member's login is known). The
 * side changed last wins for the title and the state; the assignee goes from the task to the issue only.
 */
export function issueActions(tasks: readonly Task[], issues: ReadonlyMap<number, ForgeIssue>, logins: Readonly<Record<string, string>> = {}): IssueAction[] {
  const out: IssueAction[] = [];
  for (const t of tasks) {
    if (!t.issue || t.deleted) continue;
    const i = issues.get(t.issue);
    if (!i) continue;
    const taskNewer = t.updated > i.updatedAt;
    const done = t.status === "done";
    const closed = i.state === "closed";
    const tp: { status?: "done" | "todo"; title?: string } = {};
    const ip: { state?: "open" | "closed"; title?: string; assignees?: string[] } = {};
    if (done !== closed) {
      if (taskNewer) ip.state = done ? "closed" : "open";
      else tp.status = closed ? "done" : "todo";
    }
    if (t.title !== i.title) {
      if (taskNewer) ip.title = t.title;
      else tp.title = i.title;
    }
    const login = t.assignee ? logins[t.assignee] : undefined;
    if (login && !i.assignees.includes(login)) ip.assignees = [login];
    if (Object.keys(tp).length) out.push({ kind: "task", task: t.id, patch: tp });
    if (Object.keys(ip).length) out.push({ kind: "issue", issue: i.number, patch: ip });
  }
  return out;
}

/** URL of the `origin` remote in a `.git/config` (the web reads the folder, it does not run git). */
export function originUrl(gitConfig: string | null): string {
  let inOrigin = false;
  for (const raw of (gitConfig ?? "").split(/\r?\n/)) {
    const l = raw.trim();
    if (l.startsWith("[")) inOrigin = /^\[remote\s+"origin"\]$/.test(l);
    else if (inOrigin) {
      const m = /^url\s*=\s*(\S+)$/.exec(l);
      if (m) return m[1]!;
    }
  }
  return "";
}
