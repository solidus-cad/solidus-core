import { describe, expect, it } from "vitest";
import {
  applyOp,
  changeRequests,
  contentHash,
  diffContent,
  emptyReservations,
  formatDocName,
  headOf,
  MAIN,
  mergeVersion,
  mixedVersions,
  namedPath,
  newProject,
  newVersion,
  ProjectError,
  readProject,
  renumberDuplicates,
  type Actor,
  type ContentObject,
  type ProjectOp,
  type ProjectState,
  tallyOf,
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
const part = (width: number, params: Record<string, number> = {}): ContentObject => ({
  format: "cadycam.object",
  kind: "part",
  ext: ".vpart",
  files: { "document.json": { features: [{ id: "f1", type: "box", width }, { id: "f2", type: "hole" }], parameters: params } },
});

function base(): ProjectState {
  let project = newProject("p1", "Rover", as("alice"));
  project = { ...project, members: [...project.members, { name: "bob", role: "maintainer", since: day(0) }, { name: "carol", role: "contributor", since: day(0) }] };
  return { project, refs: {}, reservations: emptyReservations() };
}

const all: Version[] = [];
function op(s: ProjectState, o: ProjectOp, a: Actor): ProjectState {
  const r = applyOp(s, o, a, all);
  for (const v of r.touched.versions ?? []) all.push(v);
  return r.state;
}
async function pub(s: ProjectState, docId: string, branch: string, obj: ContentObject, a: Actor): Promise<[ProjectState, Version]> {
  const h = headOf(s.refs[docId]!, branch);
  const v = await newVersion({ docId, content: await contentHash(obj), parents: h ? [h] : [], author: a.user, message: "", at: a.now, branch, ext: ".vpart" });
  return [op(s, { type: "publish", version: v }, a), v];
}
const get = (id: string) => all.find((v) => v.id === id);

describe("roles", () => {
  it("maintainer (admin) changes settings, a contributor does not; only the owner changes roles", () => {
    const s = base();
    expect(code(() => applyOp(s, { type: "settings", patch: { reservationDays: 3 } }, as("bob")))).toBe("ok");
    expect(code(() => applyOp(s, { type: "settings", patch: { reservationDays: 3 } }, as("carol")))).toBe("forbidden");
    expect(code(() => applyOp(s, { type: "member", name: "carol", role: "maintainer" }, as("bob")))).toBe("forbidden");
    expect(code(() => applyOp(s, { type: "member", name: "alice", role: "contributor" }, as("bob")))).toBe("forbidden");
    const t = applyOp(s, { type: "member", name: "carol", role: "maintainer" }, as("alice")).state;
    expect(t.project.members.find((m) => m.name === "carol")!.role).toBe("maintainer");
    // The last owner stays owner.
    expect(code(() => applyOp(s, { type: "member", name: "alice", role: "maintainer" }, as("alice")))).toBe("forbidden");
  });
  it("reads an \"admin\" role as maintainer", () => {
    const p = readProject({ ...base().project, members: [{ name: "x", role: "admin", since: "" }] });
    expect(p.members[0]!.role).toBe("maintainer");
  });
});

describe("change requests", () => {
  async function setup() {
    let s = base();
    s = op(s, { type: "add-document", doc: { id: "d1", path: "parts/Bride.vpart", kind: "part", name: "Bride" } }, as("alice"));
    const [s1, v1] = await pub(s, "d1", MAIN, part(10), as("alice"));
    s = op(s1, { type: "branch", docId: "d1", name: "fork/carol/plus-large", from: v1.id, fork: true }, as("carol", 1));
    s = op(s, { type: "take", docId: "d1", task: "t1", title: "Élargir" }, as("carol", 1));
    const [s2, v2] = await pub(s, "d1", "fork/carol/plus-large", part(12, { L: 5 }), as("carol", 1));
    s = op(s2, { type: "branch-status", docId: "d1", name: "fork/carol/plus-large", status: "proposed", message: "Plus large" }, as("carol", 2));
    return { s, v1, v2 };
  }

  it("a contributor proposes with a message, cannot accept (even her own), the owner accepts", async () => {
    const { s, v1, v2 } = await setup();
    expect(s.team!.tasks.t1!.status).toBe("review");
    const list = changeRequests(s.project, s.refs, get);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ state: "pending", author: "carol", message: "Plus large", docName: "Bride", mainMoved: false });
    const mv = (await mergeVersion(s.refs.d1!, "fork/carol/plus-large", get, "carol", day(3), "Accepted"))!;
    expect(code(() => applyOp(s, { type: "accept", docId: "d1", name: "fork/carol/plus-large", version: mv }, as("carol", 3), all))).toBe("forbidden");
    const ma = (await mergeVersion(s.refs.d1!, "fork/carol/plus-large", get, "alice", day(3), "Accepted"))!;
    expect(ma.parents).toEqual([v1.id, v2.id]);
    const t = op(s, { type: "accept", docId: "d1", name: "fork/carol/plus-large", version: ma }, as("alice", 3));
    expect(headOf(t.refs.d1!, MAIN)).toBe(ma.id);
    expect(t.refs.d1!.branches["fork/carol/plus-large"]!.status).toBe("merged");
    expect(t.refs.d1!.branches["fork/carol/plus-large"]!.proposal).toMatchObject({ decidedBy: "alice", merge: ma.id });
    expect(t.team!.tasks.t1!.status).toBe("done");
    expect(changeRequests(t.project, t.refs, get)[0]!.state).toBe("accepted");
    // Not twice.
    expect(code(() => applyOp(t, { type: "accept", docId: "d1", name: "fork/carol/plus-large", version: ma }, as("alice", 3), all))).toBe("not-proposed");
  });

  it("members vote 👍 / 👎 once each (changed, withdrawn), never the author; votes are kept by the decision", async () => {
    const { s, v2 } = await setup();
    const n = "fork/carol/plus-large";
    expect(code(() => applyOp(s, { type: "request-vote", docId: "d1", name: n, vote: "up" }, as("carol", 2)))).toBe("forbidden");
    let t = op(s, { type: "request-vote", docId: "d1", name: n, vote: "down", comment: " trop large " }, as("bob", 2));
    t = op(t, { type: "request-vote", docId: "d1", name: n, vote: "up" }, as("bob", 3));
    t = op(t, { type: "request-vote", docId: "d1", name: n, vote: "up", comment: "ok" }, as("alice", 3));
    let r = changeRequests(t.project, t.refs, get)[0]!;
    const h = headOf(t.refs.d1!, n)!;
    expect(r.votes).toEqual({ bob: { vote: "up", at: day(3), head: h }, alice: { vote: "up", at: day(3), comment: "ok", head: h } });
    t = op(t, { type: "request-vote", docId: "d1", name: n, vote: null }, as("bob", 4));
    r = changeRequests(t.project, t.refs, get)[0]!;
    expect(Object.keys(r.votes)).toEqual(["alice"]);
    expect(code(() => applyOp(t, { type: "request-vote", docId: "d1", name: n, vote: "maybe" as "up" }, as("bob", 4)))).toBe("bad-format");
    expect(code(() => applyOp(t, { type: "request-vote", docId: "d1", name: "nope", vote: "up" }, as("bob", 4)))).toBe("unknown-branch");
    const ma = (await mergeVersion(t.refs.d1!, n, get, "alice", day(5), "Accepted"))!;
    const done = op(t, { type: "accept", docId: "d1", name: n, version: ma }, as("alice", 5));
    expect(done.refs.d1!.branches[n]!.proposal!.votes).toEqual({ alice: { vote: "up", at: day(3), comment: "ok", head: h } });
    expect(code(() => applyOp(done, { type: "request-vote", docId: "d1", name: n, vote: "up" }, as("bob", 6)))).toBe("not-proposed");
    expect(v2).toBeTruthy();
  });

  it("tallies the votes against the rule of the project (owner, review, vote) and keeps a preview", async () => {
    const { s } = await setup();
    const n = "fork/carol/plus-large";
    const votes = { alice: { vote: "up" as const, at: day(3) }, bob: { vote: "up" as const, at: day(3) }, carol: { vote: "up" as const, at: day(3) } };
    expect(tallyOf(s.project, { author: "carol", votes: {} })).toMatchObject({ rule: "owner", needed: 0, ready: true });
    const vote = { ...s.project, settings: { ...s.project.settings, decision: "vote" as const } };
    // alice + bob may vote (carol is the author): 2 of 2 needed.
    expect(tallyOf(vote, { author: "carol", votes: { alice: votes.alice } })).toMatchObject({ up: ["alice"], needed: 2, ready: false });
    expect(tallyOf(vote, { author: "carol", votes })).toMatchObject({ up: ["alice", "bob"], needed: 2, ready: true });
    const review = { ...s.project, settings: { ...s.project.settings, decision: "review" as const, reviewers: 1 } };
    expect(tallyOf(review, { author: "carol", votes: { alice: votes.alice } }).ready).toBe(true);
    expect(tallyOf(review, { author: "carol", votes: { alice: votes.alice, bob: { vote: "down", at: day(3) } } }).ready).toBe(false);
    const hash = "a".repeat(64);
    let t = op(s, { type: "branch", docId: "d1", name: "fork/carol/autre", from: headOf(s.refs.d1!, MAIN), fork: true }, as("carol", 3));
    expect(code(() => applyOp(t, { type: "branch-status", docId: "d1", name: "fork/carol/autre", status: "proposed", preview: "x" }, as("carol", 3)))).toBe("bad-format");
    t = op(t, { type: "branch-status", docId: "d1", name: "fork/carol/autre", status: "proposed", preview: hash }, as("carol", 3));
    expect(t.refs.d1!.branches["fork/carol/autre"]!.proposal!.preview).toBe(hash);
    expect(n).toBeTruthy();
  });

  it("refuses when main moved unless accepted anyway; the content must be the head of the branch", async () => {
    const { s: s0 } = await setup();
    const [s] = await pub(s0, "d1", MAIN, part(11), as("alice", 2));
    expect(changeRequests(s.project, s.refs, get)[0]!.mainMoved).toBe(true);
    const mv = (await mergeVersion(s.refs.d1!, "fork/carol/plus-large", get, "bob", day(3), ""))!;
    expect(code(() => applyOp(s, { type: "accept", docId: "d1", name: "fork/carol/plus-large", version: mv }, as("bob", 3), all))).toBe("main-moved");
    const bad = await newVersion({ ...mv, content: await contentHash(part(99)) });
    expect(code(() => applyOp(s, { type: "accept", docId: "d1", name: "fork/carol/plus-large", version: bad, force: true }, as("bob", 3), all))).toBe("bad-format");
    const t = op(s, { type: "accept", docId: "d1", name: "fork/carol/plus-large", version: mv, force: true }, as("bob", 3));
    expect(get(headOf(t.refs.d1!, MAIN)!)!.parents).toHaveLength(2);
  });

  it("a maintainer rejects with a reason: abandoned, the task back to doing; a contributor cannot reject", async () => {
    const { s } = await setup();
    expect(code(() => applyOp(s, { type: "reject", docId: "d1", name: "fork/carol/plus-large", reason: "non" }, as("carol", 3)))).toBe("forbidden");
    const t = applyOp(s, { type: "reject", docId: "d1", name: "fork/carol/plus-large", reason: "Trop lourd" }, as("bob", 3)).state;
    expect(t.refs.d1!.branches["fork/carol/plus-large"]!.status).toBe("abandoned");
    expect(t.refs.d1!.branches["fork/carol/plus-large"]!.proposal!.reason).toBe("Trop lourd");
    expect(t.team!.tasks.t1!.status).toBe("doing");
    expect(changeRequests(t.project, t.refs, get)[0]!.state).toBe("rejected");
  });

  it("a contributor cannot mark her branch merged by hand", async () => {
    const { s } = await setup();
    expect(code(() => applyOp(s, { type: "branch-status", docId: "d1", name: "fork/carol/plus-large", status: "merged" }, as("carol", 3)))).toBe("forbidden");
  });

  it("summarizes what changed by id and parameter", () => {
    expect(diffContent(part(10), part(12, { L: 5 }))).toEqual({ added: [], removed: [], changed: ["box (f1)"], params: ["L — → 5"] });
    expect(diffContent(part(10, { L: 5 }), part(10, { L: 6 })).params).toEqual(["L 5 → 6"]);
    const cyl = (r: string): ContentObject => ({ format: "cadycam.object", kind: "part", ext: ".vpart", files: { "document.json": { features: [{ id: "f1", type: "cylinder", name: "Bride", params: { radius: r, height: "10" } }] } } });
    expect(diffContent(cyl("30"), cyl("40")).changed).toEqual(["Bride (radius 30 → 40)"]);
  });
});

describe("automatic naming", () => {
  const naming = { enabled: true, template: "{projet}-{type}{n:4}-{nom}", prefixes: { part: "P", assembly: "A", drawing: "D" }, renameFile: true };
  it("only a manager sets the naming; numbers are given at creation, by type, stable", () => {
    let s = base();
    expect(code(() => applyOp(s, { type: "settings", patch: { naming } }, as("carol")))).toBe("forbidden");
    s = applyOp(s, { type: "settings", patch: { naming } }, as("bob")).state;
    s = applyOp(s, { type: "add-document", doc: { id: "a", path: "Bride.vpart", kind: "part", name: "Bride" } }, as("carol")).state;
    s = applyOp(s, { type: "add-document", doc: { id: "b", path: "Rover.vasm", kind: "assembly", name: "Rover" } }, as("carol")).state;
    s = applyOp(s, { type: "add-document", doc: { id: "c", path: "Axe.vpart", kind: "part", name: "Axe" } }, as("carol")).state;
    const doc = (id: string) => s.project.documents.find((d) => d.id === id)!;
    expect(doc("a").number!.code).toBe("P0001");
    expect(doc("b").number!.code).toBe("A0001");
    expect(doc("c").number!.code).toBe("P0002");
    expect(s.project.counters).toEqual({ P: 2, A: 1 });
    expect(formatDocName(s.project, doc("c"))).toBe("ROVER-P0002-Axe");
    expect(namedPath(s.project, { ...doc("c"), path: "parts/Axe.vpart" })).toBe("parts/ROVER-P0002-Axe.vpart");
    // Rename keeps the number.
    s = applyOp(s, { type: "move-document", docId: "c", path: "parts/ROVER-P0002-Axe.vpart" }, as("carol")).state;
    expect(doc("c").number!.code).toBe("P0002");
  });
  it("a PLM part number is reused, no second number", () => {
    let s = applyOp(base(), { type: "settings", patch: { naming } }, as("alice")).state;
    s = applyOp(s, { type: "add-document", doc: { id: "a", path: "Bride.vpart", kind: "part", name: "Bride" }, plmNumber: "P-000042" }, as("alice")).state;
    expect(s.project.documents[0]!.number).toMatchObject({ code: "P-000042", source: "plm" });
    expect(s.project.counters).toBeUndefined();
    expect(formatDocName(s.project, s.project.documents[0]!)).toBe("ROVER-P-000042-Bride");
  });
  it("after a git merge, the unpublished duplicate is renumbered", () => {
    let s = applyOp(base(), { type: "settings", patch: { naming } }, as("alice")).state;
    s = applyOp(s, { type: "add-document", doc: { id: "a", path: "A.vpart", kind: "part", name: "A" } }, as("alice")).state;
    // The other member added "b" from the same state: same number, merged by git.
    const other = applyOp({ ...s, project: { ...s.project, documents: [], counters: {} } }, { type: "add-document", doc: { id: "b", path: "B.vpart", kind: "part", name: "B" } }, as("carol", 1)).state;
    const merged = { ...s.project, documents: [...s.project.documents, ...other.project.documents] };
    expect(merged.documents.map((d) => d.number!.code)).toEqual(["P0001", "P0001"]);
    const { project, renumbered } = renumberDuplicates(merged, (id) => id === "a");
    expect(renumbered).toEqual(["b"]);
    expect(project.documents.map((d) => d.number!.code)).toEqual(["P0001", "P0002"]);
    expect(project.counters!.P).toBe(2);
  });
  it("naming off: no number", () => {
    const s = applyOp(base(), { type: "add-document", doc: { id: "a", path: "A.vpart", kind: "part", name: "A" } }, as("alice")).state;
    expect(s.project.documents[0]!.number).toBeUndefined();
  });
});

describe("mixed versions in a product", () => {
  it("warns when a part is frozen on two versions under the same top assembly", () => {
    const w = mixedVersions({
      nodes: [],
      edges: [
        { from: "doc:top", to: "doc:sub1", kind: "occurrence", count: 1 },
        { from: "doc:top", to: "doc:sub2", kind: "occurrence", count: 1 },
        { from: "doc:sub1", to: "doc:vis", kind: "occurrence", count: 4, frozen: "v1" },
        { from: "doc:sub2", to: "doc:vis", kind: "occurrence", count: 2, frozen: "v2" },
      ],
    });
    expect(w).toEqual([{ root: "top", docId: "vis", versions: ["v1", "v2"] }]);
  });
});

describe("project file", () => {
  it("keeps the naming counters when read again", () => {
    const p = readProject({ ...base().project, counters: { P: 4, A: 1 } });
    expect(p.counters).toEqual({ P: 4, A: 1 });
  });
});
