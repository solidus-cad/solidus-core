import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AI tools of the project (src/ai-tools.ts) over a fake store: each tool in its nominal case and refused, with a
 * `code` and a `next`. The store itself is covered by the e2e (e2e/mcp-tools.spec.ts runs the tools in the browser).
 */

const h = vi.hoisted(() => {
  const told = { messages: [] as string[], errors: [] as string[] };
  const doc = { id: "d1", name: "Bride", path: "Bride.vpart", kind: "part" };
  const v1 = { id: "v1aaaaaaaaaa", docId: "d1", branch: "main", author: "Alice", at: "2026-12-26T10:00:00Z", message: "v1", parents: [], content: "h1" };
  const s = {
    project: null as null | { id: string; name: string; documents: (typeof doc)[]; members: { name: string; role: string }[]; settings: { reservationDays: number } },
    user: "Alice",
    manager: true,
    online: false,
    signedIn: true,
    active: "tab1",
    branches: [] as { name: string; head: string | null; fork: boolean; status: string; createdBy: string }[],
    requests: [] as Record<string, unknown>[],
    tasks: [] as Record<string, unknown>[],
    pages: [] as Record<string, unknown>[],
    offline: false,
    community: [] as Record<string, unknown>[],
    communityArgs: [] as unknown[],
    next: { ok: true as unknown, messages: [] as string[], errors: [] as string[] },
  };
  /** The result of the next store command: its value, then what it told. */
  const command = (name: string) =>
    vi.fn(async (..._a: unknown[]) => {
      told.messages.push(...s.next.messages);
      told.errors.push(...s.next.errors);
      calls.push(name);
      return s.next.ok;
    });
  const calls: string[] = [];
  return { told, doc, v1, s, command, calls };
});

vi.mock("@app/docfiles/fs.ts", () => ({ docAtPath: () => "tab1", docFs: { kind: "folder" } }));
vi.mock("@app/docfiles/documents.ts", () => ({ kindOf: (id: string) => (id === "tab2" || id === "tab1" ? "part" : null), nameOf: (id: string) => ({ tab1: "Bride", tab2: "Axe" })[id] ?? id }));
vi.mock("@app/workspace.ts", () => ({ ws: { entries: [{ id: "tab1" }, { id: "tab2" }] } }));
vi.mock("../src/ui/DiscussionView.tsx", () => ({
  pages: () => h.s.pages,
  createPage: h.command("createPage"),
  savePage: h.command("savePage"),
  vote: h.command("vote"),
}));
// Wiki of a document: one page in memory, its revisions' texts by hash.
const w = vi.hoisted(() => ({ page: null as null | { text: string; updated: string; updatedBy: string; history: { by: string; at: string; size: number; rev?: string; restored?: string }[] }, texts: {} as Record<string, string>, saved: [] as unknown[][] }));
vi.mock("../src/ui/wiki.ts", () => ({
  wikiPage: () => w.page,
  saveWiki: vi.fn(async (_doc: string, text: string, restored?: string) => {
    w.saved.push([text, restored]);
    const rev = `r${Object.keys(w.texts).length}`;
    w.texts[rev] = text;
    const e = { by: "Alice", at: `2026-12-26T1${w.saved.length}:00:00Z`, size: text.length, rev, ...(restored ? { restored } : {}) };
    w.page = { text, updated: e.at, updatedBy: "Alice", history: [...(w.page?.history ?? []), e] };
    return true;
  }),
  textOfRevision: async (rev: string) => w.texts[rev] ?? null,
  docProps: async () => ({ number: "P0001", kind: "part", author: "Alice", added: "2026-12-26", material: "Acier S235", mass: 0.25, version: "v1" }),
}));
vi.mock("../src/ui/team-store.ts", () => ({
  tasks: () => h.s.tasks,
  team: () => ({ tasks: {}, threads: {}, votes: {}, closings: {}, pages: {}, progress: {} }),
  createTask: h.command("createTask"),
  updateTask: h.command("updateTask"),
  addComment: h.command("addComment"),
}));
vi.mock("../src/ui/store.ts", () => {
  const { s, doc, v1, command, told } = h;
  return {
    withMessages: async (fn: () => Promise<unknown>) => {
      told.messages = [];
      told.errors = [];
      const value = await fn();
      return { value, messages: [...told.messages], errors: [...told.errors] };
    },
    project: () => s.project,
    backend: () => (s.project ? { info: s.online ? { me: { role: s.manager ? "owner" : "contributor" }, visibility: "private" } : undefined } : null),
    currentUser: () => s.user,
    canDecide: () => s.manager,
    isOnline: () => s.online,
    signedIn: () => s.signedIn,
    syncState: () => ({ at: 1, error: null }),
    invitations: () => [],
    editedDoc: () => s.active,
    linkOf: (id: string) => (id === "tab1" && s.project ? { doc, branch: "main", snapshot: null } : id === "copy" && s.project ? { doc, branch: "fork/alice/trou", snapshot: null } : null),
    docStatus: () => ({ state: "free" }),
    headVersion: () => v1,
    historyOf: () => [v1],
    branchesOf: () => s.branches,
    refsOf: () => ({ branches: Object.fromEntries(s.branches.map((b) => [b.name, b])) }),
    unpublished: () => false,
    requests: () => s.requests,
    nowIso: () => "2026-12-26T12:00:00Z",
    fullPath: (p: string) => p,
    listProjectsOnline: async () => [{ id: "p9", name: "Robot", role: "owner", documents: 3 }],
    projectApi: () => ({ url: s.offline ? "" : "http://server.test", token: () => "t" }),
    receivedInvitations: async () => [{ id: "i1", projectId: "p9", projectName: "Robot", role: "contributor", invitedBy: "Alice", createdAt: "" }],
    storageProjectFolders: async () => [],
    openProjectDoc: command("openProjectDoc"),
    openBranch: command("openBranch"),
    openOnline: command("openOnline"),
    openProjectAt: command("openProjectAt"),
    createProject: command("createProject"),
    acceptAndOpen: command("acceptAndOpen"),
    joinCurrent: command("joinCurrent"),
    addDocument: command("addDocument"),
    addOpenDocuments: command("addOpenDocuments"),
    publishVersion: command("publishVersion"),
    reserveDoc: command("reserveDoc"),
    releaseDoc: command("releaseDoc"),
    createBranch: command("createBranch"),
    forkDocument: command("forkDocument"),
    forkCurrent: command("forkCurrent"),
    pull: command("pull"),
    refresh: command("refresh"),
    reloadIfChanged: async () => {
      h.calls.push("reloadIfChanged");
      return false;
    },
    addDocumentAt: vi.fn(async (rel: string) => {
      h.calls.push(`addDocumentAt:${rel}`);
      if (rel.includes("..")) {
        h.told.messages.push("Le document doit être enregistré dans le dossier du projet");
        h.told.errors.push("outside");
        return null;
      }
      return { id: `id-${rel}`, name: rel.replace(/\.[^.]+$/, ""), kind: rel.endsWith(".vasm") ? "assembly" : "part", path: rel };
    }),
    proposeBranch: command("proposeBranch"),
    acceptRequest: command("acceptRequest"),
    rejectRequest: command("rejectRequest"),
    voteRequest: command("voteRequest"),
    projectsFolder: async (name: string) => `/docs/cadycam/Projets/${name}`,
    tallyOfRequest: (r: { author: string; votes?: Record<string, { vote: "up" | "down"; at: string }> }) => {
      const up = Object.entries(r.votes ?? {}).filter(([w, v]) => w !== r.author && v.vote === "up").map(([w]) => w);
      return { rule: "vote", up, down: [], needed: 2, ready: up.length >= 2 };
    },
  };
});

vi.mock("../src/ui/server-backend.ts", () => ({
  listCommunity: async (_api: unknown, opts: unknown) => {
    h.s.communityArgs.push(opts);
    if (h.s.community === null) throw new Error("down");
    return h.s.community;
  },
}));

// Reports and bans (lot 11): the moderation store, its answers set by each test.
const md = vi.hoisted(() => ({
  info: { canModerate: false, banned: null as unknown, openReports: 0, hidden: { comments: [], pages: [], authors: [] } },
  result: { ok: true, value: true } as Record<string, unknown>,
  calls: [] as unknown[][],
  bans: [{ userId: "u-bob", name: "Bob", reason: "Spam", until: null, active: true, hideContent: false, byRank: 3, by: "Alice", createdAt: "", canLift: true }],
}));
vi.mock("../src/ui/moderation.ts", () => {
  const rec =
    (name: string, value?: unknown) =>
    async (...args: unknown[]) => {
      md.calls.push([name, ...args]);
      return md.result.ok ? { ok: true, value: value ?? md.result.value } : md.result;
    };
  return {
    moderation: () => md.info,
    panel: () => ({ bans: md.bans }),
    userIdOf: (name: string) => (name === "Bob" ? "u-bob" : undefined),
    sendReport: rec("sendReport", { alreadyReported: false, hidden: false }),
    loadModeration: rec("loadModeration", { reports: [{ id: "r1", kind: "comment", target: "c1", targetName: "Bob", reason: "spam", details: "", excerpt: "Buy", openReportsOnTarget: 2, createdAt: "" }], bans: md.bans, hidden: [], log: [] }),
    banMember: rec("banMember"),
    unbanMember: rec("unbanMember"),
    setContentHidden: rec("setContentHidden"),
    resolveReport: rec("resolveReport"),
  };
});

// Badges of the documents (lot 12): the badge store over a small in-memory state.
const bd = vi.hoisted(() => ({
  docs: {} as Record<string, { state: { id: string; by: string; at: string } | null; marks: { id: string; by: string; at: string }[] }>,
  defs: [] as { id: string; name: string; color: string }[],
  calls: [] as unknown[][],
  canSet: true,
  canDefine: true,
}));
vi.mock("../src/ui/badges-store.ts", () => {
  const STATES = ["todo", "draft", "doing", "review", "done"];
  const view = (docId: string) => bd.docs[docId] ?? { state: null, marks: [] };
  const LABELS: Record<string, string> = { "check-dims": "Cote à vérifier", done: "Terminé", draft: "Ébauche", simplified: "Représentation simplifiée" };
  return {
    badgesOf: view,
    badgeDefs: () => bd.defs,
    badgeLabel: (id: string) => LABELS[id] ?? bd.defs.find((d) => d.id === id)?.name ?? id,
    badgeLog: () => [{ badge: "check-dims", on: true, by: "Bob", at: "2026-12-27T10:00:00Z" }],
    canSetBadges: () => bd.canSet,
    canDefineBadges: () => bd.canDefine,
    countsByBadge: () => {
      const out: Record<string, number> = { none: 0 };
      for (const d of [h.doc]) {
        const v = view(d.id);
        if (!v.state) out.none!++;
        for (const id of [...(v.state ? [v.state.id] : []), ...v.marks.map((m) => m.id)]) out[id] = (out[id] ?? 0) + 1;
      }
      return out;
    },
    applyBadges: async (docId: string, change: { add?: string[]; remove?: string[] }) => {
      bd.calls.push(["applyBadges", docId, change]);
      if (!h.s.next.ok) return false;
      const v = { ...view(docId), marks: [...view(docId).marks] };
      for (const id of change.add ?? []) {
        if (STATES.includes(id)) v.state = { id, by: h.s.user, at: "2026-12-27T12:00:00Z" };
        else if (!v.marks.some((m) => m.id === id)) v.marks.push({ id, by: h.s.user, at: "2026-12-27T12:00:00Z" });
      }
      for (const id of change.remove ?? []) {
        if (v.state?.id === id) v.state = null;
        v.marks = v.marks.filter((m) => m.id !== id);
      }
      bd.docs[docId] = v;
      return true;
    },
    createBadgeDef: async (name: string, color: string) => {
      bd.calls.push(["createBadgeDef", name, color]);
      bd.defs.push({ id: `c-${name.toLowerCase()}`, name, color });
      return true;
    },
    deleteBadgeDef: async (id: string) => {
      bd.calls.push(["deleteBadgeDef", id]);
      bd.defs = bd.defs.filter((d) => d.id !== id);
      return true;
    },
  };
});

const { projectAiTools } = await import("../src/ai-tools.ts");

async function call(name: string, args: Record<string, unknown> = {}) {
  const tool = projectAiTools.find((t) => t.spec.name === name)!;
  const r = await tool.run(args);
  const raw = (r.content[0] as { text: string }).text;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    body = { raw };
  }
  return { error: !!r.isError, body };
}

const next = (ok: unknown, messages: string[] = [], errors: string[] = []) => Object.assign(h.s.next, { ok, messages, errors });

beforeEach(() => {
  Object.assign(h.s, {
    project: { id: "p1", name: "Robot", documents: [h.doc], members: [{ name: "Alice", role: "owner" }, { name: "Bob", role: "contributor" }], settings: { reservationDays: 7 } },
    user: "Alice",
    manager: true,
    online: false,
    signedIn: true,
    active: "tab1",
    branches: [{ name: "main", head: "v1aaaaaaaaaa", fork: false, status: "active", createdBy: "Alice" }],
    requests: [],
    tasks: [],
    pages: [],
    offline: false,
    community: [],
    communityArgs: [],
  });
  next(true);
  h.calls.length = 0;
});

describe("project AI tools", () => {
  it("every tool has an English description, an object schema and a unique project_ name", () => {
    const names = projectAiTools.map((t) => t.spec.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining(["project_status", "project_open", "project_join", "project_fork", "project_add_document", "project_sync", "project_propose", "project_requests", "project_review", "project_tasks", "project_discussion", "project_wiki", "project_moderation", "project_badges"]),
    );
    for (const t of projectAiTools) {
      expect(t.spec.name).toMatch(/^project_[a-z_]+$/);
      expect(t.spec.input_schema.type).toBe("object");
      expect(t.spec.description).not.toMatch(/[éèàç«»]/);
      for (const r of t.spec.input_schema.required ?? []) expect(t.spec.input_schema.properties).toHaveProperty(r);
    }
  });

  it("no project: code no-project and what to call next, for every tool", async () => {
    h.s.project = null;
    for (const t of projectAiTools) {
      // Tools that need no open project.
      if (t.spec.name === "project_open" || t.spec.name === "project_join" || t.spec.name === "project_community") continue;
      const r = await call(t.spec.name, { action: "list", decision: "accept", message: "x" });
      expect(r.error, t.spec.name).toBe(true);
      expect(r.body.code, t.spec.name).toBe("no-project");
      expect(String(r.body.next)).toContain("project_open");
    }
  });

  it("project_status: project, role, members, documents", async () => {
    const r = await call("project_status");
    expect(r.error).toBe(false);
    expect(r.body).toMatchObject({ project: "Robot", user: "Alice", canDecide: true, storage: "local-folder", pendingRequests: 0 });
    expect((r.body.documents as unknown[]).length).toBe(1);
    expect((await call("project_status", { document: "Nope" })).body).toMatchObject({ code: "unknown-document", documents: ["Bride"] });
  });

  it("project_open: choices without arguments, online id, document of the project, unknown branch", async () => {
    const choices = await call("project_open");
    expect(choices.body).toMatchObject({ code: "choose", choices: { online: [{ id: "p9", name: "Robot" }] } });
    const r = await call("project_open", { id: "p9" });
    expect(r.error).toBe(false);
    expect(h.calls).toContain("openOnline");
    expect((await call("project_open", { document: "Bride" })).body).toMatchObject({ document: "Bride", branch: "main", opened: true });
    expect((await call("project_open", { document: "Bride", branch: "zzz" })).body).toMatchObject({ code: "unknown-branch" });
    next(false, ["Pas de projet ici"], ["no-project-here"]);
    expect((await call("project_open", { folder: "/tmp/x" })).body).toMatchObject({ code: "no-project-here", error: "Pas de projet ici" });
  });

  it("project_open create: refused signed out (sign-in), the store not called; an existing folder still opens", async () => {
    h.s.signedIn = false;
    const before = h.calls.filter((c) => c === "createProject").length;
    expect((await call("project_open", { create: "Robot" })).body).toMatchObject({ code: "sign-in" });
    expect(h.calls.filter((c) => c === "createProject").length).toBe(before);
    next(true);
    await call("project_open", { folder: "/tmp/robot" });
    expect(h.calls).toContain("openProjectAt");
  });

  it("project_join: invitation by project name, signed out refused", async () => {
    h.s.project = null;
    next(true);
    const r = await call("project_join", { invitation: "robot" });
    expect(h.calls).toContain("acceptAndOpen");
    expect(r.error).toBe(true); // the fake store opened nothing
    h.s.project = { id: "p9", name: "Robot", documents: [h.doc], members: [], settings: { reservationDays: 7 } };
    expect((await call("project_join", { invitation: "i1" })).body).toMatchObject({ joined: "Robot" });
    expect((await call("project_join")).body).toMatchObject({ code: "choose", invitations: [{ id: "i1" }] });
    h.s.signedIn = false;
    expect((await call("project_join", { id: "p9" })).body).toMatchObject({ code: "sign-in" });
  });

  it("project_status: reads project.json again first, documents paged and filtered (a project of 1 032 documents)", async () => {
    const docs = Array.from({ length: 1032 }, (_, i) => ({ ...h.doc, id: `d${i}`, name: `R4-P${String(i).padStart(4, "0")}`, path: `R4-P${i}.vpart` }));
    h.s.project!.documents = docs;
    const r = await call("project_status");
    expect(h.calls).toContain("reloadIfChanged");
    expect(r.body).toMatchObject({ documentCount: 1032, offset: 0, nextOffset: 100 });
    expect((r.body.documents as unknown[]).length).toBe(100);
    const last = await call("project_status", { offset: 1000, limit: 50, names: true });
    expect((last.body.documents as unknown[]).length).toBe(32);
    expect(last.body.nextOffset).toBeUndefined();
    expect((last.body.documents as Record<string, unknown>[])[0]).toEqual({ name: "R4-P1000", id: "d1000", kind: "part", path: "R4-P1000.vpart" });
    const q = await call("project_status", { query: "P0007" });
    expect(q.body).toMatchObject({ matching: 1, documentCount: 1032 });
    expect(JSON.stringify(r.body).length).toBeLessThan(60_000);
  });

  it("project_reload: reads the project again, documents before and after", async () => {
    const r = await call("project_reload");
    expect(r.error).toBe(false);
    expect(h.calls).toContain("refresh");
    expect(r.body).toMatchObject({ project: "Robot", documents: 1, before: 1 });
    h.s.online = true;
    await call("project_reload");
    expect(h.calls).toContain("pull");
  });

  it("project_add_document: files by path relative to the project root, outside refused", async () => {
    const r = await call("project_add_document", { path: ["P12/Moyeu.vpart", "R4.vasm", "../x.vpart"] });
    expect(r.error).toBe(false);
    expect(r.body).toMatchObject({
      added: [
        { name: "P12/Moyeu", kind: "part", path: "P12/Moyeu.vpart" },
        { kind: "assembly", path: "R4.vasm" },
      ],
      refused: [{ path: "../x.vpart", code: "outside" }],
    });
    const one = await call("project_add_document", { path: "../../etc/passwd" });
    expect(one.error).toBe(true);
  });

  it("project_add_document: an open tab, an unknown one", async () => {
    next({ ...h.doc, id: "d2", name: "Axe", path: "Axe.vpart" });
    expect((await call("project_add_document", { document: "Axe" })).body).toMatchObject({ added: { name: "Axe" } });
    expect((await call("project_add_document", { document: "Nope" })).body).toMatchObject({ code: "not-open", open: ["Bride", "Axe"] });
  });

  it("project_publish_version: published, nothing new, stale refused or kept as a proposal, read-only", async () => {
    next(h.v1);
    expect((await call("project_publish_version", { message: "v1" })).body).toMatchObject({ published: { id: "v1aaaaa" } });
    next(null, ["Rien de nouveau"]);
    expect((await call("project_publish_version", { message: "v2" })).body).toMatchObject({ code: "nothing-new" });
    next(null, ["Une version plus récente existe"], ["stale"]);
    const stale = await call("project_publish_version", { message: "v2" });
    expect(stale.body).toMatchObject({ code: "stale" });
    expect(String(stale.body.next)).toContain("on_stale");
    next(null, ["Gardée comme proposition"], ["stale"]);
    expect((await call("project_publish_version", { message: "v2", on_stale: "propose" })).body).toMatchObject({ stale: true, handled: "propose" });
  });

  it("project_reserve: reserved, refused while someone else holds it", async () => {
    expect((await call("project_reserve", { document: "Bride", message: "mine" })).error).toBe(false);
    next(false, ["Bob s'en occupe"], ["reserved"]);
    const r = await call("project_reserve", { document: "Bride" });
    expect(r.body).toMatchObject({ code: "reserved" });
    expect(String(r.body.next)).toContain("project_fork");
  });

  it("project_branch: switch to an unknown branch refused instead of creating it", async () => {
    expect((await call("project_branch", { switch: true, name: "zzz" })).body).toMatchObject({ code: "unknown-branch", branches: ["main"] });
    expect(h.calls).not.toContain("openBranch");
  });

  it("project_fork: copy opened; whole project only online", async () => {
    next("copy");
    expect((await call("project_fork", { document: "Bride", message: "trou" })).body).toMatchObject({ copy: "fork/alice/trou", opened: true });
    expect((await call("project_fork", { whole_project: true })).body).toMatchObject({ code: "not-online" });
  });

  it("project_sync: local folder read again, online pull failure told", async () => {
    expect((await call("project_sync")).body).toMatchObject({ storage: "local", synced: true });
    h.s.online = true;
    next(false, ["Synchronisation impossible"], ["offline"]);
    expect((await call("project_sync")).body).toMatchObject({ code: "offline" });
  });

  it("project_propose: the open copy, message required, no copy refused", async () => {
    h.s.branches.push({ name: "fork/alice/trou", head: "v2", fork: true, status: "active", createdBy: "Alice" });
    h.s.active = "copy";
    expect((await call("project_propose", { message: "" })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_propose", { message: "Trou Ø8" })).body).toMatchObject({ proposed: { branch: "fork/alice/trou" } });
    h.s.active = "tab1";
    h.s.branches = h.s.branches.filter((b) => !b.fork);
    expect((await call("project_propose", { message: "x" })).body).toMatchObject({ code: "no-copy" });
    h.s.branches.push({ name: "fork/alice/trou", head: "v2", fork: true, status: "active", createdBy: "Alice" });
    next(false, ["Rien à proposer"], ["nothing-to-propose"]);
    expect((await call("project_propose", { message: "x" })).body).toMatchObject({ code: "nothing-to-propose" });
  });

  it("project_requests and project_review: accepted by a manager, refused to a contributor, main moved", async () => {
    const req = { docId: "d1", docName: "Bride", branch: "fork/bob/trou", state: "pending", author: "Bob", message: "Trou", at: "", head: "v2", proposal: null, mainMoved: false };
    h.s.requests = [req];
    expect((await call("project_requests")).body).toMatchObject({ canDecide: true, requests: [{ branch: "fork/bob/trou", author: "Bob" }] });
    expect((await call("project_review", { document: "Bride", decision: "accept" })).body).toMatchObject({ accepted: { branch: "fork/bob/trou" } });
    expect((await call("project_review", { document: "Bride", decision: "reject" })).body).toMatchObject({ code: "bad-format" });
    h.s.requests = [{ ...req, mainMoved: true }];
    expect((await call("project_review", { document: "Bride", decision: "accept" })).body).toMatchObject({ code: "main-moved" });
    h.s.manager = false;
    h.s.user = "Bob";
    const r = await call("project_review", { document: "Bride", decision: "accept", force: true });
    expect(r.body).toMatchObject({ code: "not-allowed", managers: ["Alice"] });
    expect(h.calls).toEqual(["acceptRequest"]);
  });

  it("project_vote: up, withdraw, the author refused, a vote among several requests needs the branch; votes in project_requests", async () => {
    h.s.manager = true;
    h.s.user = "Alice";
    const req = { docId: "d1", docName: "Bride", branch: "fork/bob/trou", state: "pending", author: "Bob", message: "Trou", at: "", head: "v2", proposal: null, mainMoved: false, votes: { Carol: { vote: "up", at: "", comment: "oui" } } };
    h.s.requests = [req];
    expect((await call("project_requests")).body).toMatchObject({ requests: [{ votes: { rule: "vote", up: ["Carol"], needed: 2, ready: false, comments: [{ by: "Carol", comment: "oui" }] } }] });
    expect((await call("project_vote", { document: "Bride", vote: "up", comment: "ok" })).body).toMatchObject({ voted: "up", request: { branch: "fork/bob/trou" } });
    expect((await call("project_vote", { document: "Bride", vote: "none" })).body).toMatchObject({ voted: "none" });
    expect((await call("project_vote", { document: "Bride", vote: "maybe" })).body).toMatchObject({ code: "bad-format" });
    h.s.requests = [req, { ...req, branch: "fork/carol/x", author: "Carol" }];
    expect((await call("project_vote", { document: "Bride", vote: "up" })).body).toMatchObject({ code: "not-proposed", pending: ["fork/bob/trou", "fork/carol/x"] });
    h.s.user = "Bob";
    expect((await call("project_vote", { document: "Bride", branch: "fork/bob/trou", vote: "up" })).body).toMatchObject({ code: "not-allowed" });
    expect(h.calls.filter((c) => c === "voteRequest")).toHaveLength(2);
  });

  it("project_tasks: list, create, update progress, comment, unknown task, bad status", async () => {
    const task = { id: "t1", title: "Perçages", node: "d1", status: "todo", progress: 0, dependsOn: [] };
    h.s.tasks = [task];
    expect((await call("project_tasks", { action: "list" })).body).toMatchObject({ tasks: [{ id: "t1", document: "Bride" }] });
    next("t1");
    expect((await call("project_tasks", { action: "create", title: "Perçages", document: "Bride" })).body).toMatchObject({ created: { id: "t1" } });
    next(true);
    expect((await call("project_tasks", { action: "update", task: "t1", progress: 50 })).error).toBe(false);
    expect((await call("project_tasks", { action: "comment", task: "t1", text: "OK" })).body).toMatchObject({ commented: "t1" });
    expect((await call("project_tasks", { action: "update", task: "t9", progress: 5 })).body).toMatchObject({ code: "unknown-task" });
    expect((await call("project_tasks", { action: "update", task: "t1", status: "late" })).body).toMatchObject({ code: "bad-format" });
  });

  it("project_discussion: read a page with its poll, vote, unknown option and page refused", async () => {
    const text = "# Choix\n\n```poll\nid: matiere\nquestion: Matière ?\noptions:\n- Alu\n- Acier\n```\n";
    h.s.pages = [{ id: "p1", title: "Choix", path: "discussion/choix.md", author: "Alice", created: "", updatedBy: "Alice", updated: "", text }];
    const read = await call("project_discussion", { action: "read", page: "Choix" });
    expect(read.body).toMatchObject({ id: "p1", polls: [{ id: "matiere", options: ["Alu", "Acier"] }] });
    expect((await call("project_discussion", { action: "vote", page: "p1", poll: "matiere", choices: ["Alu"] })).body).toMatchObject({ voted: ["Alu"] });
    expect((await call("project_discussion", { action: "vote", page: "p1", poll: "matiere", choices: ["Bois"] })).body).toMatchObject({ code: "bad-format", options: ["Alu", "Acier"] });
    expect((await call("project_discussion", { action: "read", page: "Nope" })).body).toMatchObject({ code: "unknown-page" });
    expect((await call("project_discussion", { action: "write", page: "p1", text: "# Choix\n" })).error).toBe(false);
  });

  it("project_wiki: read an empty page with its properties, write, history, restore; unknown revision refused", async () => {
    w.page = null;
    w.texts = {};
    w.saved = [];
    expect((await call("project_wiki", { action: "read", document: "Bride" })).body).toMatchObject({ document: { id: "d1", name: "Bride" }, properties: { number: "P0001", material: "Acier S235", massKg: 0.25 }, text: "", empty: true });
    expect((await call("project_wiki", { action: "write", document: "Bride", text: "## Role\nv1" })).body).toMatchObject({ saved: "Bride", revisions: 1 });
    await call("project_wiki", { action: "write", text: "## Role\nv2" });
    const hist = (await call("project_wiki", { action: "history" })).body as { revisions: { index: number; by: string }[] };
    expect(hist.revisions.map((r) => r.index)).toEqual([0, 1]);
    expect((await call("project_wiki", { action: "restore", revision: 0 })).body).toMatchObject({ restored: { index: 0 }, revisions: 3 });
    expect(w.saved.at(-1)).toEqual(["## Role\nv1", "2026-12-26T11:00:00Z"]);
    expect((await call("project_wiki", { action: "read" })).body).toMatchObject({ text: "## Role\nv1", revisions: 3 });
    expect((await call("project_wiki", { action: "restore", revision: 9 })).body).toMatchObject({ code: "unknown-revision", next: expect.any(String) });
    expect((await call("project_wiki", { action: "write" })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_wiki", { action: "read", document: "Nope" })).body).toMatchObject({ code: "unknown-document" });
  });

  it("project_community: official projects by default, every public one with all, membership; server down or absent refused", async () => {
    h.s.community = [
      { id: "p9", name: "Gear reducer", description: "d", official: true, owner: "cadycam Projects", members: 3, openRequests: 1, tasks: 4, openTasks: 3, progress: 25, documents: 16, createdAt: "", updatedAt: "2026-12-26", thumbnail: null },
      { id: "p8", name: "Pump", description: "", official: true, owner: "cadycam Projects", members: 1, openRequests: 0, tasks: 3, openTasks: 3, progress: 0, documents: 3, createdAt: "", updatedAt: "2026-12-26", thumbnail: null },
    ];
    const r = await call("project_community");
    expect(r.error).toBe(false);
    expect(r.body.projects).toEqual([expect.objectContaining({ id: "p9", member: true, openRequests: 1, progress: 25 }), expect.objectContaining({ id: "p8", member: false })]);
    expect(h.s.communityArgs.at(-1)).toMatchObject({ official: true });
    await call("project_community", { all: true, query: "pump" });
    expect(h.s.communityArgs.at(-1)).toMatchObject({ official: false, q: "pump" });
    h.s.community = null as never;
    expect((await call("project_community")).body).toMatchObject({ code: "offline" });
    h.s.offline = true;
    expect((await call("project_community")).body).toMatchObject({ code: "offline" });
  });
  it("project_moderation: report by anyone, managers list / ban / unban / hide, a refusal gives code and next", async () => {
    md.calls.length = 0;
    expect((await call("project_moderation", { action: "status" })).body).toMatchObject({ code: "not-online" });
    h.s.online = true;
    Object.assign(md.info, { canModerate: false, banned: null });
    md.result = { ok: true, value: true };
    expect((await call("project_moderation", { action: "status" })).body).toMatchObject({ canModerate: false, banned: null });
    expect((await call("project_moderation", { action: "report", kind: "member", target: "Bob", reason: "spam" })).body).toMatchObject({ reported: { kind: "member", target: "Bob", reason: "spam" } });
    expect(md.calls.at(-1)).toEqual(["sendReport", { kind: "member", key: "Bob", label: "Bob" }, "spam", ""]);
    // Bad shapes: reason, kind, other without words, missing target.
    expect((await call("project_moderation", { action: "report", kind: "member", target: "Bob", reason: "ugly" })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_moderation", { action: "report", kind: "thing", target: "Bob", reason: "spam" })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_moderation", { action: "report", kind: "comment", target: "c1", reason: "other" })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_moderation", { action: "report", kind: "comment", reason: "spam" })).body).toMatchObject({ code: "bad-format" });
    // A change request named as by the other tools.
    h.s.requests = [{ docId: "d1", branch: "fork/bob/x", docName: "Bride", state: "pending", author: "Bob", message: "m" }];
    await call("project_moderation", { action: "report", kind: "request", target: "d1/fork/bob/x", reason: "spam" });
    expect(md.calls.at(-1)![1]).toMatchObject({ kind: "request", key: "d1:fork/bob/x" });
    // Not a manager: the rest is refused.
    expect((await call("project_moderation", { action: "list" })).body).toMatchObject({ code: "forbidden", next: expect.any(String) });
    md.info.canModerate = true;
    expect((await call("project_moderation", { action: "list" })).body).toMatchObject({ reports: [{ id: "r1", author: "Bob", reports: 2 }], banned: [{ name: "Bob" }] });
    expect((await call("project_moderation", { action: "ban", member: "Bob", reason: "Spam", days: 7, hideContent: true })).body).toMatchObject({ banned: "Bob", until: "7 days", hideContent: true });
    expect(md.calls.at(-1)).toEqual(["banMember", { name: "Bob", userId: "u-bob" }, "Spam", 7, true]);
    expect((await call("project_moderation", { action: "ban", member: "Bob" })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_moderation", { action: "ban", member: "Bob", reason: "x", days: 0 })).body).toMatchObject({ code: "bad-format" });
    expect((await call("project_moderation", { action: "unban", member: "Bob" })).body).toMatchObject({ unbanned: "Bob" });
    expect(md.calls.at(-1)).toEqual(["unbanMember", "u-bob", "Bob"]);
    expect((await call("project_moderation", { action: "hide", kind: "comment", target: "c1" })).body).toMatchObject({ hidden: { kind: "comment", target: "c1" } });
    expect((await call("project_moderation", { action: "dismiss", report: "r1" })).body).toMatchObject({ dismissed: "r1" });
    // The server's refusal: its code, its message, what to do next.
    md.result = { ok: false, code: "forbidden", message: "Seul le propriétaire du projet bannit un administrateur" };
    expect((await call("project_moderation", { action: "ban", member: "Dave", reason: "x" })).body).toMatchObject({ code: "forbidden", error: "Seul le propriétaire du projet bannit un administrateur", next: expect.any(String) });
    md.result = { ok: false, code: "banned", message: "Vous êtes banni de ce projet" };
    md.info.canModerate = false;
    expect((await call("project_moderation", { action: "report", kind: "member", target: "Alice", reason: "abuse" })).body).toMatchObject({ code: "banned", next: expect.any(String) });
    md.result = { ok: true, value: true };
  });

  it("project_badges: set by id or name, one state at most, filter, list with who and when, remove; project badges for the managers; project_status carries the badges", async () => {
    Object.assign(bd, { docs: {}, defs: [], calls: [], canSet: true, canDefine: true });
    h.s.user = "Bob";
    // Bob (contributor) sets « Cote à vérifier » by its French name, and a state by its English name.
    expect((await call("project_badges", { action: "set", document: "Bride", badges: ["Cote à vérifier", "Draft"] })).body).toMatchObject({
      document: "Bride",
      state: { id: "draft", by: "Bob" },
      marks: [{ id: "check-dims", name: "Cote à vérifier", by: "Bob" }],
    });
    expect(bd.calls.at(-1)).toEqual(["applyBadges", "d1", { add: ["check-dims", "draft"] }]);
    // Two states at once: refused before any operation.
    const n = bd.calls.length;
    expect((await call("project_badges", { action: "set", badges: ["done", "draft"] })).body).toMatchObject({ code: "bad-format" });
    expect(bd.calls.length).toBe(n);
    expect((await call("project_badges", { action: "set", badges: ["shiny"] })).body).toMatchObject({ code: "unknown-badge", next: expect.any(String) });
    expect((await call("project_badges", { action: "set" })).body).toMatchObject({ code: "bad-format" });
    // Filter and list.
    expect((await call("project_badges", { action: "filter", badge: "check-dims" })).body).toMatchObject({ badge: "Cote à vérifier", documents: [{ name: "Bride" }] });
    expect((await call("project_badges", { action: "filter", badge: "done" })).body).toMatchObject({ documents: [] });
    expect((await call("project_badges", { action: "filter", badge: "nope" })).body).toMatchObject({ code: "unknown-badge" });
    const list = (await call("project_badges", { action: "list" })).body as { badges: { id: string; documents: number }[]; documents: unknown[]; canEdit: boolean };
    expect(list.badges.find((b) => b.id === "check-dims")?.documents).toBe(1);
    expect(list.documents).toHaveLength(1);
    expect(list.canEdit).toBe(true);
    expect((await call("project_badges", { action: "list", document: "Bride" })).body).toMatchObject({ document: "Bride", log: [{ badge: "check-dims", by: "Bob" }] });
    // project_status gives the badges of each document.
    expect(((await call("project_status")).body.documents as unknown[])[0]).toMatchObject({ badges: { state: { id: "draft" }, marks: [{ id: "check-dims", by: "Bob" }] } });
    // Alice moves it to Done (the state replaces the draft) and removes the marker.
    h.s.user = "Alice";
    await call("project_badges", { action: "set", document: "Bride", badges: "Terminé" });
    expect((await call("project_badges", { action: "remove", document: "Bride", badges: ["check-dims"] })).body).toMatchObject({ state: { id: "done", by: "Alice" }, marks: [] });
    // Not a member (or banned): refused.
    bd.canSet = false;
    expect((await call("project_badges", { action: "set", badges: ["help"] })).body).toMatchObject({ code: "forbidden", next: expect.any(String) });
    // Project badges: managers only.
    expect((await call("project_badges", { action: "define", name: "Peinture", color: "#ff0000" })).body).toMatchObject({ defined: { id: "c-peinture", name: "Peinture", color: "#ff0000" } });
    expect((await call("project_badges", { action: "undefine", badge: "Peinture" })).body).toMatchObject({ deleted: "c-peinture" });
    expect((await call("project_badges", { action: "undefine", badge: "done" })).body).toMatchObject({ code: "unknown-badge" });
    bd.canDefine = false;
    expect((await call("project_badges", { action: "define", name: "X" })).body).toMatchObject({ code: "forbidden" });
    expect((await call("project_badges", { action: "dance" })).body).toMatchObject({ code: "bad-format" });
  });
});
