import { describe, expect, it } from "vitest";
import {
  addDocument,
  applyOp,
  commentsOf,
  contentHash,
  discussionPages,
  emptyReservations,
  GITATTRIBUTES,
  MAX_REVISIONS,
  newProject,
  pageNode,
  ProjectError,
  readPage,
  revisionObject,
  revisionText,
  searchProject,
  setMember,
  validPagePath,
  wikiOf,
  wikiPageId,
  type Actor,
  type ContentObject,
  type ProjectState,
} from "../src/engine/index.ts";
import { renderMarkdown } from "../src/ui/markdown.ts";

const at = (d: number, h = 9, m = 0) => new Date(Date.UTC(2026, 11, d, h, m)).toISOString();
const as = (user: string, d = 26, h = 9, m = 0): Actor => ({ user, now: at(d, h, m) });
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProjectError ? e.code : String(e);
  }
  return "ok";
};
const H = (c: string) => c.repeat(64);

function base(): ProjectState {
  let p = newProject("prj", "Robot", as("Alice"));
  p = addDocument(p, { id: "fl", path: "parts/Bride.vpart", kind: "part", name: "Bride" }, as("Alice"));
  p = addDocument(p, { id: "asm", path: "Cadre.vasm", kind: "assembly", name: "Cadre" }, as("Alice"));
  p = setMember(p, "Bob", "contributor", as("Alice"));
  return { project: p, refs: {}, reservations: emptyReservations() };
}

describe("wiki of a document: storage", () => {
  it("one page per document under wiki/, with its document and a first revision", () => {
    const r = applyOp(base(), { type: "page", page: { id: wikiPageId("fl"), title: "Bride", text: "## Rôle\nTient le tube.", doc: "fl", rev: H("a") } }, as("Alice"));
    expect(r.touched).toMatchObject({ pages: ["w-fl"] });
    const pg = wikiOf(r.state.team, "fl")!;
    expect(pg).toMatchObject({ id: "w-fl", doc: "fl", path: "wiki/Bride.md", author: "Alice", text: "## Rôle\nTient le tube." });
    expect(pg.history).toEqual([{ by: "Alice", at: at(26), size: 22, rev: H("a") }]);
    // Not a discussion page; readable path; git keeps it as text.
    expect(discussionPages(r.state.team)).toEqual([]);
    expect(validPagePath("wiki/Bride.md")).toBe(true);
    expect(validPagePath("wiki/../x.md")).toBe(false);
    expect(GITATTRIBUTES).toContain("wiki/**/*.md text eol=lf");
    // Its comment thread works like a page's.
    const s = applyOp(r.state, { type: "comment", comment: { id: "c1", node: pageNode("w-fl"), text: "Fournisseur ?" } }, as("Bob")).state;
    expect(commentsOf(s.team, pageNode("w-fl"))).toHaveLength(1);
  });

  it("each change of the text is a revision (who, when, size, object); a title change alone is not", () => {
    let s = applyOp(base(), { type: "page", page: { id: "w-fl", title: "Bride", text: "v1", doc: "fl", rev: H("a") } }, as("Alice")).state;
    s = applyOp(s, { type: "page-update", id: "w-fl", text: "v2 plus long", rev: H("b") }, as("Bob", 26, 10)).state;
    s = applyOp(s, { type: "page-update", id: "w-fl", title: "Bride (acier)" }, as("Bob", 26, 11)).state;
    s = applyOp(s, { type: "page-update", id: "w-fl", text: "v1", rev: H("a"), restored: at(26) }, as("Alice", 26, 12)).state;
    const pg = wikiOf(s.team, "fl")!;
    expect(pg.history!.map((r) => [r.by, r.size, r.rev?.[0], r.restored ?? null])).toEqual([
      ["Alice", 2, "a", null],
      ["Bob", 12, "b", null],
      ["Alice", 2, "a", at(26)],
    ]);
    expect(pg).toMatchObject({ text: "v1", updatedBy: "Alice", title: "Bride (acier)" });
    // Same text again: no new revision.
    s = applyOp(s, { type: "page-update", id: "w-fl", text: "v1", rev: H("a") }, as("Bob", 26, 13)).state;
    expect(wikiOf(s.team, "fl")!.history).toHaveLength(3);
    // A bad hash is not kept (the revision cannot be restored, it is still listed).
    s = applyOp(s, { type: "page-update", id: "w-fl", text: "v3", rev: "nope" }, as("Bob", 26, 14)).state;
    expect(wikiOf(s.team, "fl")!.history!.at(-1)).toEqual({ by: "Bob", at: at(26, 14), size: 2 });
  });

  it("history is capped, oldest dropped; metadata file round trip keeps it", () => {
    let s = applyOp(base(), { type: "page", page: { id: "w-fl", title: "Bride", text: "0", doc: "fl" } }, as("Alice")).state;
    for (let i = 1; i <= MAX_REVISIONS + 5; i++) s = applyOp(s, { type: "page-update", id: "w-fl", text: String(i) }, as("Bob", 26, 10, i % 60)).state;
    const pg = wikiOf(s.team, "fl")!;
    expect(pg.history).toHaveLength(MAX_REVISIONS);
    expect(pg.history!.at(-1)!.size).toBe(String(MAX_REVISIONS + 5).length);
    // Local folder: metadata without text (.cadycam/discussion/w-fl.json), text from wiki/Bride.md.
    const { text, ...meta } = pg;
    const back = readPage(JSON.parse(JSON.stringify(meta)), text);
    expect(back).toEqual(pg);
    // Hand-edited metadata: bad entries skipped.
    expect(readPage({ ...meta, history: [{ by: "X" }, { by: "Y", at: "t", size: "3", rev: "zz" }] }, "").history).toEqual([{ by: "Y", at: "t", size: 3 }]);
  });

  it("revision objects: text in page.json, hash stable", async () => {
    const o = revisionObject("## Rôle\n") as unknown as ContentObject;
    expect(revisionText(o)).toBe("## Rôle\n");
    expect(revisionText({ files: { "image.json": {} } })).toBeNull();
    expect(await contentHash(o)).toBe(await contentHash(revisionObject("## Rôle\n") as unknown as ContentObject));
    expect(await contentHash(o)).not.toBe(await contentHash(revisionObject("## Rôle") as unknown as ContentObject));
  });
});

describe("wiki of a document: rights", () => {
  it("any member writes it directly (contributor included); only for a document of the project, under its own id", () => {
    let s = applyOp(base(), { type: "page", page: { id: "w-asm", title: "Cadre", text: "x", doc: "asm" } }, as("Bob")).state;
    s = applyOp(s, { type: "page-update", id: "w-asm", text: "y" }, as("Alice", 26, 10)).state;
    expect(wikiOf(s.team, "asm")).toMatchObject({ author: "Bob", updatedBy: "Alice", text: "y" });
    expect(code(() => applyOp(base(), { type: "page", page: { id: "w-zz", title: "Z", doc: "zz" } }, as("Bob")))).toBe("unknown-document");
    expect(code(() => applyOp(base(), { type: "page", page: { id: "w-asm", title: "Z", doc: "fl" } }, as("Bob")))).toBe("bad-format");
    expect(code(() => applyOp(s, { type: "page", page: { id: "w-asm", title: "Cadre", doc: "asm" } }, as("Bob")))).toBe("duplicate-page");
    // A long document id still gives a valid page id.
    let p = base();
    const long = "d".repeat(64);
    p = { ...p, project: addDocument(p.project, { id: long, path: "L.vpart", kind: "part", name: "L" }, as("Alice")) };
    expect(code(() => applyOp(p, { type: "page", page: { id: wikiPageId(long), title: "L", doc: long } }, as("Bob")))).toBe("ok");
  });
});

describe("search of the Project panel", () => {
  it("documents by name or number, wiki pages by their text, discussion pages by title and text", () => {
    let s = applyOp(base(), { type: "page", page: { id: "w-fl", title: "Bride", text: "## Fournisseur\nUsinage chez Méca-Précis, acier S235.", doc: "fl" } }, as("Alice")).state;
    s = applyOp(s, { type: "page", page: { id: "p1", title: "Choix du moteur", text: "NEMA 17 ou 23 ? Voir [[Cadre]]." } }, as("Bob")).state;
    const q = (x: string) => searchProject(s.project, s.team, x).map((h) => `${h.kind}:${h.id}`);
    expect(q("bride")).toEqual(["doc:fl"]);
    expect(q("meca precis")).toEqual(["wiki:fl"]);
    expect(q("S235 bride")).toEqual(["wiki:fl"]);
    expect(q("moteur")).toEqual(["page:p1"]);
    expect(q("nema")).toEqual(["page:p1"]);
    expect(q("cadre")).toEqual(["doc:asm", "page:p1"]);
    expect(q("introuvable")).toEqual([]);
    expect(q("  ")).toEqual([]);
    const hit = searchProject(s.project, s.team, "précis")[0]!;
    expect(hit.snippet).toContain("Méca-Précis");
    // Snippets without Markdown marks: no picture, a link as its text, no heading or check box.
    s = applyOp(s, { type: "page-update", id: "w-fl", text: "## À faire\n- [ ] Commander\nFournisseur : [Méca-Précis](https://example.com) ![croquis](obj:" + H("c") + ")\n" }, as("Bob", 26, 11)).state;
    const h2 = searchProject(s.project, s.team, "fournisseur")[0]!;
    expect(h2.snippet).toBe("À faire Commander Fournisseur : Méca-Précis");
    expect(searchProject(s.project, s.team, "example")).toEqual([]);
  });
});

describe("[[Part]] links of a page", () => {
  it("the name opens the part, 📖 its wiki (when asked)", () => {
    const links = { doc: (n: string) => (n === "Bride" ? "fl" : null), page: () => null };
    const html = (wiki: boolean) => renderMarkdown("Voir [[Bride]].", { ...links, wiki }).map((b) => (b.kind === "html" ? b.html : "")).join("");
    expect(html(true)).toContain('data-doc="fl">Bride</a><a href="#" class="prj-md-wiki" data-wiki="fl"');
    expect(html(false)).not.toContain("data-wiki");
  });
});
