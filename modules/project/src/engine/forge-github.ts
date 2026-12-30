// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { ForgeError, PR_BRANCH_PREFIX, type ForgeAdapter, type ForgeComment, type ForgeIssue, type ForgePull, type ForgeRepo, type ForgeRepoInfo, type PullState } from "./forge.ts";

/**
 * GitHub (github.com and GitHub Enterprise) over its REST API: works from the web page too (the API answers CORS).
 * Fine-grained personal access token: Contents read and write (push goes through git), Pull requests read and write,
 * Issues read and write. The token is asked for before each call and never kept here.
 */

export type ForgeFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<Response>;

const PER_PAGE = 100;
const MAX_PAGES = 10;

type Json = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const login = (u: unknown): string => str((u as Json | null)?.login);

function pullOf(j: Json): ForgePull {
  const state: PullState = j.merged_at || j.merged ? "merged" : j.state === "closed" ? "closed" : "open";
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

const commentOf = (j: Json, kind: ForgeComment["kind"]): ForgeComment => ({
  id: `${kind === "review" ? "review" : "issue"}-${String(j.id)}`,
  author: login(j.user),
  body: str(j.body),
  at: str(j.created_at),
  url: str(j.html_url),
  kind,
  ...(kind === "review" && j.path ? { path: str(j.path) } : {}),
});

export class GitHubAdapter implements ForgeAdapter {
  readonly kind = "github" as const;

  constructor(
    readonly repo: ForgeRepo,
    private readonly token: () => Promise<string | null>,
    private readonly fetcher: ForgeFetch = (u, i) => fetch(u, i),
  ) {}

  private path(rest: string): string {
    return `${this.repo.api}/repos/${encodeURIComponent(this.repo.owner)}/${encodeURIComponent(this.repo.repo)}${rest}`;
  }

  /** One call; the HTTP errors as ForgeError (401, 403 / 429 rate limit, 404, 405 / 409 not mergeable, 422). */
  private async call<T = Json>(method: string, url: string, body?: unknown): Promise<{ data: T; res: Response }> {
    const token = await this.token();
    if (!token) throw new ForgeError("no-token");
    let res: Response;
    try {
      res = await this.fetcher(url, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new ForgeError("network", e instanceof Error ? e.message : "");
    }
    if (res.ok) return { data: (res.status === 204 ? {} : await res.json().catch(() => ({}))) as T, res };
    const err = (await res.json().catch(() => ({}))) as Json;
    const detail = str(err.message).slice(0, 300);
    const remaining = res.headers.get("x-ratelimit-remaining");
    const retry = res.headers.get("retry-after");
    if (res.status === 429 || (res.status === 403 && (remaining === "0" || !!retry))) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const at = reset ? new Date(reset * 1000) : new Date(Date.now() + (Number(retry) || 60) * 1000);
      throw new ForgeError("rate-limited", detail, at.toISOString());
    }
    if (res.status === 401) throw new ForgeError("unauthorized", detail);
    if (res.status === 403) throw new ForgeError("forbidden", detail);
    if (res.status === 404) throw new ForgeError("not-found", detail);
    if (res.status === 405 || res.status === 409) throw new ForgeError("not-mergeable", detail);
    if (res.status === 422) throw new ForgeError("invalid", detail || JSON.stringify(err.errors ?? "").slice(0, 300));
    throw new ForgeError("failed", `${res.status} ${detail}`.trim());
  }

  private async list(url: string): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const sep = url.includes("?") ? "&" : "?";
      const { data } = await this.call<Json[]>("GET", `${url}${sep}per_page=${PER_PAGE}&page=${page}`);
      if (!Array.isArray(data)) break;
      out.push(...data);
      if (data.length < PER_PAGE) break;
    }
    return out;
  }

  async whoami(): Promise<string> {
    return login((await this.call("GET", `${this.repo.api}/user`)).data);
  }

  async repoInfo(): Promise<ForgeRepoInfo> {
    const { data } = await this.call("GET", this.path(""));
    const perm = (data.permissions ?? {}) as Record<string, boolean>;
    return { defaultBranch: str(data.default_branch) || "main", private: data.private === true, canPush: !!(perm.push || perm.maintain || perm.admin), canMerge: !!(perm.push || perm.maintain || perm.admin) };
  }

  async createPull(input: { head: string; base: string; title: string; body: string }): Promise<ForgePull> {
    return pullOf((await this.call("POST", this.path("/pulls"), { ...input, maintainer_can_modify: true })).data);
  }

  async getPull(n: number): Promise<ForgePull> {
    return pullOf((await this.call("GET", this.path(`/pulls/${n}`))).data);
  }

  async listPulls(prefix = PR_BRANCH_PREFIX): Promise<ForgePull[]> {
    const all = await this.list(this.path("/pulls?state=all&sort=updated&direction=desc"));
    return all.map(pullOf).filter((p) => p.head.startsWith(prefix));
  }

  async mergePull(n: number, message: { title: string; body?: string }): Promise<{ sha: string }> {
    const { data } = await this.call("PUT", this.path(`/pulls/${n}/merge`), { merge_method: "merge", commit_title: message.title, ...(message.body ? { commit_message: message.body } : {}) });
    if (data.merged === false) throw new ForgeError("not-mergeable", str(data.message));
    return { sha: str(data.sha) };
  }

  async closePull(n: number): Promise<ForgePull> {
    return pullOf((await this.call("PATCH", this.path(`/pulls/${n}`), { state: "closed" })).data);
  }

  async listComments(n: number): Promise<ForgeComment[]> {
    const [conv, review] = await Promise.all([this.list(this.path(`/issues/${n}/comments`)), this.list(this.path(`/pulls/${n}/comments`))]);
    return [...conv.map((c) => commentOf(c, "conversation")), ...review.map((c) => commentOf(c, "review"))].sort((a, b) => a.at.localeCompare(b.at));
  }

  async addComment(n: number, body: string): Promise<ForgeComment> {
    return commentOf((await this.call("POST", this.path(`/issues/${n}/comments`), { body })).data, "conversation");
  }

  async createIssue(input: { title: string; body: string; assignees?: string[] }): Promise<ForgeIssue> {
    return issueOf((await this.call("POST", this.path("/issues"), input)).data);
  }

  async getIssue(n: number): Promise<ForgeIssue> {
    return issueOf((await this.call("GET", this.path(`/issues/${n}`))).data);
  }

  async updateIssue(n: number, patch: { title?: string; state?: "open" | "closed"; assignees?: string[] }): Promise<ForgeIssue> {
    return issueOf((await this.call("PATCH", this.path(`/issues/${n}`), patch)).data);
  }
}
