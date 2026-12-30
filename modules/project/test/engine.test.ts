import { describe, expect, it } from "vitest";
import {
  addDocument,
  branchList,
  canonicalJson,
  contentFiles,
  contentHash,
  createBranch,
  derivedDocId,
  docState,
  forkBranchName,
  headOf,
  history,
  isAncestor,
  makeContent,
  MAIN,
  moveDocument,
  newProject,
  newRefs,
  newVersion,
  occurrenceStatus,
  parseProjectPath,
  ProjectError,
  publishVersion,
  readProject,
  relativePath,
  releaseReservation,
  reservationInfo,
  reserve,
  emptyReservations,
  setBranchStatus,
  slug,
  snapshotFile,
  updateSettings,
  validBranchName,
  versionsBehind,
  workFile,
  type Actor,
  type ContentObject,
  type DocRefs,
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

const part = (width: number): ContentObject => ({ format: "cadycam.object", kind: "part", ext: ".vpart", files: { "document.json": { id: "P1", name: "Bride", features: [{ type: "box", width }] } } });

/** Publishes content on a branch of `refs`: the new refs, the version. */
async function publish(refs: DocRefs, obj: ContentObject, actor: Actor, branch = MAIN, message = ""): Promise<[DocRefs, Version]> {
  const v = await newVersion({ docId: refs.docId, content: await contentHash(obj), parents: headOf(refs, branch) ? [headOf(refs, branch)!] : [], author: actor.user, message, at: actor.now, branch, ext: obj.ext });
  return [publishVersion(refs, v), v];
}

describe("project", () => {
  it("refuses document paths outside the project folder (from git or from the server)", () => {
    const p = newProject("prj", "Robot", as("alice"));
    for (const bad of ["../x.vpart", "a/../../x.vpart", "/etc/x.vpart", "C:/x.vpart", ".cadycam/x.vpart", ".git/x.vpart", ""]) {
      expect(() => addDocument(p, { id: "P1", path: bad, kind: "part", name: "x" }, as("bob"))).toThrow(ProjectError);
      expect(() => readProject({ ...p, documents: [{ id: "P1", path: bad, kind: "part", name: "x" }] })).toThrow(ProjectError);
    }
    const q = addDocument(p, { id: "P1", path: "a/x.vpart", kind: "part", name: "x" }, as("bob"));
    expect(() => moveDocument(q, "P1", "..\\y.vpart")).toThrow(ProjectError);
    expect(moveDocument(q, "P1", "b/y.vpart").documents[0]!.path).toBe("b/y.vpart");
  });
  it("documents by id and path, members, settings", () => {
    let p = newProject("prj", "Robot", as("alice"));
    expect(p.members).toEqual([{ name: "alice", role: "owner", since: day(0) }]);
    expect(p.settings.reservationDays).toBe(7);
    p = addDocument(p, { id: "P1", path: "parts\\Bride.vpart", kind: "part", name: "Bride" }, as("bob"));
    expect(p.documents[0]!.path).toBe("parts/Bride.vpart");
    expect(p.members.map((m) => `${m.name}:${m.role}`)).toEqual(["alice:owner", "bob:contributor"]);
    expect(code(() => addDocument(p, { id: "P1", path: "x.vpart", kind: "part", name: "x" }, as("alice")))).toBe("duplicate-document");
    expect(code(() => addDocument(p, { id: "P2", path: "PARTS/bride.vpart", kind: "part", name: "x" }, as("alice")))).toBe("duplicate-path");
    expect(code(() => addDocument(p, { id: "a/b", path: "y.vpart", kind: "part", name: "y" }, as("alice")))).toBe("bad-format");
    expect(moveDocument(p, "P1", "Bride2.vpart", "Bride 2").documents[0]).toMatchObject({ path: "Bride2.vpart", name: "Bride 2" });
    expect(code(() => updateSettings(p, { reservationDays: 3 }, as("bob")))).toBe("forbidden");
    expect(updateSettings(p, { reservationDays: 3 }, as("alice")).settings.reservationDays).toBe(3);
    expect(readProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(code(() => readProject({ id: 1 }))).toBe("bad-format");
  });
});

describe("versions and content", () => {
  it("content hash ignores the order of keys; identical content is deduplicated, versions stay distinct", async () => {
    const a = part(10);
    const b: ContentObject = { files: { "document.json": { features: [{ width: 10, type: "box" }], name: "Bride", id: "P1" } }, ext: ".vpart", kind: "part", format: "cadycam.object" };
    expect(await contentHash(a)).toBe(await contentHash(b));
    expect(await contentHash(part(11))).not.toBe(await contentHash(a));
    let refs = newRefs("P1", as("alice"));
    let v1: Version, v2: Version;
    [refs, v1] = await publish(refs, a, as("alice"), MAIN, "v1");
    [refs, v2] = await publish(refs, b, as("alice", 1), MAIN, "same content");
    expect(v1.content).toBe(v2.content);
    expect(v1.id).not.toBe(v2.id);
    expect(v2.parents).toEqual([v1.id]);
    expect(headOf(refs)).toBe(v2.id);
    expect(canonicalJson({ b: 1, a: undefined, c: { y: 1, x: 2 } })).toBe('{"b":1,"c":{"x":2,"y":1}}');
  });

  it("publishing needs the head of the branch as parent (stale), closed branches take nothing", async () => {
    let refs = newRefs("P1", as("alice"));
    let v1: Version;
    [refs, v1] = await publish(refs, part(1), as("alice"));
    const stale = await newVersion({ docId: "P1", content: "x", parents: [], author: "bob", message: "", at: day(1), branch: MAIN, ext: ".vpart" });
    expect(code(() => publishVersion(refs, stale))).toBe("stale");
    const other = await newVersion({ docId: "P2", content: "x", parents: [v1.id], author: "bob", message: "", at: day(1), branch: MAIN, ext: ".vpart" });
    expect(code(() => publishVersion(refs, other))).toBe("unknown-document");
    refs = createBranch(refs, "essai", as("bob"));
    refs = setBranchStatus(refs, "essai", "abandoned");
    const late = await newVersion({ docId: "P1", content: "x", parents: [v1.id], author: "bob", message: "", at: day(1), branch: "essai", ext: ".vpart" });
    expect(code(() => publishVersion(refs, late))).toBe("closed-branch");
    expect(code(() => setBranchStatus(refs, MAIN, "proposed"))).toBe("bad-branch-name");
  });

  it("branches start from the head of main, keep their own line; history and ancestry", async () => {
    let refs = newRefs("P1", as("alice"));
    let v1: Version, v2: Version, b1: Version, b2: Version;
    [refs, v1] = await publish(refs, part(1), as("alice", 0));
    refs = createBranch(refs, "essai-allegement", as("alice", 1));
    expect(refs.branches["essai-allegement"]).toMatchObject({ head: v1.id, from: v1.id, fork: false, status: "active" });
    [refs, b1] = await publish(refs, part(2), as("alice", 2), "essai-allegement");
    [refs, v2] = await publish(refs, part(3), as("bob", 3));
    [refs, b2] = await publish(refs, part(4), as("alice", 4), "essai-allegement");
    expect(b1.parents).toEqual([v1.id]);
    expect(v2.parents).toEqual([v1.id]);
    const all = new Map([v1, v2, b1, b2].map((v) => [v.id, v]));
    const get = (id: string) => all.get(id);
    expect(history(get, [headOf(refs)]).map((v) => v.id)).toEqual([v2.id, v1.id]);
    expect(history(get, [headOf(refs, "essai-allegement")]).map((v) => v.id)).toEqual([b2.id, b1.id, v1.id]);
    expect(history(get, Object.values(refs.branches).map((b) => b.head))).toHaveLength(4);
    expect(isAncestor(get, v1.id, b2.id)).toBe(true);
    expect(isAncestor(get, v2.id, b2.id)).toBe(false);
    expect(versionsBehind(get, v1.id, v2.id)).toBe(1);
    expect(branchList(refs).map((b) => b.name)).toEqual([MAIN, "essai-allegement"]);
    expect(code(() => createBranch(refs, "essai-allegement", as("bob")))).toBe("duplicate-branch");
    expect(code(() => createBranch(refs, "a b", as("bob")))).toBe("bad-branch-name");
    expect(code(() => createBranch(refs, MAIN, as("bob")))).toBe("bad-branch-name");
  });

  it("forks: personal branch fork/<author>/<name>, proposable", async () => {
    expect(slug("Essai allègement n°2 !")).toBe("essai-allegement-n-2");
    const name = forkBranchName("Bérénice Dupont", "Plus léger");
    expect(name).toBe("fork/berenice-dupont/plus-leger");
    expect(validBranchName(name)).toBe(true);
    expect(validBranchName("fork/../x")).toBe(false);
    let refs = newRefs("P1", as("alice"));
    [refs] = await publish(refs, part(1), as("alice"));
    refs = createBranch(refs, name, as("Bérénice Dupont", 1));
    expect(refs.branches[name]!.fork).toBe(true);
    refs = setBranchStatus(refs, name, "proposed");
    expect(refs.branches[name]!.status).toBe("proposed");
    // A proposed branch still takes versions (answers to the review).
    const [after] = await publish(refs, part(2), as("Bérénice Dupont", 2), name);
    expect(headOf(after, name)).not.toBe(headOf(refs, name));
    expect(headOf(after)).toBe(headOf(refs));
  });
});

describe("reservations", () => {
  const p = newProject("prj", "Robot", as("alice"));

  it("reserve, refuse while active, update one's own, release by author or owner", () => {
    let res = emptyReservations();
    res = reserve(res, { docId: "P1", message: "Allègement du carter", due: day(5) }, as("bob", 0), { versions: [], days: 7 });
    expect(res.list[0]).toMatchObject({ docId: "P1", by: "bob", since: day(0), due: day(5) });
    expect(code(() => reserve(res, { docId: "P1", message: "moi aussi" }, as("carol", 1), { versions: [], days: 7 }))).toBe("reserved");
    res = reserve(res, { docId: "P1", message: "Allègement + perçages" }, as("bob", 2), { versions: [], days: 7 });
    expect(res.list).toHaveLength(1);
    expect(res.list[0]).toMatchObject({ message: "Allègement + perçages", since: day(0) });
    expect(code(() => releaseReservation(res, "P1", as("carol", 3), { project: p, versions: [] }))).toBe("forbidden");
    expect(releaseReservation(res, "P1", as("alice", 3), { project: p, versions: [] }).list).toEqual([]);
    expect(releaseReservation(res, "P1", as("bob", 3), { project: p, versions: [] }).list).toEqual([]);
    expect(code(() => releaseReservation(emptyReservations(), "P1", as("bob"), { project: p, versions: [] }))).toBe("not-reserved");
  });

  it("falls asleep after N days without a version of its author, a version keeps it awake", async () => {
    let res = emptyReservations();
    res = reserve(res, { docId: "P1", message: "" }, as("bob", 0), { versions: [], days: 7 });
    const r = res.list[0]!;
    expect(reservationInfo(r, [], day(5), 7)).toMatchObject({ state: "active", sinceDays: 5, idleDays: 5, reminder: false });
    expect(reservationInfo(r, [], day(6), 7)).toMatchObject({ state: "active", reminder: true });
    expect(reservationInfo(r, [], day(7), 7).state).toBe("dormant");
    expect(docState(res, "P1", [], day(8), 7).state).toBe("dormant");
    expect(docState(res, "P2", [], day(8), 7).state).toBe("free");
    // A version of bob on day 4 (any branch): idle since day 4.
    const v = await newVersion({ docId: "P1", content: "c", parents: [], author: "bob", message: "", at: day(4), branch: "fork/bob/x", ext: ".vpart" });
    const other = await newVersion({ docId: "P1", content: "c", parents: [], author: "carol", message: "", at: day(6), branch: MAIN, ext: ".vpart" });
    expect(reservationInfo(r, [v, other], day(8), 7)).toMatchObject({ state: "active", lastActivity: day(4), idleDays: 4, sinceDays: 8 });
    expect(reservationInfo(r, [v], day(11), 7).state).toBe("dormant");
    // Asleep: anyone may take it over or release it.
    const taken = reserve(res, { docId: "P1", message: "je reprends" }, as("carol", 9), { versions: [], days: 7 });
    expect(taken.list[0]).toMatchObject({ by: "carol", since: day(9) });
    expect(releaseReservation(res, "P1", as("carol", 9), { project: p, versions: [] }).list).toEqual([]);
  });
});

describe("occurrences", () => {
  it("followed occurrences show the head of main, frozen ones offer the newer version", async () => {
    let refs = newRefs("P1", as("alice"));
    let v1: Version, v2: Version;
    [refs, v1] = await publish(refs, part(1), as("alice"));
    const all = new Map([[v1.id, v1]]);
    const get = (id: string) => all.get(id);
    expect(occurrenceStatus({ docId: "P1", frozen: null }, refs, get)).toEqual({ mode: "follow", version: v1.id, latest: v1.id, behind: 0, updateAvailable: false });
    expect(occurrenceStatus({ docId: "P1", frozen: v1.id }, refs, get)).toMatchObject({ mode: "frozen", updateAvailable: false, behind: 0 });
    [refs, v2] = await publish(refs, part(2), as("alice", 1));
    all.set(v2.id, v2);
    expect(occurrenceStatus({ docId: "P1", frozen: null }, refs, get)).toMatchObject({ version: v2.id, updateAvailable: false });
    expect(occurrenceStatus({ docId: "P1", frozen: v1.id }, refs, get)).toEqual({ mode: "frozen", version: v1.id, latest: v2.id, behind: 1, updateAvailable: true });
    // A fork published meanwhile does not move what main-following occurrences show.
    refs = createBranch(refs, forkBranchName("bob", "x"), as("bob", 2));
    const [forked] = await publish(refs, part(9), as("bob", 3), forkBranchName("bob", "x"));
    expect(occurrenceStatus({ docId: "P1", frozen: null }, forked, get).version).toBe(v2.id);
    expect(occurrenceStatus({ docId: "P1", frozen: null }, undefined, get)).toMatchObject({ mode: "follow", latest: null });
  });
});

describe("paths and content files", () => {
  it("project paths", () => {
    const id = "a".repeat(64);
    expect(parseProjectPath(workFile("P1", "fork/bob/x", ".vpart"))).toEqual({ kind: "work", docId: "P1", branch: "fork/bob/x" });
    expect(parseProjectPath(snapshotFile("P1", id, ".vasm"))).toEqual({ kind: "snapshot", docId: "P1", version: id });
    expect(parseProjectPath(".cadycam/project.json")).toEqual({ kind: "internal" });
    expect(parseProjectPath("parts/Bride.vpart")).toBeNull();
    expect(relativePath(".cadycam/work/A1/fork/bob", "parts/Bride.vpart")).toBe("../../../../../parts/Bride.vpart");
    expect(relativePath("parts", "parts/sub/x.vpart")).toBe("sub/x.vpart");
  });

  it("assembly references stored relative to the project, written back relative to the target file", async () => {
    const files = {
      "assembly.json": { id: "session-id", name: "Robot", components: [{ id: "c1", partId: "P1" }] },
      "references.json": {
        format: "cad.references",
        references: [
          { id: "P1", kind: "part", name: "Bride", path: "../parts/Bride.vpart", absolute: "/home/u/prj/parts/Bride.vpart", box: { lo: [0, 0, 0], hi: [1, 1, 1] } },
          { id: "P2", kind: "part", name: "Vis", path: "Vis.vpart" },
          { id: "P3", kind: "part", name: "Ext", path: "../../ailleurs/Ext.vpart", absolute: "/home/u/ailleurs/Ext.vpart" },
        ],
      },
      "checkpoints/x/index.json": {},
    };
    const toProject = (abs: string) => (abs.startsWith("/home/u/prj/") ? abs.slice("/home/u/prj/".length) : null);
    const obj = makeContent("assembly", ".vasm", files, "A1", "asm/Robot.vasm", toProject);
    expect(Object.keys(obj.files).sort()).toEqual(["assembly.json", "references.json"]);
    expect((obj.files["assembly.json"] as { id: string }).id).toBe("A1");
    const refs = (obj.files["references.json"] as { references: { path: string; outside?: boolean }[] }).references;
    expect(refs.map((r) => r.path)).toEqual(["parts/Bride.vpart", "asm/Vis.vpart", "../../ailleurs/Ext.vpart"]);
    expect(refs[2]!.outside).toBe(true);
    // Same assembly saved elsewhere in the project: same content, same hash.
    const moved = makeContent("assembly", ".vasm", { ...files, "references.json": { format: "cad.references", references: [{ id: "P1", kind: "part", name: "Bride", path: "parts/Bride.vpart" }, { id: "P2", kind: "part", name: "Vis", path: "asm/Vis.vpart" }, files["references.json"].references[2]!] } }, "A1", "Robot.vasm", toProject);
    expect(await contentHash(moved)).toBe(await contentHash(obj));

    const target = ".cadycam/work/A1/essai.vasm";
    const out = contentFiles(obj, target, "A1-b", (rel) => `/home/u/prj/${rel}`);
    const written = JSON.parse(out["references.json"]!) as { references: { path: string; absolute?: string }[] };
    expect(written.references[0]).toEqual({ id: "P1", kind: "part", name: "Bride", path: "../../../parts/Bride.vpart", absolute: "/home/u/prj/parts/Bride.vpart" });
    expect(written.references[2]).toMatchObject({ path: "../../ailleurs/Ext.vpart", absolute: "/home/u/ailleurs/Ext.vpart" });
    expect(JSON.parse(out["assembly.json"]!).id).toBe("A1-b");
  });

  it("derived document ids are stable and distinct", async () => {
    const a = await derivedDocId("P1", { branch: "fork/bob/x" });
    expect(a).toBe(await derivedDocId("P1", { branch: "fork/bob/x" }));
    expect(a).not.toBe(await derivedDocId("P1", { branch: "fork/bob/y" }));
    expect(await derivedDocId("P1", { version: "f".repeat(64) })).toBe("P1-v-ffffffffffff");
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("operations", () => {
  it("add, publish, branch, reserve, release: new state and the files to write", async () => {
    const { applyOp, emptyReservations: none } = await import("../src/engine/index.ts");
    let s = { project: newProject("prj", "Robot", as("alice")), refs: {} as Record<string, DocRefs>, reservations: none() };
    let r = applyOp(s, { type: "add-document", doc: { id: "P1", path: "Bride.vpart", kind: "part", name: "Bride" } }, as("alice"));
    expect(r.touched).toEqual({ project: true, refs: ["P1"] });
    s = r.state;
    const v = await newVersion({ docId: "P1", content: await contentHash(part(1)), parents: [], author: "bob", message: "v1", at: day(1), branch: MAIN, ext: ".vpart" });
    expect(code(() => applyOp(s, { type: "publish", version: v }, as("alice", 1)))).toBe("forbidden");
    r = applyOp(s, { type: "publish", version: v }, as("bob", 1));
    expect(r.touched).toMatchObject({ refs: ["P1"], project: true, versions: [v] });
    s = r.state;
    expect(headOf(s.refs["P1"]!)).toBe(v.id);
    r = applyOp(s, { type: "branch", docId: "P1", name: forkBranchName("carol", "léger") }, as("carol", 2));
    expect(r.state.refs["P1"]!.branches["fork/carol/leger"]).toMatchObject({ head: v.id, fork: true });
    expect(code(() => applyOp(r.state, { type: "branch-status", docId: "P1", name: "fork/carol/leger", status: "proposed" }, as("bob", 2)))).toBe("forbidden");
    expect(applyOp(r.state, { type: "branch-status", docId: "P1", name: "fork/carol/leger", status: "proposed" }, as("carol", 2)).state.refs["P1"]!.branches["fork/carol/leger"]!.status).toBe("proposed");
    r = applyOp(s, { type: "reserve", docId: "P1", message: "perçages" }, as("bob", 2), [v]);
    expect(r.touched).toEqual({ reservations: true, project: false });
    expect(code(() => applyOp(r.state, { type: "reserve", docId: "P1", message: "" }, as("carol", 3), [v]))).toBe("reserved");
    expect(applyOp(r.state, { type: "reserve", docId: "P1", message: "" }, as("carol", 9), [v]).state.reservations.list[0]!.by).toBe("carol");
    expect(applyOp(r.state, { type: "release", docId: "P1" }, as("alice", 3), [v]).state.reservations.list).toEqual([]);
    expect(code(() => applyOp(s, { type: "reserve", docId: "nope", message: "" }, as("bob")))).toBe("unknown-document");
    expect(applyOp(s, { type: "settings", patch: { reservationDays: 3 } }, as("alice")).state.project.settings.reservationDays).toBe(3);
  });
});
