import { describe, expect, it } from "vitest";
import {
  addDocument,
  applyOp,
  emptyReservations,
  newProject,
  parsePoll,
  pollBlock,
  pollClosed,
  pollResult,
  pollsOf,
  ProjectError,
  setMember,
  setPollBlock,
  type Actor,
  type PollDef,
  type ProjectState,
} from "../src/engine/index.ts";
import { fromEditor, imagesOf, insert, mentionsOf, prefixLines, renderMarkdown, safeImageUrl, toEditor, wrap, type MdLinks } from "../src/ui/markdown.ts";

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

const HASH = "a".repeat(64);
const links: MdLinks = {
  doc: (s) => (s.toLowerCase() === "bride" ? "fl" : null),
  page: () => null,
  image: (h) => (h === HASH ? "data:image/png;base64,iVBORw0KGgo=" : null),
  member: (s) => ["Alice", "Bob Martin"].find((m) => m.toLowerCase() === s.toLowerCase()) ?? null,
  me: "Alice",
};
const html = (md: string) =>
  renderMarkdown(md, links)
    .map((b) => (b.kind === "html" ? b.html : `[poll ${b.poll?.id}]`))
    .join("");

describe("markdown: safe rendering", () => {
  it("never lets raw HTML, script URLs or foreign pictures through", () => {
    const out = html(
      [
        "<img src=x onerror=alert(1)>",
        "[clic](javascript:alert(1))",
        "[clic2](JAVASCRIPT:alert(1))",
        "[d](data:text/html;base64,PHNjcmlwdD4=)",
        "![x](data:image/png;base64,AAAA)",
        "![y](https://tracker.example/p.png)",
        '[ok](https://example.com/a"onmouseover="x)',
        "**<b>gras</b>**",
        "| a | <i>b</i> |\n| --- | --- |\n| 1 | 2 |",
      ].join("\n\n"),
    );
    expect(out).not.toMatch(/<img(?![^>]*class="prj-md-img")/);
    expect(out).not.toMatch(/<(script|iframe|b|i)[\s>]/);
    expect(out).not.toMatch(/href="(javascript|data):/i);
    expect(out).not.toMatch(/<[^>]*\son[a-z]+=/i);
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).not.toContain("tracker.example/p.png\"");
    expect(out).toContain('href="https://example.com/a&quot;onmouseover=&quot;x"');
    expect(out).toContain("<strong>&lt;b&gt;gras&lt;/b&gt;</strong>");
    expect(out).toContain("<th>&lt;i&gt;b&lt;/i&gt;</th>");
  });

  it("shows the pictures of the project only, checked", () => {
    expect(html(`![plan](obj:${HASH})`)).toContain('<img class="prj-md-img" src="data:image/png;base64,iVBORw0KGgo=" alt="plan"');
    expect(html(`![plan](obj:${"b".repeat(64)})`)).toContain('class="prj-md-img-wait"');
    expect(safeImageUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(safeImageUrl('data:image/png;base64,AA"onload="x')).toBeNull();
    expect(safeImageUrl("data:image/jpeg;base64,/9j/4AAQ")).toBe("data:image/jpeg;base64,/9j/4AAQ");
    expect(imagesOf(`a ![x](obj:${HASH}) b ![y](obj:${HASH})`)).toEqual([HASH]);
  });

  it("links parts of the project, marks mentions, draws tables and task lists", () => {
    expect(html("Voir [[Bride]] et [[Inconnue]]")).toContain('<a href="#" class="prj-md-doc" data-doc="fl">Bride</a>');
    expect(html("Voir [[Inconnue]]")).toContain('<span class="prj-md-missing">Inconnue</span>');
    const m = html("Merci @alice et @[Bob Martin], pas @nobody ni a@b.com");
    expect(m).toContain('<span class="prj-md-mention me" data-member="Alice">@Alice</span>');
    expect(m).toContain('<span class="prj-md-mention" data-member="Bob Martin">@Bob Martin</span>');
    expect(m).toContain("@nobody");
    expect(m).toContain("a@b.com");
    expect(html("| A | B |\n|---|:-:|\n| 1 | 2 |\n| 3 |")).toBe("<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td><td></td></tr></tbody></table>");
    expect(html("- [x] fait\n- [ ] à faire")).toContain('<li class="task"><input type="checkbox" disabled checked> fait</li>');
    expect(mentionsOf("@Alice `@Bob Martin` @[bob martin]\n```\n@Carol\n```", ["Alice", "Bob Martin", "Carol"])).toEqual(["Alice", "Bob Martin"]);
  });
});

describe("markdown: editor", () => {
  it("hides the poll blocks behind one line and puts them back", () => {
    const def: PollDef = { id: "v1", question: "Acier ou alu ?", options: ["Acier", "Alu"], multiple: false, by: "Alice" };
    const text = `# Titre\n\nAvant\n\n${pollBlock(def)}\n\nAprès\n`;
    const e = toEditor(text);
    expect(e.text).toBe("# Titre\n\nAvant\n\n{{poll:v1}} Acier ou alu ?\n\nAprès\n");
    expect(fromEditor(e.text, e.blocks)).toBe(text);
    expect(fromEditor(`${e.text}{{poll:zz}} ?\n`, e.blocks)).toContain("{{poll:zz}} ?");
  });

  it("formats the selection", () => {
    expect(wrap({ text: "un mot ici", start: 3, end: 6 }, "**", "**", "texte")).toEqual({ text: "un **mot** ici", start: 5, end: 8 });
    expect(wrap({ text: "", start: 0, end: 0 }, "*", "*", "texte")).toEqual({ text: "*texte*", start: 1, end: 6 });
    expect(prefixLines({ text: "a\nb\nc", start: 0, end: 3 }, "- ").text).toBe("- a\n- b\nc");
    expect(prefixLines({ text: "- a\n- b", start: 0, end: 7 }, "- ").text).toBe("a\nb");
    expect(insert({ text: "ligne", start: 5, end: 5 }, "| A |", true).text).toBe("ligne\n\n| A |\n");
  });
});

describe("polls made by the form", () => {
  const def: PollDef = { id: "v1", question: "Matériau : lequel ?", options: ["Acier S235", "- tiret", "Alu \"6060\"", "true"], multiple: true, closes: "2026-12-31", anonymous: true, voters: "managers", by: "Bob", proposal: "fl/bob-1" };

  it("writes a block read back the same", () => {
    expect(parsePoll(pollBlock(def).replace(/^```poll\n|```$/g, ""))).toEqual(def);
    expect(pollsOf(setPollBlock("# P\n", def.id, def))).toEqual([def]);
    const two = setPollBlock(setPollBlock("# P\n", "v1", def), "v2", { ...def, id: "v2", options: ["a", "b"] });
    expect(pollsOf(two).map((p) => p.id)).toEqual(["v1", "v2"]);
    const edited = setPollBlock(two, "v1", { ...def, question: "Autre ?" });
    expect(pollsOf(edited).map((p) => p.question)).toEqual(["Autre ?", "Matériau : lequel ?"]);
    expect(pollsOf(setPollBlock(two, "v1", null)).map((p) => p.id)).toEqual(["v2"]);
  });

  it("votes, who may vote, closing by its author, end date", () => {
    const open: PollDef = { id: "v1", question: "Q ?", options: ["A", "B"], multiple: false, closes: "2026-12-28", by: "Bob" };
    let s = applyOp(base(), { type: "page", page: { id: "p1", title: "Sondages", text: setPollBlock("# Sondages\n", open.id, open) } }, as("Alice")).state;
    // The author of the poll changes it while nobody voted.
    s = applyOp(s, { type: "page-update", id: "p1", text: setPollBlock(s.team!.pages!.p1!.text, "v1", { ...open, options: ["A", "B", "C"] }) }, as("Bob")).state;
    s = applyOp(s, { type: "vote", poll: "v1", page: "p1", choices: ["C"] }, as("Carol")).state;
    s = applyOp(s, { type: "vote", poll: "v1", page: "p1", choices: ["A"] }, as("Alice")).state;
    // Carol changes her vote.
    s = applyOp(s, { type: "vote", poll: "v1", page: "p1", choices: ["A"] }, as("Carol", 26)).state;
    const def = pollsOf(s.team!.pages!.p1!.text)[0]!;
    expect(pollResult(s.team, def)).toMatchObject({ voters: 2, counts: { A: 2, B: 0, C: 0 } });
    // Closing: Carol (neither its author, nor the author of the page, nor a manager) cannot; Bob, its author, can.
    expect(code(() => applyOp(s, { type: "poll-close", poll: "v1", page: "p1" }, as("Carol")))).toBe("forbidden");
    const closed = applyOp(s, { type: "poll-close", poll: "v1", page: "p1" }, as("Bob")).state;
    expect(code(() => applyOp(closed, { type: "vote", poll: "v1", page: "p1", choices: ["B"] }, as("Bob")))).toBe("poll-closed");
    // End date: closed after the end of that day (UTC).
    expect(pollClosed(s.team, def, at(28, 23))).toBe(false);
    expect(pollClosed(s.team, def, at(29, 0))).toBe(true);
    expect(code(() => applyOp(s, { type: "vote", poll: "v1", page: "p1", choices: ["B"] }, as("Bob", 29)))).toBe("poll-closed");
  });

  it("a poll for the managers only", () => {
    const def: PollDef = { id: "v2", question: "Q ?", options: ["A", "B"], multiple: false, voters: "managers" };
    const s = applyOp(base(), { type: "page", page: { id: "p1", title: "S", text: setPollBlock("", def.id, def) } }, as("Alice")).state;
    expect(code(() => applyOp(s, { type: "vote", poll: "v2", page: "p1", choices: ["A"] }, as("Bob")))).toBe("forbidden");
    expect(code(() => applyOp(s, { type: "vote", poll: "v2", page: "p1", choices: ["A"] }, as("Alice")))).toBe("ok");
  });
});
