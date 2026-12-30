import { describe, expect, it } from "vitest";
import {
  addDocument,
  applyOp,
  emptyReservations,
  GITATTRIBUTES,
  memberFileName,
  newProject,
  pageNode,
  parsePoll,
  pollClosedFile,
  pollResult,
  pollsOf,
  ProjectError,
  setMember,
  voteFile,
  type Actor,
  type ProjectState,
} from "../src/engine/index.ts";

const at = (d: number, h = 9) => new Date(Date.UTC(2026, 11, d, h)).toISOString();
const as = (user: string, d = 25, h = 9): Actor => ({ user, now: at(d, h) });
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProjectError ? e.code : String(e);
  }
  return "ok";
};

function base(): ProjectState {
  let p = newProject("prj", "Robot", as("Alice"));
  p = addDocument(p, { id: "fl", path: "Bride.vpart", kind: "part", name: "Bride" }, as("Alice"));
  p = setMember(p, "Bob", "contributor", as("Alice"));
  p = setMember(p, "Carol", "contributor", as("Alice"));
  return { project: p, refs: {}, reservations: emptyReservations() };
}

const POLL = "# Matériau\n\nVoir [[Bride]].\n\n```poll\nid: frame\nquestion: Which material?\noptions:\n  - Steel\n  - Alu\n  - \"Wood\"\nmultiple: false\ncloses: 2026-12-31\ntask: t1\n```\n";

describe("discussion: pages", () => {
  it("creates a page under discussion/ and renames it without moving its file", () => {
    let r = applyOp(base(), { type: "page", page: { id: "p1", title: "Notes d'architecture" } }, as("Bob"));
    expect(r.touched).toMatchObject({ pages: ["p1"] });
    let s = r.state;
    expect(s.team!.pages!.p1).toMatchObject({ title: "Notes d'architecture", path: "discussion/Notes-d-architecture.md", author: "Bob", text: "# Notes d'architecture\n" });
    // Same title: another file.
    s = applyOp(s, { type: "page", page: { id: "p2", title: "Notes d’architecture!" } }, as("Carol")).state;
    expect(s.team!.pages!.p2!.path).toBe("discussion/Notes-d-architecture-2.md");
    expect(code(() => applyOp(s, { type: "page", page: { id: "p1", title: "x" } }, as("Bob")))).toBe("duplicate-page");
    expect(code(() => applyOp(s, { type: "page", page: { id: "p/3", title: "x" } }, as("Bob")))).toBe("bad-format");
    r = applyOp(s, { type: "page-update", id: "p1", title: "Choix", text: "# Choix\n" }, as("Carol", 25, 10));
    expect(r.state.team!.pages!.p1).toMatchObject({ title: "Choix", path: "discussion/Notes-d-architecture.md", text: "# Choix\n", updatedBy: "Carol", author: "Bob" });
    expect(code(() => applyOp(s, { type: "page-update", id: "zz", text: "x" }, as("Bob")))).toBe("unknown-page");
  });

  it("a page has its comment thread", () => {
    let s = applyOp(base(), { type: "page", page: { id: "p1", title: "Fil" } }, as("Bob")).state;
    s = applyOp(s, { type: "comment", comment: { id: "c1", node: pageNode("p1"), text: "D'accord" } }, as("Carol")).state;
    expect(Object.values(s.team!.threads)[0]!.comments[0]).toMatchObject({ node: "page:p1", author: "Carol" });
    expect(code(() => applyOp(s, { type: "comment", comment: { id: "c2", node: pageNode("nope"), text: "x" } }, as("Carol")))).toBe("unknown-page");
  });
});

describe("discussion: polls", () => {
  it("reads poll blocks, YAML-ish or JSON", () => {
    expect(pollsOf(POLL)).toEqual([{ id: "frame", question: "Which material?", options: ["Steel", "Alu", "Wood"], multiple: false, closes: "2026-12-31", task: "t1" }]);
    expect(parsePoll('{"id":"b","question":"Q","options":["a","b"],"multiple":true}')).toMatchObject({ id: "b", multiple: true, options: ["a", "b"] });
    expect(parsePoll("id: c\noptions: [x, y]")).toMatchObject({ options: ["x", "y"], multiple: false });
    // Fewer than two options, or no id: not a poll.
    expect(parsePoll("id: d\noptions:\n - one")).toBeNull();
    expect(parsePoll("question: q\noptions: [a, b]")).toBeNull();
  });

  it("one vote per member, rewritten to change it, counted; closed by date or by the page author", () => {
    let s = applyOp(base(), { type: "page", page: { id: "p1", title: "Matériau", text: POLL } }, as("Bob")).state;
    const r = applyOp(s, { type: "vote", poll: "frame", page: "p1", choices: ["Steel"] }, as("Alice"));
    expect(r.touched).toMatchObject({ votes: ["frame-Alice"] });
    s = r.state;
    s = applyOp(s, { type: "vote", poll: "frame", choices: ["Alu"] }, as("Carol")).state;
    s = applyOp(s, { type: "vote", poll: "frame", choices: ["Alu"] }, as("Alice", 26)).state;
    const poll = pollsOf(POLL)[0]!;
    expect(pollResult(s.team, poll)).toEqual({ counts: { Steel: 0, Alu: 2, Wood: 0 }, voters: 2, votes: { Alice: ["Alu"], Carol: ["Alu"] } });
    // Withdrawn.
    s = applyOp(s, { type: "vote", poll: "frame", choices: [] }, as("Carol", 26)).state;
    expect(pollResult(s.team, poll).voters).toBe(1);
    // Refused: two choices in a single choice poll, an unknown option or poll.
    expect(code(() => applyOp(s, { type: "vote", poll: "frame", choices: ["Steel", "Alu"] }, as("Bob")))).toBe("bad-format");
    expect(code(() => applyOp(s, { type: "vote", poll: "frame", choices: ["Gold"] }, as("Bob")))).toBe("bad-format");
    expect(code(() => applyOp(s, { type: "vote", poll: "nope", choices: [] }, as("Bob")))).toBe("unknown-poll");
    // After its date: closed.
    expect(code(() => applyOp(s, { type: "vote", poll: "frame", choices: ["Steel"] }, { user: "Bob", now: "2027-01-01T00:00:00.000Z" }))).toBe("poll-closed");
    // Closed by the page author (Bob) or an owner (Alice), not by Carol.
    expect(code(() => applyOp(s, { type: "poll-close", poll: "frame" }, as("Carol")))).toBe("forbidden");
    const c = applyOp(s, { type: "poll-close", poll: "frame" }, as("Bob", 27));
    expect(c.touched).toMatchObject({ closings: ["frame"] });
    expect(c.state.team!.closings!.frame).toMatchObject({ by: "Bob" });
    expect(code(() => applyOp(c.state, { type: "vote", poll: "frame", choices: ["Steel"] }, as("Carol", 27)))).toBe("poll-closed");
    expect(code(() => applyOp(s, { type: "poll-close", poll: "frame" }, as("Alice")))).toBe("ok");
  });

  it("multiple choice; an option removed from the page is no longer counted", () => {
    const text = "```poll\nid: m\nquestion: Which?\noptions: [a, b, c]\nmultiple: true\n```\n";
    let s = applyOp(base(), { type: "page", page: { id: "p1", title: "M", text } }, as("Bob")).state;
    s = applyOp(s, { type: "vote", poll: "m", choices: ["a", "c"] }, as("Bob")).state;
    s = applyOp(s, { type: "page-update", id: "p1", text: text.replace("[a, b, c]", "[a, b]") }, as("Bob")).state;
    expect(pollResult(s.team, pollsOf(s.team!.pages!.p1!.text)[0]!).counts).toEqual({ a: 1, b: 0 });
  });

  it("files: one per vote, git friendly", () => {
    expect(voteFile("frame", "Zoé B")).toBe(".cadycam/polls/frame/Zo_c3_a9_20B.json");
    expect(memberFileName("_closed")).not.toBe("_closed");
    expect(pollClosedFile("frame")).toBe(".cadycam/polls/frame/_closed.json");
    expect(GITATTRIBUTES).toContain(".cadycam/polls/**/voters.txt text eol=lf merge=union");
    expect(GITATTRIBUTES).toContain(".cadycam/discussion/ids.txt text eol=lf merge=union");
  });
});
