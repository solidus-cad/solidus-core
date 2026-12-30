import { describe, expect, it } from "vitest";
import {
  applyOp,
  canUpdate,
  changeRequests,
  contentHash,
  emptyReservations,
  headOf,
  MAIN,
  mergeBase,
  mergeContent,
  mergeIssues,
  mergeVersion,
  newProject,
  newVersion,
  ProjectError,
  updateVersion,
  votedOnEarlier,
  type Actor,
  type ContentObject,
  type ProjectOp,
  type ProjectState,
  type Version,
} from "../src/engine/index.ts";

const day = (n: number) => new Date(Date.UTC(2026, 11, 1 + n, 9)).toISOString();
const as = (user: string, n = 0): Actor => ({ user, now: day(n) });

type F = { id: string; type: string; name?: string; params?: Record<string, unknown> };
const part = (features: F[], parameters: { name: string; expr: string }[] = [], extra: Record<string, unknown> = {}): ContentObject => ({
  format: "cadycam.object",
  kind: "part",
  ext: ".vpart",
  files: { "document.json": { format: "cad.part", id: "d1", name: "Bride", features, parameters, rollback: features.length, ...extra } },
});
const doc = (c: ContentObject) => c.files["document.json"] as { features: F[]; parameters: { name: string; expr: string }[]; rollback: number; name: string };
const ids = (c: ContentObject) => doc(c).features.map((f) => f.id);

const box: F = { id: "f1", type: "box", name: "Bloc", params: { width: "40" } };
const hole: F = { id: "f2", type: "hole", name: "Perçage", params: { d: "6" } };

describe("mergeContent: parts", () => {
  it("features added on each side are both taken, the official ones first; the rollback bar stays at the end", () => {
    const base = part([box]);
    const ours = part([box, { id: "a", type: "fillet", name: "Congé" }]);
    const theirs = part([box, { id: "b", type: "chamfer", name: "Chanfrein" }]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(ids(r.content)).toEqual(["f1", "a", "b"]);
    expect(doc(r.content).rollback).toBe(3);
  });

  it("an addition in the middle of the proposal keeps its place", () => {
    const base = part([box, hole]);
    const ours = part([box, hole, { id: "a", type: "fillet" }]);
    const theirs = part([box, { id: "b", type: "shell" }, hole]);
    expect(ids(mergeContent(base, ours, theirs).content)).toEqual(["f1", "b", "f2", "a"]);
  });

  it("disjoint changes of two features, a deletion on one side: taken", () => {
    const base = part([box, hole]);
    const ours = part([{ ...box, params: { width: "50" } }, hole]);
    const theirs = part([box]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(doc(r.content).features).toEqual([{ ...box, params: { width: "50" } }]);
    expect(doc(r.content).rollback).toBe(1);
  });

  it("the same feature changed differently on both sides: a conflict, settled by a choice", () => {
    const base = part([box]);
    const ours = part([{ ...box, params: { width: "50" } }]);
    const theirs = part([{ ...box, params: { width: "60" } }]);
    const r = mergeContent(base, ours, theirs);
    expect(r.unresolved).toBe(1);
    expect(r.conflicts).toEqual([{ key: "document.json/features/f1", file: "document.json", kind: "feature", id: "f1", label: "Bloc", reason: "both-changed" }]);
    // Without a choice the official side is kept.
    expect(doc(r.content).features[0]!.params).toEqual({ width: "50" });
    const t = mergeContent(base, ours, theirs, { "document.json/features/f1": "theirs" });
    expect(t.unresolved).toBe(0);
    expect(doc(t.content).features[0]!.params).toEqual({ width: "60" });
  });

  it("the same change on both sides is no conflict", () => {
    const changed = part([{ ...box, params: { width: "50" } }]);
    expect(mergeContent(part([box]), changed, structuredClone(changed)).conflicts).toEqual([]);
  });

  it("deleted on one side, changed on the other: a conflict each way; the choice brings the feature back or drops it", () => {
    const base = part([box, hole]);
    const changedHole = { ...hole, params: { d: "8" } };
    const a = mergeContent(base, part([box]), part([box, changedHole]));
    expect(a.conflicts.map((c) => [c.id, c.reason])).toEqual([["f2", "deleted-ours"]]);
    expect(ids(a.content)).toEqual(["f1"]);
    expect(ids(mergeContent(base, part([box]), part([box, changedHole]), { "document.json/features/f2": "theirs" }).content)).toEqual(["f1", "f2"]);
    const b = mergeContent(base, part([box, changedHole]), part([box]));
    expect(b.conflicts.map((c) => [c.id, c.reason])).toEqual([["f2", "deleted-theirs"]]);
    expect(ids(mergeContent(base, part([box, changedHole]), part([box]), { "document.json/features/f2": "theirs" }).content)).toEqual(["f1"]);
  });

  it("parameters by name: disjoint ones merged, the same one changed on both sides in conflict", () => {
    const base = part([box], [{ name: "L", expr: "40" }]);
    const ours = part([box], [{ name: "L", expr: "50" }, { name: "H", expr: "10" }]);
    const theirs = part([box], [{ name: "L", expr: "40" }, { name: "E", expr: "3" }]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(doc(r.content).parameters).toEqual([{ name: "L", expr: "50" }, { name: "H", expr: "10" }, { name: "E", expr: "3" }]);
    const c = mergeContent(base, ours, part([box], [{ name: "L", expr: "60" }]));
    expect(c.conflicts.map((x) => [x.kind, x.id])).toEqual([["parameter", "L"]]);
  });

  it("other fields merged key by key: a rename on one side and a material on the other; two renames conflict", () => {
    const base = part([box]);
    const r = mergeContent(base, part([box], [], { name: "Bride 2" }), part([box], [], { material: { name: "Acier" } }));
    expect(r.conflicts).toEqual([]);
    expect(doc(r.content).name).toBe("Bride 2");
    expect((r.content.files["document.json"] as { material: unknown }).material).toEqual({ name: "Acier" });
    const c = mergeContent(base, part([box], [], { name: "A" }), part([box], [], { name: "B" }));
    expect(c.conflicts.map((x) => [x.kind, x.key])).toEqual([["field", "document.json/name"]]);
  });

  it("a rollback bar moved on one side stays where it was put", () => {
    const base = part([box, hole]);
    const ours = part([box, hole], [], { rollback: 1 });
    const theirs = part([box, hole, { id: "b", type: "shell" }]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(doc(r.content).rollback).toBe(1);
  });
});

describe("mergeContent: assemblies and files", () => {
  const asm = (components: unknown[], mates: unknown[], refs: unknown[] = []): ContentObject => ({
    format: "cadycam.object",
    kind: "assembly",
    ext: ".vasm",
    files: { "assembly.json": { format: "cad.assembly", id: "a1", name: "Rover", components, mates, groups: [] }, "references.json": { references: refs } },
  });
  const c1 = { id: "c1", partId: "p1", name: "Châssis", transform: [0, 0, 0] };
  const c2 = { id: "c2", partId: "p2", name: "Roue", transform: [10, 0, 0] };

  it("components and mates added on each side are both taken, with their references", () => {
    const base = asm([c1], []);
    const ours = asm([c1, c2], [{ id: "m1", type: "concentric", a: "c1", b: "c2" }], [{ id: "p2", path: "roue.vpart" }]);
    const theirs = asm([c1, { id: "c3", partId: "p3", name: "Moteur" }], [{ id: "m2", type: "coincident", a: "c1", b: "c3" }], [{ id: "p3", path: "moteur.vpart" }]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    const a = r.content.files["assembly.json"] as { components: { id: string }[]; mates: { id: string }[] };
    expect(a.components.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(a.mates.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect((r.content.files["references.json"] as { references: { id: string }[] }).references.map((x) => x.id)).toEqual(["p2", "p3"]);
  });

  it("a component moved on both sides, a mate deleted on one side and changed on the other: conflicts by kind", () => {
    const m = { id: "m1", type: "distance", a: "c1", b: "c2", value: 5 };
    const base = asm([c1, c2], [m]);
    const ours = asm([c1, { ...c2, transform: [20, 0, 0] }], []);
    const theirs = asm([c1, { ...c2, transform: [30, 0, 0] }], [{ ...m, value: 8 }]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts.map((c) => [c.kind, c.id, c.label, c.reason])).toEqual([
      ["component", "c2", "Roue", "both-changed"],
      ["mate", "m1", "distance (m1)", "deleted-ours"],
    ]);
  });

  it("whole files: changed on one side taken, added on one side taken, an unkeyed value changed on both sides in conflict", () => {
    const base: ContentObject = { format: "cadycam.object", kind: "part", ext: ".vpart", files: { "a.json": { v: 1 }, "list.json": [1, 2] } };
    const ours: ContentObject = { ...base, files: { "a.json": { v: 2 }, "list.json": [1, 2, 3] } };
    const theirs: ContentObject = { ...base, files: { "a.json": { v: 1 }, "list.json": [0, 1, 2], "b.json": { w: 1 } } };
    const r = mergeContent(base, ours, theirs);
    expect(r.content.files["a.json"]).toEqual({ v: 2 });
    expect(r.content.files["b.json"]).toEqual({ w: 1 });
    expect(r.conflicts.map((c) => [c.kind, c.key])).toEqual([["file", "list.json"]]);
  });

  it("no common ancestor: what both sides hold the same is kept, differences conflict", () => {
    const r = mergeContent(null, part([box]), part([box, hole]));
    expect(ids(r.content)).toEqual(["f1", "f2"]);
    expect(r.conflicts).toEqual([]);
    expect(mergeContent(null, part([box], [], { name: "A" }), part([box], [], { name: "B" })).conflicts.map((c) => c.key)).toEqual(["document.json/name"]);
  });
});

describe("update of a proposal whose official version moved", () => {
  function state(): ProjectState {
    let project = newProject("p1", "Rover", as("alice"));
    project = { ...project, members: [...project.members, { name: "bob", role: "contributor", since: day(0) }, { name: "carol", role: "contributor", since: day(0) }, { name: "dan", role: "contributor", since: day(0) }] };
    return { project, refs: {}, reservations: emptyReservations() };
  }
  const all: Version[] = [];
  const get = (id: string) => all.find((v) => v.id === id);
  const op = (s: ProjectState, o: ProjectOp, a: Actor) => {
    const r = applyOp(s, o, a, all);
    for (const v of r.touched.versions ?? []) all.push(v);
    return r.state;
  };
  const objects = new Map<string, ContentObject>();
  async function pub(s: ProjectState, branch: string, obj: ContentObject, a: Actor): Promise<ProjectState> {
    const h = headOf(s.refs.d1!, branch);
    const hash = await contentHash(obj);
    objects.set(hash, obj);
    const v = await newVersion({ docId: "d1", content: hash, parents: h ? [h] : [], author: a.user, message: "", at: a.now, branch, ext: ".vpart" });
    return op(s, { type: "publish", version: v }, a);
  }
  const content = (versionId: string) => objects.get(get(versionId)!.content)!;

  it("A accepted, B updated with the merge then accepted normally: main has both features; votes kept, marked as earlier", async () => {
    let s = op(state(), { type: "add-document", doc: { id: "d1", path: "Bride.vpart", kind: "part", name: "Bride" } }, as("alice"));
    s = await pub(s, MAIN, part([box]), as("alice"));
    s = op(s, { type: "branch", docId: "d1", name: "fork/bob/a", fork: true }, as("bob", 1));
    s = op(s, { type: "branch", docId: "d1", name: "fork/carol/b", fork: true }, as("carol", 1));
    s = await pub(s, "fork/bob/a", part([box, { id: "a", type: "fillet", name: "Congé" }]), as("bob", 1));
    s = await pub(s, "fork/carol/b", part([box, { id: "b", type: "chamfer", name: "Chanfrein" }]), as("carol", 1));
    s = op(s, { type: "branch-status", docId: "d1", name: "fork/bob/a", status: "proposed" }, as("bob", 1));
    s = op(s, { type: "branch-status", docId: "d1", name: "fork/carol/b", status: "proposed" }, as("carol", 1));
    s = op(s, { type: "request-vote", docId: "d1", name: "fork/carol/b", vote: "up", comment: "bien" }, as("dan", 2));
    expect(s.refs.d1!.branches["fork/carol/b"]!.proposal!.votes!.dan!.head).toBe(headOf(s.refs.d1!, "fork/carol/b"));

    // A accepted: main moves; B now needs an update.
    const va = (await mergeVersion(s.refs.d1!, "fork/bob/a", get, "alice", day(3), "A"))!;
    s = op(s, { type: "accept", docId: "d1", name: "fork/bob/a", version: va }, as("alice", 3));
    let crB = changeRequests(s.project, s.refs, get).find((r) => r.branch === "fork/carol/b")!;
    expect(crB.mainMoved).toBe(true);
    expect(crB.earlierVotes).toEqual([]);
    const vb = (await mergeVersion(s.refs.d1!, "fork/carol/b", get, "alice", day(3), "B"))!;
    expect(() => applyOp(s, { type: "accept", docId: "d1", name: "fork/carol/b", version: vb }, as("alice", 3), all)).toThrow(ProjectError);

    // Merge: base = where B started, ours = main, theirs = B.
    const main = headOf(s.refs.d1!, MAIN)!;
    const head = headOf(s.refs.d1!, "fork/carol/b")!;
    const baseId = mergeBase(get, main, head)!;
    expect(baseId).toBe(get(head)!.parents[0]);
    const merged = mergeContent(content(baseId), content(main), content(head));
    expect(merged.unresolved).toBe(0);
    const hash = await contentHash(merged.content);
    objects.set(hash, merged.content);
    // Published on B by a manager (or its author), parents [head of B, main].
    const up = (await updateVersion(s.refs.d1!, "fork/carol/b", hash, get, "alice", day(4), "update"))!;
    expect(up.parents).toEqual([head, main]);
    expect(up.branch).toBe("fork/carol/b");
    s = op(s, { type: "publish", version: up }, as("alice", 4));
    crB = changeRequests(s.project, s.refs, get).find((r) => r.branch === "fork/carol/b")!;
    expect(crB.mainMoved).toBe(false);
    expect(crB.votes.dan?.vote).toBe("up");
    expect(crB.earlierVotes).toEqual(["dan"]);

    // Normal accept: main has both features.
    const vb2 = (await mergeVersion(s.refs.d1!, "fork/carol/b", get, "alice", day(5), "B"))!;
    s = op(s, { type: "accept", docId: "d1", name: "fork/carol/b", version: vb2 }, as("alice", 5));
    expect(ids(content(headOf(s.refs.d1!, MAIN)!))).toEqual(["f1", "a", "b"]);
  });

  it("votes without a head: earlier when older than the head version", async () => {
    const v = await newVersion({ docId: "d1", content: "x", parents: [], author: "a", message: "", at: day(5), branch: "b", ext: ".vpart" });
    const g = (id: string) => (id === v.id ? v : undefined);
    expect(votedOnEarlier({ x: { vote: "up", at: day(4) }, y: { vote: "down", at: day(6) }, z: { vote: "up", at: day(1), head: v.id } }, v.id, g)).toEqual(["x"]);
  });
});

describe("who updates, what the merge breaks", () => {
  it("the author or a manager, on a pending request whose official version moved", () => {
    const r = { state: "pending" as const, mainMoved: true, head: "h", author: "carol" };
    expect(canUpdate(r, "carol", false)).toBe(true);
    expect(canUpdate(r, "alice", true)).toBe(true);
    expect(canUpdate(r, "dan", false)).toBe(false);
    expect(canUpdate({ ...r, mainMoved: false }, "carol", false)).toBe(false);
    expect(canUpdate({ ...r, state: "accepted" }, "alice", true)).toBe(false);
  });

  it("a mate kept on an occurrence the other side removed is reported; problems a side already had are not", () => {
    const asm = (components: unknown[], mates: unknown[]): ContentObject => ({ format: "cadycam.object", kind: "assembly", ext: ".vasm", files: { "assembly.json": { format: "cad.assembly", id: "a1", name: "R", components, mates, groups: [] } } });
    const c1 = { id: "c1", partId: "p1" };
    const c2 = { id: "c2", partId: "p2" };
    const m = { id: "m1", type: "coincident", a: { component: "c1" }, b: { component: "c2" } };
    const base = asm([c1, c2], []);
    const ours = asm([c1], []);
    const theirs = asm([c1, c2], [m]);
    const r = mergeContent(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    const issues = mergeIssues(ours, theirs, r.content);
    expect(issues.length).toBeGreaterThan(0);
    expect(mergeIssues(ours, theirs, theirs)).toEqual([]);
  });
});
