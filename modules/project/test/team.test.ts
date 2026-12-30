import { describe, expect, it } from "vitest";
import {
  addDocument,
  applyOp,
  blockedBy,
  commentsOf,
  emptyReservations,
  followUp,
  liveTasks,
  newProject,
  ProjectError,
  readTask,
  readTeamIndex,
  setMember,
  teamIndex,
  threadKey,
  withFollowUp,
  type Actor,
  type ProjectGraph,
  type ProjectOp,
  type ProjectState,
} from "../src/engine/index.ts";

const at = (h: number) => new Date(Date.UTC(2026, 11, 25, h)).toISOString();
const as = (user: string, h = 9): Actor => ({ user, now: at(h) });
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProjectError ? e.code : String(e);
  }
  return "ok";
};

/** Robot: an assembly placing a flange twice and a shaft; Alice owns it, Bob and Carol contribute. */
function robot(): ProjectState {
  let p = newProject("prj", "Robot", as("Alice"));
  for (const d of [
    { id: "fl", path: "Bride.vpart", kind: "part", name: "Bride" },
    { id: "sh", path: "Arbre.vpart", kind: "part", name: "Arbre" },
    { id: "asm", path: "Robot.vasm", kind: "assembly", name: "Robot" },
  ])
    p = addDocument(p, d, as("Alice"));
  p = setMember(p, "Bob", "contributor", as("Alice"));
  p = setMember(p, "Carol", "contributor", as("Alice"));
  return { project: p, refs: {}, reservations: emptyReservations() };
}

function run(s: ProjectState, ops: [ProjectOp, Actor][]): ProjectState {
  for (const [op, a] of ops) s = applyOp(s, op, a).state;
  return s;
}

describe("team: tasks", () => {
  it("creates, updates and deletes tasks, with the files to write", () => {
    let s = robot();
    const r = applyOp(s, { type: "task", task: { id: "t1", title: " Perçages ", node: "fl", assignee: "Bob", due: "2027-01-10" } }, as("Alice"));
    expect(r.touched).toEqual({ tasks: ["t1"], team: true });
    s = r.state;
    expect(s.team!.tasks.t1).toMatchObject({ title: "Perçages", node: "fl", assignee: "Bob", status: "todo", progress: 0, createdBy: "Alice", dependsOn: [] });
    // Work started: in progress; done: 100 %.
    s = applyOp(s, { type: "task-update", id: "t1", patch: { progress: 40 } }, as("Bob", 10)).state;
    expect(s.team!.tasks.t1).toMatchObject({ status: "doing", progress: 40, updatedBy: "Bob" });
    s = applyOp(s, { type: "task-update", id: "t1", patch: { status: "done" } }, as("Bob", 11)).state;
    expect(s.team!.tasks.t1!.progress).toBe(100);
    // Refused: unknown node, member, duplicate id, someone neither author, assignee nor owner.
    expect(code(() => applyOp(s, { type: "task", task: { id: "t2", title: "x", node: "nope" } }, as("Bob")))).toBe("unknown-document");
    expect(code(() => applyOp(s, { type: "task", task: { id: "t2", title: "x", node: "fl", assignee: "Zoé" } }, as("Bob")))).toBe("unknown-member");
    expect(code(() => applyOp(s, { type: "task", task: { id: "t1", title: "x", node: "fl" } }, as("Bob")))).toBe("duplicate-task");
    expect(code(() => applyOp(s, { type: "task", task: { id: "t2", title: "  ", node: "fl" } }, as("Bob")))).toBe("bad-format");
    expect(code(() => applyOp(s, { type: "task-update", id: "t1", patch: { title: "y" } }, as("Carol")))).toBe("forbidden");
    expect(code(() => applyOp(s, { type: "task-delete", id: "t1" }, as("Bob")))).toBe("forbidden");
    // An interface node: `<docId>:<interfaceId>`.
    s = applyOp(s, { type: "task", task: { id: "t2", title: "Plan de joint", node: "fl:i-joint" } }, as("Carol")).state;
    // Nobody in charge: anyone may change it.
    s = applyOp(s, { type: "task-update", id: "t2", patch: { assignee: "Carol", due: "2027-02-01" } }, as("Bob")).state;
    s = applyOp(s, { type: "task-update", id: "t2", patch: { due: null } }, as("Carol")).state;
    expect(s.team!.tasks.t2!.due).toBeUndefined();
    s = applyOp(s, { type: "task-delete", id: "t2" }, as("Alice")).state;
    expect(liveTasks(s.team).map((t) => t.id)).toEqual(["t1"]);
    expect(code(() => applyOp(s, { type: "task-update", id: "t2", patch: { title: "z" } }, as("Alice")))).toBe("unknown-task");
    // Index of the files: sorted ids, tombstones kept (a shared folder cannot remove a file).
    expect(teamIndex(s.team!).tasks).toEqual(["t1", "t2"]);
    expect(readTeamIndex(JSON.parse(JSON.stringify(teamIndex(s.team!)))).tasks).toEqual(["t1", "t2"]);
    expect(readTask(JSON.parse(JSON.stringify(s.team!.tasks.t1)))).toEqual(s.team!.tasks.t1);
  });

  it("dependencies: known tasks, no cycle, blocked until done, freed when deleted", () => {
    let s = run(robot(), [
      [{ type: "task", task: { id: "a", title: "Squelette", node: "asm" } }, as("Alice")],
      [{ type: "task", task: { id: "b", title: "Bride", node: "fl", dependsOn: ["a"] } }, as("Alice")],
      [{ type: "task", task: { id: "c", title: "Montage", node: "asm", dependsOn: ["b", "b"] } }, as("Alice")],
    ]);
    expect(s.team!.tasks.c!.dependsOn).toEqual(["b"]);
    expect(blockedBy(s.team, s.team!.tasks.b!).map((t) => t.id)).toEqual(["a"]);
    expect(code(() => applyOp(s, { type: "task-update", id: "a", patch: { dependsOn: ["c"] } }, as("Alice")))).toBe("cycle");
    expect(code(() => applyOp(s, { type: "task-update", id: "a", patch: { dependsOn: ["a"] } }, as("Alice")))).toBe("cycle");
    expect(code(() => applyOp(s, { type: "task", task: { id: "d", title: "x", node: "fl", dependsOn: ["zz"] } }, as("Alice")))).toBe("unknown-task");
    s = applyOp(s, { type: "task-update", id: "a", patch: { status: "done" } }, as("Alice")).state;
    expect(blockedBy(s.team, s.team!.tasks.b!)).toEqual([]);
    const r = applyOp(s, { type: "task-delete", id: "b" }, as("Alice"));
    expect(r.touched.tasks).toEqual(["b", "c"]);
    expect(r.state.team!.tasks.c!.dependsOn).toEqual([]);
  });

  it("concurrent edits: different fields both kept, same field last wins", () => {
    const base = applyOp(robot(), { type: "task", task: { id: "t", title: "Bride", node: "fl", assignee: "Bob" } }, as("Alice")).state;
    // Both apply their change to the latest state (the server locks the row, the local folder reads it again).
    let s = applyOp(base, { type: "task-update", id: "t", patch: { progress: 30 } }, as("Bob", 10)).state;
    s = applyOp(s, { type: "task-update", id: "t", patch: { title: "Bride allégée" } }, as("Alice", 10)).state;
    expect(s.team!.tasks.t).toMatchObject({ title: "Bride allégée", progress: 30, status: "doing" });
    s = applyOp(s, { type: "task-update", id: "t", patch: { progress: 60 } }, as("Alice", 11)).state;
    s = applyOp(s, { type: "task-update", id: "t", patch: { progress: 50 } }, as("Bob", 12)).state;
    expect(s.team!.tasks.t!.progress).toBe(50);
    // Deleted meanwhile: the late change is refused, not resurrected.
    const gone = applyOp(s, { type: "task-delete", id: "t" }, as("Alice", 13)).state;
    expect(code(() => applyOp(gone, { type: "task-update", id: "t", patch: { progress: 70 } }, as("Bob", 14)))).toBe("unknown-task");
  });

  it("take the part (reservation + task in progress), propose (to review)", () => {
    let s = robot();
    let r = applyOp(s, { type: "take", docId: "fl", task: "tk1" }, as("Bob"));
    expect(r.touched).toMatchObject({ tasks: ["tk1"], team: true, reservations: true });
    s = r.state;
    expect(s.reservations.list[0]).toMatchObject({ docId: "fl", by: "Bob", task: "tk1", message: "Bride" });
    expect(s.team!.tasks.tk1).toMatchObject({ title: "Bride", assignee: "Bob", status: "doing", node: "fl" });
    // Someone else holds it: refused, nothing changes.
    expect(code(() => applyOp(s, { type: "take", docId: "fl", task: "tk2" }, as("Carol")))).toBe("reserved");
    // An existing task of someone else: only its holder or an owner takes it.
    s = applyOp(s, { type: "task", task: { id: "t-sh", title: "Arbre", node: "sh", assignee: "Carol" } }, as("Alice")).state;
    expect(code(() => applyOp(s, { type: "take", docId: "sh", task: "t-sh" }, as("Bob")))).toBe("forbidden");
    s = applyOp(s, { type: "take", docId: "sh", task: "t-sh", message: "tournage" }, as("Carol")).state;
    expect(s.team!.tasks["t-sh"]!.status).toBe("doing");
    expect(s.reservations.list.find((x) => x.docId === "sh")!.message).toBe("tournage");
    // Proposing a fork: Bob's tasks in progress on the flange go to review.
    s = applyOp(s, { type: "branch", docId: "fl", name: "fork/Bob/x", fork: true }, as("Bob")).state;
    r = applyOp(s, { type: "branch-status", docId: "fl", name: "fork/Bob/x", status: "proposed" }, as("Bob"));
    expect(r.touched.tasks).toEqual(["tk1"]);
    expect(r.state.team!.tasks.tk1!.status).toBe("review");
    expect(r.state.team!.tasks["t-sh"]!.status).toBe("doing");
  });
});

describe("team: comments", () => {
  it("threads per task and per node, answers, edit and delete by their author", () => {
    let s = applyOp(robot(), { type: "task", task: { id: "t", title: "Bride", node: "fl" } }, as("Alice")).state;
    let r = applyOp(s, { type: "comment", comment: { id: "c1", node: "fl", text: "Trop lourde ?" } }, as("Bob"));
    expect(r.touched).toEqual({ threads: [threadKey("fl")], team: true });
    s = r.state;
    s = applyOp(s, { type: "comment", comment: { id: "c2", node: "fl", text: "Oui, à alléger", parent: "c1" } }, as("Alice")).state;
    // A task comment takes the node of its task, whatever the client says.
    s = applyOp(s, { type: "comment", comment: { id: "c3", node: "asm", task: "t", text: "Je commence" } }, as("Bob")).state;
    expect(commentsOf(s.team, "fl").map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(commentsOf(s.team, "fl", "t").map((c) => [c.id, c.node])).toEqual([["c3", "fl"]]);
    expect(code(() => applyOp(s, { type: "comment", comment: { id: "c4", node: "fl", text: "x", parent: "c3" } }, as("Bob")))).toBe("unknown-comment");
    expect(code(() => applyOp(s, { type: "comment", comment: { id: "c1", node: "fl", text: "x" } }, as("Bob")))).toBe("duplicate-comment");
    expect(code(() => applyOp(s, { type: "comment-edit", id: "c1", text: "y" }, as("Alice")))).toBe("forbidden");
    s = applyOp(s, { type: "comment-edit", id: "c1", text: "Trop lourde ? 1,2 kg" }, as("Bob", 10)).state;
    expect(commentsOf(s.team, "fl")[0]).toMatchObject({ text: "Trop lourde ? 1,2 kg", edited: at(10) });
    expect(code(() => applyOp(s, { type: "comment-delete", id: "c3" }, as("Carol")))).toBe("forbidden");
    s = applyOp(s, { type: "comment-delete", id: "c1" }, as("Alice")).state;
    // The answer keeps its place under the deleted comment.
    expect(commentsOf(s.team, "fl").map((c) => [c.id, !!c.deleted, c.text])).toEqual([
      ["c1", true, ""],
      ["c2", false, "Oui, à alléger"],
    ]);
    // Thread keys are file names, reversible for any node.
    expect(threadKey("fl:i_joint/1")).toMatch(/^n-[A-Za-z0-9_-]+$/);
    expect(threadKey("fl:i_joint/1")).not.toBe(threadKey("fl:i-joint/1"));
  });
});

describe("team: progress", () => {
  it("hand-set, mean of the tasks, weighted roll-up of an assembly", () => {
    let s = run(robot(), [
      [{ type: "task", task: { id: "f1", title: "a", node: "fl", status: "done" } }, as("Alice")],
      [{ type: "task", task: { id: "f2", title: "b", node: "fl", progress: 0 } }, as("Alice")],
      [{ type: "task", task: { id: "s1", title: "c", node: "sh", progress: 20 } }, as("Alice")],
      [{ type: "comment", comment: { id: "k", node: "sh", text: "?" } }, as("Bob")],
    ]);
    // The flange is placed twice, the shaft once: (50 × 2 + 20) / 3 = 40.
    const children = { asm: { fl: 2, sh: 1 } };
    let f = followUp(s.team, ["fl", "sh", "asm"], children);
    expect(f.fl).toEqual({ progress: 50, openTasks: 1, comments: 0 });
    expect(f.sh).toEqual({ progress: 20, openTasks: 1, comments: 1 });
    expect(f.asm).toEqual({ progress: 40, openTasks: 0, comments: 0 });
    // Own tasks of the assembly weigh as one child: (100 + 50 × 2 + 20) / 4 = 55.
    s = applyOp(s, { type: "task", task: { id: "a1", title: "d", node: "asm", status: "done" } }, as("Alice")).state;
    expect(followUp(s.team, ["asm"], children).asm!.progress).toBe(55);
    // Hand-set progress wins, also inside the roll-up; null computes it again.
    s = applyOp(s, { type: "progress", node: "sh", value: 80 }, as("Bob")).state;
    f = followUp(s.team, ["sh", "asm"], children);
    expect([f.sh!.progress, f.asm!.progress]).toEqual([80, 70]);
    s = applyOp(s, { type: "progress", node: "asm", value: 10 }, as("Bob")).state;
    expect(followUp(s.team, ["asm"], children).asm!.progress).toBe(10);
    s = applyOp(s, { type: "progress", node: "asm", value: null }, as("Bob")).state;
    expect(followUp(s.team, ["asm"], children).asm!.progress).toBe(70);
    // Nothing known: no progress (not 0); a loop of occurrences ends.
    expect(followUp(undefined, ["x"], { x: { y: 1 }, y: { x: 1 } }).x).toEqual({ openTasks: 0, comments: 0 });
  });

  it("fills the nodes of the project graph", () => {
    const s = run(robot(), [
      [{ type: "task", task: { id: "f1", title: "a", node: "fl", progress: 60 } }, as("Alice")],
      [{ type: "task", task: { id: "i1", title: "b", node: "fl:i-joint" } }, as("Alice")],
      [{ type: "comment", comment: { id: "k", node: "fl:i-joint", text: "?" } }, as("Bob")],
    ]);
    const g: ProjectGraph = {
      nodes: [
        { type: "document", id: "doc:fl", docId: "fl", kind: "part", name: "Bride", path: "Bride.vpart", state: "todo", reservation: "free", holder: null, head: null, versions: 0, branches: [], updates: 0 },
        { type: "document", id: "doc:asm", docId: "asm", kind: "assembly", name: "Robot", path: "Robot.vasm", state: "todo", reservation: "free", holder: null, head: null, versions: 0, branches: [], updates: 0 },
        { type: "interface", id: "iface:fl:i-joint", docId: "fl", ifaceId: "i-joint", name: "Plan", kind: "plane" },
      ],
      edges: [{ from: "doc:asm", to: "doc:fl", kind: "occurrence", count: 3 }],
    };
    const out = withFollowUp(g, s.team);
    expect(out.nodes.map((n) => [n.id, n.progress, n.openTasks, n.comments])).toEqual([
      ["doc:fl", 60, 1, undefined],
      ["doc:asm", 60, undefined, undefined],
      ["iface:fl:i-joint", 0, 1, 1],
    ]);
  });
});

describe("comment files", () => {
  it("one file per comment, ids listed one per line (a union merge may repeat or blank lines)", async () => {
    const { commentFile, commentIdsFile, commentIdsText, parseCommentIds, GITATTRIBUTES } = await import("../src/engine/index.ts");
    expect(commentFile("t-abc", "c1")).toBe(".cadycam/comments/t-abc/c1.json");
    expect(commentIdsFile("n-x")).toBe(".cadycam/comments/n-x/ids.txt");
    expect(commentIdsText(["c2", "c1", "c2"])).toBe("c1\nc2\n");
    expect(parseCommentIds("c1\r\nc2\n\nc1\n../x\nc3")).toEqual(["c1", "c2", "c3"]);
    expect(GITATTRIBUTES).toContain(".cadycam/comments/**/ids.txt text eol=lf merge=union");
  });
});
