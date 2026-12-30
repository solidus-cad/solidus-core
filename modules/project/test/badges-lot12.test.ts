import { describe, expect, it } from "vitest";
import {
  addDocument,
  applyOp,
  badgeCounts,
  badgeDefsOf,
  badgesFile,
  customBadgeId,
  docBadges,
  docsWithBadge,
  followUp,
  mergeDocBadges,
  newProject,
  normalizeBadgeDefs,
  ProjectError,
  readDocBadges,
  setMember,
  type Actor,
  type DocBadges,
  type ProjectOp,
  type ProjectState,
} from "../src/engine/index.ts";
import { PROJECT_KEYS, tt } from "../src/ui/texts.ts";

/** Lot 12: badges of the documents (engine badges.ts, op `doc-badges`, project badges in the settings). */

const at = (h: number) => new Date(Date.UTC(2026, 11, 27, h)).toISOString();
const as = (user: string, h = 9): Actor => ({ user, now: at(h) });
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProjectError ? e.code : String(e);
  }
  return "ok";
};

/** Robot: Alice owns it, Max is an admin, Bob and Carol contribute; a flange, a shaft, the assembly. */
function robot(): ProjectState {
  let p = newProject("prj", "Robot", as("Alice"));
  for (const d of [
    { id: "fl", path: "Bride.vpart", kind: "part", name: "Bride" },
    { id: "sh", path: "Arbre.vpart", kind: "part", name: "Arbre" },
    { id: "asm", path: "Robot.vasm", kind: "assembly", name: "Robot" },
  ])
    p = addDocument(p, d, as("Alice"));
  p = setMember(p, "Max", "maintainer", as("Alice"));
  p = setMember(p, "Bob", "contributor", as("Alice"));
  p = setMember(p, "Carol", "contributor", as("Alice"));
  return { project: p, refs: {}, reservations: { format: 1, list: [] } };
}

const op = (docId: string, change: Omit<Extract<ProjectOp, { type: "doc-badges" }>, "type" | "docId">): ProjectOp => ({ type: "doc-badges", docId, ...change });

describe("badges: operation", () => {
  it("a contributor sets a marker directly; who and when are kept; only this document's file is touched", () => {
    const r = applyOp(robot(), op("fl", { add: ["check-dims"] }), as("Bob", 10));
    expect(r.touched).toEqual({ badges: ["fl"] });
    const b = r.state.team!.badges!.fl!;
    expect(b.marks["check-dims"]).toEqual({ on: true, by: "Bob", at: at(10) });
    expect(b.log).toEqual([{ badge: "check-dims", on: true, by: "Bob", at: at(10) }]);
    expect(docBadges(r.state.team, "fl")).toEqual({ state: null, marks: [{ id: "check-dims", by: "Bob", at: at(10) }] });
    expect(docBadges(r.state.team, "sh")).toEqual({ state: null, marks: [] });
    expect(badgesFile("fl")).toBe(".cadycam/badges/fl.json");
  });

  it("the state is exclusive: a new state replaces the old one; two states at once are refused", () => {
    let s = applyOp(robot(), op("fl", { state: "draft" }), as("Bob", 10)).state;
    s = applyOp(s, op("fl", { add: ["done"] }), as("Alice", 11)).state;
    const v = docBadges(s.team, "fl");
    expect(v.state).toEqual({ id: "done", by: "Alice", at: at(11) });
    expect(s.team!.badges!.fl!.log.map((e) => `${e.on ? "+" : "-"}${e.badge}`)).toEqual(["+draft", "-draft", "+done"]);
    expect(code(() => applyOp(s, op("fl", { add: ["draft", "review"] }), as("Bob")))).toBe("bad-format");
    expect(code(() => applyOp(s, op("fl", { state: "draft", add: ["review"] }), as("Bob")))).toBe("bad-format");
    expect(code(() => applyOp(s, op("fl", { state: "finished" as never }), as("Bob")))).toBe("bad-format");
    // Removing the state, or setting null, clears it.
    const cleared = applyOp(s, op("fl", { remove: ["done"] }), as("Bob", 12)).state;
    expect(docBadges(cleared.team, "fl").state).toBeNull();
    expect(cleared.team!.badges!.fl!.state).toEqual({ id: null, by: "Bob", at: at(12) });
    expect(docBadges(applyOp(s, op("fl", { state: null }), as("Bob", 12)).state.team, "fl").state).toBeNull();
  });

  it("markers add up; removing keeps a tombstone; the same change again writes nothing", () => {
    let s = applyOp(robot(), op("sh", { add: ["simplified", "purchased", "help"] }), as("Carol", 10)).state;
    s = applyOp(s, op("sh", { remove: ["help"] }), as("Bob", 11)).state;
    expect(docBadges(s.team, "sh").marks.map((m) => m.id)).toEqual(["simplified", "purchased"]);
    expect(s.team!.badges!.sh!.marks.help).toEqual({ on: false, by: "Bob", at: at(11) });
    const again = applyOp(s, op("sh", { add: ["simplified"] }), as("Bob", 12));
    expect(again.touched).toEqual({});
    expect(again.state.team!.badges!.sh).toBe(s.team!.badges!.sh);
    // Set and removed in the same operation: refused.
    expect(code(() => applyOp(s, op("sh", { add: ["blocked"], remove: ["blocked"] }), as("Bob")))).toBe("bad-format");
  });

  it("rights: any member; a visitor, a removed or banned member, an unknown document or badge are refused", () => {
    const s = robot();
    expect(code(() => applyOp(s, op("fl", { add: ["help"] }), as("Zoé")))).toBe("forbidden");
    // Banned (lot 11): the ban removes the member from the project, the engine refuses like a visitor (the server
    // refuses before, 403 banned).
    const banned = { ...s, project: setMember(s.project, "Bob", null, as("Alice")) };
    expect(code(() => applyOp(banned, op("fl", { add: ["help"] }), as("Bob")))).toBe("forbidden");
    expect(code(() => applyOp(s, op("nope", { add: ["help"] }), as("Bob")))).toBe("unknown-document");
    expect(code(() => applyOp(s, op("fl", { add: ["shiny"] }), as("Bob")))).toBe("unknown-badge");
    expect(code(() => applyOp(s, op("fl", { remove: ["../x"] }), as("Bob")))).toBe("unknown-badge");
    // The visitor did not become a member through a refused operation.
    expect(s.project.members.some((m) => m.name === "Zoé")).toBe(false);
  });

  it("project badges: created by the owner or an admin (settings), set by any member; a deleted one can still be removed", () => {
    let s = robot();
    const defs = [{ id: customBadgeId("Peinture", []), name: " Peinture ", color: "#FF0000" }];
    expect(defs[0]!.id).toBe("c-peinture");
    expect(code(() => applyOp(s, { type: "settings", patch: { badges: defs } }, as("Bob")))).toBe("forbidden");
    s = applyOp(s, { type: "settings", patch: { badges: defs } }, as("Max")).state;
    expect(badgeDefsOf(s.project)).toEqual([{ id: "c-peinture", name: "Peinture", color: "#ff0000" }]);
    s = applyOp(s, op("fl", { add: ["c-peinture", "check-dims"] }), as("Carol", 10)).state;
    expect(docBadges(s.team, "fl", badgeDefsOf(s.project)).marks.map((m) => m.id)).toEqual(["check-dims", "c-peinture"]);
    s = applyOp(s, { type: "settings", patch: { badges: [] } }, as("Alice")).state;
    expect(docBadges(s.team, "fl", badgeDefsOf(s.project)).marks.map((m) => m.id)).toEqual(["check-dims"]);
    expect(code(() => applyOp(s, op("fl", { add: ["c-peinture"] }), as("Carol")))).toBe("unknown-badge");
    expect(code(() => applyOp(s, op("fl", { remove: ["c-peinture"] }), as("Carol")))).toBe("ok");
    expect(customBadgeId("Peinture", [{ id: "c-peinture", name: "Peinture", color: "#000000" }])).toBe("c-peinture-2");
    expect(normalizeBadgeDefs([{ id: "bad id", name: "x", color: "#000000" }, { id: "c-ok", name: "", color: "#000000" }, { id: "c-ok", name: "Ok", color: "red" }])).toEqual([{ id: "c-ok", name: "Ok", color: "#8a94a6" }]);
  });
});

describe("badges: reading, merging, counting", () => {
  it("reads a file written by hand, dropping what is not a badge; refuses another document's file", () => {
    const b = readDocBadges(
      { format: 1, docId: "fl", state: { id: "review", by: "Bob", at: at(9) }, marks: { "check-dims": { on: true, by: "Bob", at: at(9) }, weird: { on: true, by: "x", at: "y" }, help: "yes" }, log: [null, { badge: "review", on: true, by: "Bob", at: at(9) }] },
      "fl",
    );
    expect(Object.keys(b.marks)).toEqual(["check-dims"]);
    expect(b.state?.id).toBe("review");
    expect(b.log).toHaveLength(1);
    expect(code(() => readDocBadges({ docId: "sh", marks: {} }, "fl"))).toBe("bad-format");
    expect(code(() => readDocBadges(null))).toBe("bad-format");
  });

  it("merges two copies of a document's file (git, shared folder): the latest change of each badge wins, the logs are joined", () => {
    const base = applyOp(robot(), op("fl", { state: "draft", add: ["check-dims"] }), as("Bob", 9)).state;
    // Alice marks it done and removes the marker; Carol, meanwhile, adds « help wanted ».
    const mine = applyOp(base, op("fl", { state: "done", remove: ["check-dims"] }), as("Alice", 11)).state.team!.badges!.fl!;
    const theirs = applyOp(base, op("fl", { add: ["help"] }), as("Carol", 10)).state.team!.badges!.fl!;
    const m: DocBadges = mergeDocBadges(mine, theirs);
    expect(m).toEqual(mergeDocBadges(theirs, mine));
    expect(m.state).toEqual({ id: "done", by: "Alice", at: at(11) });
    expect(m.marks["check-dims"]!.on).toBe(false);
    expect(m.marks.help!.on).toBe(true);
    expect(m.log.map((e) => `${e.by}:${e.on ? "+" : "-"}${e.badge}`)).toEqual(["Bob:+check-dims", "Bob:+draft", "Carol:+help", "Alice:-check-dims", "Alice:+done", "Alice:-draft"]);
  });

  it("counts by state and marker, documents without a state, the filter", () => {
    let s = robot();
    s = applyOp(s, op("fl", { state: "done", add: ["check-dims"] }), as("Bob")).state;
    s = applyOp(s, op("sh", { add: ["check-dims", "purchased"] }), as("Bob")).state;
    expect(badgeCounts(s.team, s.project)).toEqual({ none: 2, done: 1, "check-dims": 2, purchased: 1 });
    expect(docsWithBadge(s.team, s.project, "check-dims")).toEqual(["fl", "sh"]);
    expect(docsWithBadge(s.team, s.project, "done")).toEqual(["fl"]);
  });

  it("progress: « Done » counts 100 %, the state counts when no task nor hand-set value says more", () => {
    let s = robot();
    const children = { asm: { fl: 2, sh: 1 } };
    s = applyOp(s, op("fl", { state: "done" }), as("Bob")).state;
    s = applyOp(s, op("sh", { state: "draft" }), as("Bob")).state;
    let f = followUp(s.team, ["fl", "sh", "asm"], children);
    expect(f.fl!.progress).toBe(100);
    expect(f.sh!.progress).toBe(20);
    expect(f.asm!.progress).toBe(Math.round((100 * 2 + 20) / 3));
    // A task on the shaft is more precise than its state; a hand-set value wins over all.
    s = applyOp(s, { type: "task", task: { id: "t1", title: "Usinage", node: "sh", progress: 60 } }, as("Bob")).state;
    s = applyOp(s, { type: "progress", node: "fl", value: 90 }, as("Alice")).state;
    f = followUp(s.team, ["fl", "sh"], children);
    expect(f.sh!.progress).toBe(60);
    expect(f.fl!.progress).toBe(90);
  });

  it("texts: every badge and the new error in French and English", () => {
    for (const k of PROJECT_KEYS.filter((x) => x.startsWith("badge."))) expect(tt(k)).toBeTruthy();
    expect(PROJECT_KEYS).toContain("err.unknown-badge");
    for (const id of ["todo", "draft", "doing", "review", "done", "simplified", "check-dims", "missing-source", "purchased", "blocked", "help"]) expect(PROJECT_KEYS).toContain(`badge.${id}`);
  });
});
