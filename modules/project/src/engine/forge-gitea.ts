// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { ForgeError, PR_BRANCH_PREFIX, type ForgeAdapter, type ForgeComment, type ForgeIssue, type ForgePull, type ForgeRepo, type ForgeRepoInfo, type PullState } from "./forge.ts";
import type { ForgeFetch } from "./forge-github.ts";

/**
 * Gitea, Forgejo and Codeberg (the same REST API v1, `https://host/api/v1`), from the web page too when the instance
 * allows CORS (Codeberg does; a self-hosted one sets `[cors]`). Access token with the repository and issue scopes read
 * and write, sent as `Authorization: token <t>`; asked for before each call and never kept here.
 */

/** Gitea's own page size limit (MAX_RESPONSE_ITEMS, 50 by default). */
const LIMIT = 50;
const MAX_PAGES = 10;
const MAX_REVIEWS = 30;

type Json = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const login = (u: unknown): string => str((u as Json | null)?.login) || str((u as Json | null)?.username);

function pullOf(j: Json): ForgePull {
  const state: PullState = j.merged === true || j.merged_at ? "merged" : j.state === "closed" ? "closed" : "open";
  return {
    number: Number(j.number),
    url: str(j.html_url),
    state,
    title: str(j.title),
    body: str(j.body),
    head: str((j.head as Json | null)?.ref),
    base: str((j.base as Json | null)?.ref),
    author: login(j.user),
    updatedAt: str(j.updated_at),
  };
}

const issueOf = (j: Json): ForgeIssue => ({
  number: Number(j.number),
  url: str(j.html_url),
  title: str(j.title),
  state: j.state === "closed" ? "closed" : "open",
  assignees: Array.isArray(j.assignees) ? (j.assignees as unknown[]).map(login).filter(Boolean) : [],
  updatedAt: str(j.updated_at),
});

const commentOf = (j: Json, kind: ForgeComment["kind"], id = `${kind === "review" ? "review" : "issue"}-${String(j.id)}`): ForgeComment => ({
  id,
  author: login(j.user),
  body: str(j.body),
  at: str(j.created_at) || str(j.submitted_at),
  url: str(j.html_url),
  kind,
  ...(kind === "review" && j.path ? { path: str(j.path) } : {}),
});

/** When calls are possible again: `x-ratelimit-reset` (epoch seconds, or seconds left on some proxies), `retry-after`. */
function resetOf(res: Response): string {
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (reset > 1e9) return new Date(reset * 1000).toISOString();
  const wait = reset > 0 ? reset : Number(res.headers.get("retry-after")) || 60;
  return new Date(Date.now() + wait * 1000).toISOString();
}

export class GiteaAdapter implements ForgeAdapter {
  readonly kind = "gitea" as const;

  constructor(
    readonly repo: ForgeRepo,
    private readonly token: () => Promise<string | null>,
    private readonly fetcher: ForgeFetch = (u, i) => fetch(u, i),
  ) {}

  private path(rest: string): string {
    return `${this.repo.api}/repos/${encodeURIComponent(this.repo.owner)}/${encodeURIComponent(this.repo.repo)}${rest}`;
  }

  /**
   * One call; the HTTP errors as ForgeError: 401, 403 (429 or a spent `x-ratelimit-remaining`: rate limit), 404,
   * 405 / 409 on a merge: not mergeable (elsewhere 409, e.g. a PR that exists already, and 422: invalid).
   */
  private async call<T = Json>(method: string, url: string, body?: unknown, merging = false): Promise<T> {
    const token = await this.token();
    if (!token) throw new ForgeError("no-token");
    let res: Response;
    try {
      res = await this.fetcher(url, {
        method,
        headers: { Accept: "application/json", Authorization: `token ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new ForgeError("network", e instanceof Error ? e.message : "");
    }
    if (res.ok) {
      const text = res.status === 204 ? "" : await res.text().catch(() => "");
      try {
        return (text ? JSON.parse(text) : {}) as T;
      } catch {
        return {} as T;
      }
    }
    const err = (await res.json().catch(() => ({}))) as Json;
    const detail = (str(err.message) || (Array.isArray(err.errors) ? err.errors.join(", ") : "")).slice(0, 300);
    if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) throw new ForgeError("rate-limited", detail, resetOf(res));
    if (res.status === 401) throw new ForgeError("unauthorized", detail);
    if (res.status === 403) throw new ForgeError("forbidden", detail);
    if (res.status === 404) throw new ForgeError("not-found", detail);
    if (merging && (res.status === 405 || res.status === 409)) throw new ForgeError("not-mergeable", detail);
    if (res.status === 409 || res.status === 422) throw new ForgeError("invalid", detail);
    if (res.status === 405) throw new ForgeError("forbidden", detail);
    throw new ForgeError("failed", `${res.status} ${detail}`.trim());
  }

  private async list(url: string, maxPages = MAX_PAGES): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const sep = url.includes("?") ? "&" : "?";
      const data = await this.call<Json[]>("GET", `${url}${sep}limit=${LIMIT}&page=${page}`);
      if (!Array.isArray(data)) break;
      out.push(...data);
      if (data.length < LIMIT) break;
    }
    return out;
  }

  async whoami(): Promise<string> {
    return login(await this.call("GET", `${this.repo.api}/user`));
  }

  async repoInfo(): Promise<ForgeRepoInfo> {
    const data = await this.call("GET", this.path(""));
    const perm = (data.permissions ?? {}) as Record<string, boolean>;
    const push = !!(perm.push || perm.admin);
    return { defaultBranch: str(data.default_branch) || "main", private: data.private === true, canPush: push, canMerge: push };
  }

  async createPull(input: { head: string; base: string; title: string; body: string }): Promise<ForgePull> {
    return pullOf(await this.call("POST", this.path("/pulls"), input));
  }

  async getPull(n: number): Promise<ForgePull> {
    return pullOf(await this.call("GET", this.path(`/pulls/${n}`)));
  }

  async listPulls(prefix = PR_BRANCH_PREFIX): Promise<ForgePull[]> {
    const all = await this.list(this.path("/pulls?state=all&sort=recentupdate"));
    return all.map(pullOf).filter((p) => p.head.startsWith(prefix));
  }

  /** `Do: "merge"` (a merge commit); Gitea answers without a body: the merge commit is read back from the PR. */
  async mergePull(n: number, message: { title: string; body?: string }): Promise<{ sha: string }> {
    await this.call("POST", this.path(`/pulls/${n}/merge`), { Do: "merge", MergeTitleField: message.title, ...(message.body ? { MergeMessageField: message.body } : {}) }, true);
    const pr = await this.call("GET", this.path(`/pulls/${n}`)).catch(() => ({}) as Json);
    return { sha: str(pr.merge_commit_sha) };
  }

  async closePull(n: number): Promise<ForgePull> {
    return pullOf(await this.call("PATCH", this.path(`/pulls/${n}`), { state: "closed" }));
  }

  /** Conversation, then the reviews: their summary and their comments on files (the first reviews only). */
  async listComments(n: number): Promise<ForgeComment[]> {
    const [conv, reviews] = await Promise.all([this.call<Json[]>("GET", this.path(`/issues/${n}/comments`)), this.list(this.path(`/pulls/${n}/reviews`), 1)]);
    const out = (Array.isArray(conv) ? conv : []).map((c) => commentOf(c, "conversation"));
    for (const r of reviews.slice(0, MAX_REVIEWS)) {
      if (str(r.body).trim()) out.push(commentOf(r, "review", `review-r${String(r.id)}`));
      if (!Number(r.comments_count)) continue;
      const lines = await this.call<Json[]>("GET", this.path(`/pulls/${n}/reviews/${String(r.id)}/comments`));
      if (Array.isArray(lines)) out.push(...lines.map((c) => commentOf(c, "review")));
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }

  async addComment(n: number, body: string): Promise<ForgeComment> {
    return commentOf(await this.call("POST", this.path(`/issues/${n}/comments`), { body }), "conversation");
  }

  async createIssue(input: { title: string; body: string; assignees?: string[] }): Promise<ForgeIssue> {
    return issueOf(await this.call("POST", this.path("/issues"), input));
  }

  async getIssue(n: number): Promise<ForgeIssue> {
    return issueOf(await this.call("GET", this.path(`/issues/${n}`)));
  }

  async updateIssue(n: number, patch: { title?: string; state?: "open" | "closed"; assignees?: string[] }): Promise<ForgeIssue> {
    return issueOf(await this.call("PATCH", this.path(`/issues/${n}`), patch));
  }
}
