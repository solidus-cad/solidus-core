import { describe, expect, it } from "vitest";
import {
  applyOp,
  changeRequests,
  checkGitArgs,
  commentsToPost,
  contentHash,
  detectForge,
  docLink,
  emptyReservations,
  ForgeError,
  forgeCommentBody,
  GiteaAdapter,
  GitHubAdapter,
  forgeName,
  headOf,
  issueActions,
  lfsPatterns,
  MAIN,
  mergeThread,
  newProject,
  newVersion,
  normalizeForge,
  originUrl,
  parseRemote,
  prBranch,
  ProjectError,
  proposalOfPull,
  pullDraft,
  pullUpdates,
  requestNode,
  GITATTRIBUTES,
  type Actor,
  type ForgeFetch,
  type ForgeIssue,
  type ForgePull,
  type ProjectOp,
  type ProjectState,
  type Task,
  type TeamComment,
  type Version,
} from "../src/engine/index.ts";

const day = (n: number) => new Date(Date.UTC(2026, 11, 1 + n, 9)).toISOString();
const as = (user: string, n = 0): Actor => ({ user, now: day(n) });
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProjectError ? e.code : String(e);
  }
  return "ok";
};

describe("forge detection", () => {
  it("reads https, ssh and scp-like remotes; github.com and a configured Enterprise host", () => {
    expect(parseRemote("https://github.com/acme/rover.git")).toEqual({ host: "github.com", owner: "acme", repo: "rover" });
    expect(parseRemote("git@github.com:acme/rover.git")).toEqual({ host: "github.com", owner: "acme", repo: "rover" });
    expect(parseRemote("ssh://git@GitHub.com:22/acme/rover")).toEqual({ host: "github.com", owner: "acme", repo: "rover" });
    expect(parseRemote("https://github.com/acme/sub/rover.git")).toBeNull();
    expect(parseRemote("https://github.com/acme/..")).toBeNull();
    const gh = detectForge("https://github.com/acme/rover.git")!;
    expect(gh).toMatchObject({ kind: "github", api: "https://api.github.com", web: "https://github.com/acme/rover" });
    expect(detectForge("https://ghe.corp.example/acme/rover.git")).toBeNull();
    expect(detectForge("https://ghe.corp.example/acme/rover.git", { host: "ghe.corp.example" })).toMatchObject({ kind: "github", api: "https://ghe.corp.example/api/v3" });
    expect(detectForge("https://git.example.org/a/b", { host: "git.example.org", kind: "gitea" })).toMatchObject({ kind: "gitea", api: "https://git.example.org/api/v1" });
    const cb = detectForge("git@codeberg.org:acme/rover.git")!;
    expect(cb).toMatchObject({ kind: "gitea", api: "https://codeberg.org/api/v1", web: "https://codeberg.org/acme/rover" });
    expect([forgeName(cb), forgeName(gh), forgeName(detectForge("https://git.example.org/a/b", { host: "git.example.org", kind: "gitea" }))]).toEqual(["Codeberg", "GitHub", "Gitea"]);
    expect(docLink(cb, "cadycam-pr/d1/x", "parts/Bride.vpart.d")).toBe("https://codeberg.org/acme/rover/src/branch/cadycam-pr/d1/x/parts/Bride.vpart.d");
    expect(docLink(cb, "HEAD", "parts/Bride.vpart.d")).toBe("https://codeberg.org/acme/rover/src/parts/Bride.vpart.d");
    expect(docLink(gh, "main", "parts/Bride.vpart.d")).toBe("https://github.com/acme/rover/tree/main/parts/Bride.vpart.d");
  });

  it("fetch of a named remote and reset --keep to a remote branch only", () => {
    expect(checkGitArgs(["fetch", "origin"])).toBe(true);
    expect(checkGitArgs(["fetch", "--upload-pack=x", "origin"])).toBe(false);
    expect(checkGitArgs(["fetch", "https://h/a/b"])).toBe(false);
    expect(checkGitArgs(["fetch", "origin", "main"])).toBe(false);
    expect(checkGitArgs(["reset", "--keep", "origin/main"])).toBe(true);
    expect(checkGitArgs(["reset", "--hard", "origin/main"])).toBe(false);
    expect(checkGitArgs(["reset", "--keep", "HEAD~1"])).toBe(false);
    expect(checkGitArgs(["reset", "--keep", "origin/../x"])).toBe(false);
    expect(checkGitArgs(["reset", "--keep", "-x/main"])).toBe(false);
    expect(checkGitArgs(["reset", "--keep"])).toBe(false);
  });

  it("origin of a .git/config, LFS patterns, settings checked", () => {
    expect(originUrl('[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://x/y/z\n[remote "origin"]\n\turl = git@github.com:a/b.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n')).toBe("git@github.com:a/b.git");
    expect(originUrl(null)).toBe("");
    expect(lfsPatterns(GITATTRIBUTES)).toEqual(["*.brp", "*.bin", "*.jpg"]);
    expect(normalizeForge({ host: " GHE.Corp ", logins: { alice: "alice-gh", bob: "bad login" }, issues: true })).toEqual({ pullRequests: true, comments: true, issues: true, host: "ghe.corp", logins: { alice: "alice-gh" } });
    expect(normalizeForge(undefined)).toEqual({ pullRequests: true, comments: true, issues: false });
  });

  it("pushes HEAD only to a cadycam PR branch", () => {
    const b = prBranch("d1", "fork/carol/plus large..x");
    expect(b).toBe("cadycam-pr/d1/fork/carol/plus-large.x");
    expect(checkGitArgs(["push", "--follow-tags", "origin", `HEAD:refs/heads/${b}`])).toBe(true);
    expect(checkGitArgs(["push", "--follow-tags", "origin", "HEAD:refs/heads/main"])).toBe(false);
    expect(checkGitArgs(["push", "origin", "+HEAD:refs/heads/cadycam-pr/d1/x"])).toBe(false);
    expect(checkGitArgs(["push", "-u", "origin", "HEAD:refs/heads/cadycam-pr/d1/x"])).toBe(false);
  });
});

// --- Adapter with a mocked fetch ---------------------------------------------------------------------------------------------

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };
function mock(handler: (c: Call) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const fetcher: ForgeFetch = async (url, init) => {
    const c: Call = { url, method: init.method, headers: init.headers, ...(init.body ? { body: JSON.parse(init.body) } : {}) };
    calls.push(c);
    const r = handler(c);
    return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  return { calls, fetcher };
}
const repo = detectForge("https://github.com/acme/rover.git")!;
const ghPull = (n: number, extra: Record<string, unknown> = {}) => ({
  number: n,
  html_url: `https://github.com/acme/rover/pull/${n}`,
  state: "open",
  title: "Bride: Plus large",
  body: "x\n<!-- cadycam:proposal doc=d1 branch=fork/carol/plus-large -->",
  head: { ref: "cadycam-pr/d1/fork/carol/plus-large" },
  base: { ref: "main" },
  user: { login: "carol-gh" },
  updated_at: day(2),
  merged_at: null,
  ...extra,
});

describe("GitHub adapter", () => {
  it("creates, merges (merge commit) and closes a pull request with the token as a bearer", async () => {
    const { calls, fetcher } = mock((c) => {
      if (c.method === "POST" && c.url.endsWith("/pulls")) return { status: 201, json: ghPull(7) };
      if (c.method === "PUT") return { json: { merged: true, sha: "abc" } };
      if (c.method === "PATCH") return { json: ghPull(7, { state: "closed" }) };
      return { status: 500 };
    });
    const a = new GitHubAdapter(repo, async () => "tok", fetcher);
    const pr = await a.createPull({ head: "cadycam-pr/d1/x", base: "main", title: "T", body: "B" });
    expect(pr).toMatchObject({ number: 7, state: "open", head: "cadycam-pr/d1/fork/carol/plus-large", author: "carol-gh" });
    expect(calls[0]).toMatchObject({ url: "https://api.github.com/repos/acme/rover/pulls", method: "POST", body: { head: "cadycam-pr/d1/x", base: "main", title: "T", body: "B" } });
    expect(calls[0]!.headers.Authorization).toBe("Bearer tok");
    expect(await a.mergePull(7, { title: "Merge" })).toEqual({ sha: "abc" });
    expect(calls[1]).toMatchObject({ url: "https://api.github.com/repos/acme/rover/pulls/7/merge", method: "PUT", body: { merge_method: "merge", commit_title: "Merge" } });
    expect((await a.closePull(7)).state).toBe("closed");
    expect(calls[2]!.body).toEqual({ state: "closed" });
  });

  it("lists only cadycam PRs, reads merged ones, pages through", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ghPull(200 + i, { head: { ref: `other/${i}` } }));
    const { calls, fetcher } = mock((c) => ({ json: /[?&]page=1$/.test(c.url) ? page1 : [ghPull(3, { state: "closed", merged_at: day(3) }), ghPull(4, { state: "closed" })] }));
    const list = await new GitHubAdapter(repo, async () => "t", fetcher).listPulls("cadycam-pr/");
    expect(calls).toHaveLength(2);
    expect(list.map((p) => [p.number, p.state])).toEqual([
      [3, "merged"],
      [4, "closed"],
    ]);
  });

  it("comments: conversation and review comments, oldest first; posts to the conversation", async () => {
    const { calls, fetcher } = mock((c) => {
      if (c.method === "POST") return { status: 201, json: { id: 9, user: { login: "me" }, body: c.body && (c.body as { body: string }).body, created_at: day(5), html_url: "u9" } };
      if (c.url.includes("/issues/7/comments")) return { json: [{ id: 1, user: { login: "bob-gh" }, body: "ok", created_at: day(2), html_url: "u1" }] };
      return { json: [{ id: 2, user: { login: "rev" }, body: "this face", created_at: day(1), html_url: "u2", path: "parts/Bride.vpart.d/features/f1.json" }] };
    });
    const a = new GitHubAdapter(repo, async () => "t", fetcher);
    const list = await a.listComments(7);
    expect(list.map((c) => [c.id, c.kind, c.path])).toEqual([
      ["review-2", "review", "parts/Bride.vpart.d/features/f1.json"],
      ["issue-1", "conversation", undefined],
    ]);
    const c = await a.addComment(7, "hello");
    expect(c).toMatchObject({ id: "issue-9", body: "hello" });
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: "https://api.github.com/repos/acme/rover/issues/7/comments" });
  });

  it("issues: create, read, update", async () => {
    const issue = (extra: Record<string, unknown> = {}) => ({ number: 12, html_url: "i12", title: "Usiner", state: "open", assignees: [{ login: "carol-gh" }], updated_at: day(1), ...extra });
    const { calls, fetcher } = mock((c) => (c.method === "PATCH" ? { json: issue({ state: "closed" }) } : { status: c.method === "POST" ? 201 : 200, json: issue() }));
    const a = new GitHubAdapter(repo, async () => "t", fetcher);
    expect(await a.createIssue({ title: "Usiner", body: "b", assignees: ["carol-gh"] })).toMatchObject({ number: 12, assignees: ["carol-gh"], state: "open" });
    expect((await a.getIssue(12)).title).toBe("Usiner");
    expect((await a.updateIssue(12, { state: "closed" })).state).toBe("closed");
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "PATCH"]);
  });

  it("errors: no token, 401, 403, rate limit (403 and 429), not mergeable, 422, network", async () => {
    const err = async (a: GitHubAdapter): Promise<ForgeError> => {
      try {
        await a.getPull(1);
      } catch (e) {
        return e as ForgeError;
      }
      throw new Error("no error");
    };
    const at = (status: number, headers: Record<string, string> = {}) => new GitHubAdapter(repo, async () => "t", mock(() => ({ status, json: { message: "m" }, headers })).fetcher);
    const none = mock(() => ({ json: {} }));
    expect((await err(new GitHubAdapter(repo, async () => null, none.fetcher))).code).toBe("no-token");
    expect(none.calls).toHaveLength(0);
    expect((await err(at(401))).code).toBe("unauthorized");
    expect((await err(at(403))).code).toBe("forbidden");
    const rl = await err(at(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.UTC(2026, 11, 25, 12) / 1000) }));
    expect([rl.code, rl.resetAt]).toEqual(["rate-limited", "2026-12-25T12:00:00.000Z"]);
    expect((await err(at(429, { "retry-after": "30" }))).code).toBe("rate-limited");
    expect((await err(at(404))).code).toBe("not-found");
    expect((await err(at(405))).code).toBe("not-mergeable");
    expect((await err(at(422))).code).toBe("invalid");
    expect((await err(at(502))).code).toBe("failed");
    const down = new GitHubAdapter(repo, async () => "t", async () => Promise.reject(new TypeError("Failed to fetch")));
    expect((await err(down)).code).toBe("network");
  });
});

const gtRepo = detectForge("https://codeberg.org/acme/rover.git")!;
const gtPull = (n: number, extra: Record<string, unknown> = {}) => ({ ...ghPull(n), html_url: `https://codeberg.org/acme/rover/pulls/${n}`, merged: false, ...extra });

describe("Gitea adapter", () => {
  it("creates, merges (Do: merge, sha read back) and closes a pull request with `token` authorization", async () => {
    const { calls, fetcher } = mock((c) => {
      if (c.method === "POST" && c.url.endsWith("/pulls")) return { status: 201, json: gtPull(7) };
      if (c.method === "POST" && c.url.endsWith("/merge")) return { status: 200 };
      if (c.method === "GET") return { json: gtPull(7, { merged: true, state: "closed", merge_commit_sha: "abc" }) };
      if (c.method === "PATCH") return { json: gtPull(7, { state: "closed" }) };
      return { status: 500 };
    });
    const a = new GiteaAdapter(gtRepo, async () => "tok", fetcher);
    const pr = await a.createPull({ head: "cadycam-pr/d1/x", base: "main", title: "T", body: "B" });
    expect(pr).toMatchObject({ number: 7, state: "open", author: "carol-gh" });
    expect(calls[0]).toMatchObject({ url: "https://codeberg.org/api/v1/repos/acme/rover/pulls", method: "POST", body: { head: "cadycam-pr/d1/x", base: "main", title: "T", body: "B" } });
    expect(calls[0]!.headers.Authorization).toBe("token tok");
    expect(await a.mergePull(7, { title: "Merge", body: "msg" })).toEqual({ sha: "abc" });
    expect(calls[1]).toMatchObject({ url: "https://codeberg.org/api/v1/repos/acme/rover/pulls/7/merge", method: "POST", body: { Do: "merge", MergeTitleField: "Merge", MergeMessageField: "msg" } });
    expect((await a.getPull(7)).state).toBe("merged");
    expect((await a.closePull(7)).state).toBe("closed");
    expect(calls.at(-1)!.body).toEqual({ state: "closed" });
  });

  it("lists only cadycam PRs with pages of 50; repository rights", async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => gtPull(200 + i, { head: { ref: `other/${i}` } }));
    const { calls, fetcher } = mock((c) => {
      if (c.url.endsWith("/repos/acme/rover")) return { json: { default_branch: "trunk", private: true, permissions: { admin: false, push: true, pull: true } } };
      return { json: /[?&]page=1$/.test(c.url) ? page1 : [gtPull(3, { state: "closed", merged: true }), gtPull(4, { state: "closed" })] };
    });
    const a = new GiteaAdapter(gtRepo, async () => "t", fetcher);
    const list = await a.listPulls("cadycam-pr/");
    expect(calls[0]!.url).toBe("https://codeberg.org/api/v1/repos/acme/rover/pulls?state=all&sort=recentupdate&limit=50&page=1");
    expect(list.map((p) => [p.number, p.state])).toEqual([
      [3, "merged"],
      [4, "closed"],
    ]);
    expect(await a.repoInfo()).toEqual({ defaultBranch: "trunk", private: true, canPush: true, canMerge: true });
  });

  it("comments: conversation, review summaries and review comments on files, oldest first", async () => {
    const { calls, fetcher } = mock((c) => {
      if (c.method === "POST") return { status: 201, json: { id: 9, user: { login: "me" }, body: (c.body as { body: string }).body, created_at: day(5), html_url: "u9" } };
      if (c.url.includes("/issues/7/comments")) return { json: [{ id: 1, user: { login: "bob" }, body: "ok", created_at: day(3), html_url: "u1" }] };
      if (c.url.includes("/reviews/5/comments")) return { json: [{ id: 2, user: { login: "rev" }, body: "this face", created_at: day(1), html_url: "u2", path: "parts/Bride.vpart.d/features/f1.json" }] };
      if (c.url.includes("/reviews")) return { json: [{ id: 5, user: { login: "rev" }, body: "See the face", submitted_at: day(2), html_url: "u5", comments_count: 1 }, { id: 6, user: { login: "x" }, body: "", submitted_at: day(2), comments_count: 0 }] };
      return { status: 500 };
    });
    const a = new GiteaAdapter(gtRepo, async () => "t", fetcher);
    const list = await a.listComments(7);
    expect(list.map((c) => [c.id, c.kind, c.path])).toEqual([
      ["review-2", "review", "parts/Bride.vpart.d/features/f1.json"],
      ["review-r5", "review", undefined],
      ["issue-1", "conversation", undefined],
    ]);
    expect(calls.some((c) => c.url.includes("/reviews/6/comments"))).toBe(false);
    expect(await a.addComment(7, "hello")).toMatchObject({ id: "issue-9", body: "hello" });
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: "https://codeberg.org/api/v1/repos/acme/rover/issues/7/comments" });
  });

  it("issues and the user's login", async () => {
    const issue = (extra: Record<string, unknown> = {}) => ({ number: 12, html_url: "i12", title: "Usiner", state: "open", assignees: [{ login: "carol" }], updated_at: day(1), ...extra });
    const { calls, fetcher } = mock((c) => (c.url.endsWith("/user") ? { json: { login: "carol", id: 3 } } : c.method === "PATCH" ? { json: issue({ state: "closed" }) } : { status: c.method === "POST" ? 201 : 200, json: issue() }));
    const a = new GiteaAdapter(gtRepo, async () => "t", fetcher);
    expect(await a.whoami()).toBe("carol");
    expect(calls[0]!.url).toBe("https://codeberg.org/api/v1/user");
    expect(await a.createIssue({ title: "Usiner", body: "b", assignees: ["carol"] })).toMatchObject({ number: 12, assignees: ["carol"] });
    expect((await a.getIssue(12)).title).toBe("Usiner");
    expect((await a.updateIssue(12, { state: "closed" })).state).toBe("closed");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "GET", "PATCH"]);
  });

  it("errors: no token, 401, 403, rate limit (429, headers), 404, merge refused (405 / 409), 409 elsewhere, 422, network", async () => {
    const err = async (fn: () => Promise<unknown>): Promise<ForgeError> => {
      try {
        await fn();
      } catch (e) {
        return e as ForgeError;
      }
      throw new Error("no error");
    };
    const at = (status: number, headers: Record<string, string> = {}) => new GiteaAdapter(gtRepo, async () => "t", mock(() => ({ status, json: { message: "m" }, headers })).fetcher);
    const none = mock(() => ({ json: {} }));
    expect((await err(() => new GiteaAdapter(gtRepo, async () => null, none.fetcher).getPull(1))).code).toBe("no-token");
    expect(none.calls).toHaveLength(0);
    expect((await err(() => at(401).getPull(1))).code).toBe("unauthorized");
    expect((await err(() => at(403).getPull(1))).code).toBe("forbidden");
    const rl = await err(() => at(429, { "x-ratelimit-reset": String(Date.UTC(2026, 11, 25, 12) / 1000) }).getPull(1));
    expect([rl.code, rl.resetAt]).toEqual(["rate-limited", "2026-12-25T12:00:00.000Z"]);
    expect((await err(() => at(403, { "x-ratelimit-remaining": "0", "retry-after": "30" }).getPull(1))).code).toBe("rate-limited");
    expect((await err(() => at(404).getPull(1))).code).toBe("not-found");
    expect((await err(() => at(405).mergePull(1, { title: "m" }))).code).toBe("not-mergeable");
    expect((await err(() => at(409).mergePull(1, { title: "m" }))).code).toBe("not-mergeable");
    expect((await err(() => at(409).createPull({ head: "a", base: "b", title: "t", body: "" }))).code).toBe("invalid");
    expect((await err(() => at(422).createIssue({ title: "", body: "" }))).code).toBe("invalid");
    expect((await err(() => at(502).getPull(1))).code).toBe("failed");
    expect((await err(() => new GiteaAdapter(gtRepo, async () => "t", async () => Promise.reject(new TypeError("Failed to fetch"))).getPull(1))).code).toBe("network");
  });
});

// --- Engine mapping ------------------------------------------------------------------------------------------------------------

const all: Version[] = [];
function op(s: ProjectState, o: ProjectOp, a: Actor): ProjectState {
  const r = applyOp(s, o, a, all);
  for (const v of r.touched.versions ?? []) all.push(v);
  return r.state;
}
const get = (id: string) => all.find((v) => v.id === id);

async function proposed(): Promise<ProjectState> {
  let project = newProject("p1", "Rover", as("alice"));
  project = { ...project, members: [...project.members, { name: "carol", role: "contributor", since: day(0) }, { name: "dan", role: "contributor", since: day(0) }] };
  let s: ProjectState = { project, refs: {}, reservations: emptyReservations() };
  s = op(s, { type: "add-document", doc: { id: "d1", path: "parts/Bride.vpart", kind: "part", name: "Bride" } }, as("alice"));
  const obj = { format: "cadycam.object" as const, kind: "part", ext: ".vpart", files: { "document.json": { features: [] } } };
  const v1 = await newVersion({ docId: "d1", content: await contentHash(obj), parents: [], author: "alice", message: "", at: day(0), branch: MAIN, ext: ".vpart" });
  s = op(s, { type: "publish", version: v1 }, as("alice"));
  s = op(s, { type: "branch", docId: "d1", name: "fork/carol/plus-large", from: v1.id, fork: true }, as("carol", 1));
  const v2 = await newVersion({ docId: "d1", content: await contentHash({ ...obj, files: { "document.json": { features: [{ id: "f1" }] } } }), parents: [headOf(s.refs.d1!, "fork/carol/plus-large") ?? v1.id], author: "carol", message: "", at: day(1), branch: "fork/carol/plus-large", ext: ".vpart" });
  s = op(s, { type: "publish", version: v2 }, as("carol", 1));
  return op(s, { type: "branch-status", docId: "d1", name: "fork/carol/plus-large", status: "proposed", message: "Plus large\nDétails" }, as("carol", 2));
}

const pull = (n: number, state: ForgePull["state"], branch = "fork/carol/plus-large"): ForgePull => ({
  number: n,
  url: `https://github.com/acme/rover/pull/${n}`,
  state,
  title: "",
  body: `<!-- cadycam:proposal doc=d1 branch=${branch} -->`,
  head: prBranch("d1", branch),
  base: "main",
  author: "carol-gh",
  updatedAt: day(3),
});

describe("proposals ↔ pull requests", () => {
  it("draft of the PR: title from the message, link to the document, marker read back", async () => {
    const s = await proposed();
    const r = changeRequests(s.project, s.refs, get)[0]!;
    const head = prBranch("d1", r.branch);
    const d = pullDraft(r, { base: "main", head, link: docLink(repo, head, "parts/Bride.vpart.d") });
    expect(d.title).toBe("Bride: Plus large");
    expect(d.body).toContain("https://github.com/acme/rover/tree/cadycam-pr/d1/fork/carol/plus-large/parts/Bride.vpart.d");
    expect(proposalOfPull(d.body)).toEqual({ docId: "d1", branch: "fork/carol/plus-large" });
    expect(proposalOfPull("no marker")).toBeNull();
  });

  it("the PR number is stored on the proposal by the proposer or a manager only", async () => {
    const s = await proposed();
    const forge = { number: 7, url: "https://github.com/acme/rover/pull/7", state: "open" as const, branch: prBranch("d1", "fork/carol/plus-large") };
    const o: ProjectOp = { type: "proposal-forge", docId: "d1", name: "fork/carol/plus-large", forge };
    expect(code(() => applyOp(s, o, as("dan", 3), all))).toBe("forbidden");
    expect(code(() => applyOp(s, { ...o, forge: { ...forge, url: "javascript:x" } }, as("carol", 3), all))).toBe("bad-format");
    const t = op(s, o, as("carol", 3));
    expect(t.refs.d1!.branches["fork/carol/plus-large"]!.proposal!.forge).toEqual(forge);
    expect(code(() => applyOp(t, { ...o, forge: { ...forge, state: "merged" } }, as("alice", 3), all))).toBe("ok");
  });

  it("states read back: link, merged → accept, closed → reject, open PR not here → remote", async () => {
    const s = await proposed();
    const reqs = changeRequests(s.project, s.refs, get);
    expect(pullUpdates(reqs, [pull(7, "open")]).map((u) => u.action)).toEqual(["link"]);
    expect(pullUpdates(reqs, [pull(7, "merged")]).map((u) => u.action)).toEqual(["accept"]);
    expect(pullUpdates(reqs, [pull(7, "closed")]).map((u) => u.action)).toEqual(["reject"]);
    expect(pullUpdates(reqs, [pull(8, "open", "fork/dan/autre")]).map((u) => u.action)).toEqual(["remote"]);
    expect(pullUpdates(reqs, [{ ...pull(9, "open"), body: "made by hand" }])).toEqual([]);
    // Linked and up to date: nothing; an older closed PR of the same proposal is ignored.
    const t = op(s, { type: "proposal-forge", docId: "d1", name: "fork/carol/plus-large", forge: { number: 7, url: pull(7, "open").url, state: "open", branch: pull(7, "open").head } }, as("carol", 3));
    const reqs2 = changeRequests(t.project, t.refs, get);
    expect(pullUpdates(reqs2, [pull(7, "open"), pull(5, "closed")])).toEqual([]);
  });

  it("comment thread: local and PR comments, a comment posted from here shown once; only mine are posted", () => {
    const local: TeamComment[] = [
      { id: "c1", node: requestNode("d1", "b"), author: "alice", text: "Vu", created: day(1) },
      { id: "c2", node: requestNode("d1", "b"), author: "carol", text: "Merci", created: day(3) },
    ];
    const remote = [
      { id: "issue-1", author: "alice-gh", body: forgeCommentBody(local[0]!), at: day(1), url: "u1", kind: "conversation" as const },
      { id: "review-2", author: "rev", body: "Ce perçage ?", at: day(2), url: "u2", kind: "review" as const, path: "parts/Bride.vpart.d/features/f2.json" },
    ];
    const thread = mergeThread(local, remote);
    expect(thread.map((c) => [c.id, c.author, !!c.forge])).toEqual([
      ["c1", "alice", false],
      ["review-2", "rev", true],
      ["c2", "carol", false],
    ]);
    expect(commentsToPost(local, remote, "alice")).toEqual([]);
    expect(commentsToPost(local, remote, "carol").map((c) => c.id)).toEqual(["c2"]);
  });
});

describe("tasks ↔ issues", () => {
  const task = (extra: Partial<Task>): Task => ({
    format: 1,
    id: "t1",
    title: "Usiner",
    node: "d1",
    status: "todo",
    progress: 0,
    dependsOn: [],
    createdBy: "alice",
    created: day(0),
    updatedBy: "alice",
    updated: day(1),
    issue: 12,
    ...extra,
  });
  const issue = (extra: Partial<ForgeIssue>): ForgeIssue => ({ number: 12, url: "u", title: "Usiner", state: "open", assignees: [], updatedAt: day(2), ...extra });

  it("the side changed last wins for state and title; assignee from the mapped login", () => {
    expect(issueActions([task({})], new Map([[12, issue({ state: "closed", title: "Usiner la bride" })]]))).toEqual([{ kind: "task", task: "t1", patch: { status: "done", title: "Usiner la bride" } }]);
    expect(issueActions([task({ status: "done", progress: 100, updated: day(3) })], new Map([[12, issue({})]]))).toEqual([{ kind: "issue", issue: 12, patch: { state: "closed" } }]);
    expect(issueActions([task({ assignee: "carol" })], new Map([[12, issue({})]]), { carol: "carol-gh" })).toEqual([{ kind: "issue", issue: 12, patch: { assignees: ["carol-gh"] } }]);
    expect(issueActions([task({ issue: undefined })], new Map())).toEqual([]);
  });

  it("the issue number is kept on the task", async () => {
    let s = await proposed();
    s = op(s, { type: "task", task: { id: "t9", title: "Usiner", node: "d1" } }, as("alice", 1));
    s = op(s, { type: "task-update", id: "t9", patch: { issue: 12 } }, as("alice", 1));
    expect(s.team!.tasks.t9!.issue).toBe(12);
    expect(code(() => applyOp(s, { type: "task-update", id: "t9", patch: { issue: -1 } }, as("alice", 1), all))).toBe("bad-format");
    s = op(s, { type: "task-update", id: "t9", patch: { issue: null } }, as("alice", 1));
    expect(s.team!.tasks.t9!.issue).toBeUndefined();
  });
});
