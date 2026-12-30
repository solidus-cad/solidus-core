// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { isManager } from "./project.ts";
import { PROJECT_FORMAT, ProjectError, type Actor, type Project } from "./types.ts";
import type { Team, TeamResult } from "./team.ts";

/**
 * Discussion of a project (free for everyone): Markdown pages (architecture notes, decisions, general threads) and the
 * polls written in them. Same operations as the rest of the project (applyOp): a local folder and an online project
 * behave alike.
 *
 * Local storage, readable and git friendly:
 *   discussion/<path>.md                           text of a page (plain Markdown, edited in the application or by hand)
 *   .cadycam/discussion/<pageId>.json              title, path, author and dates of the page (no text)
 *   .cadycam/discussion/ids.txt                    ids of the pages, one per line (git: merged by union)
 *   .cadycam/polls/<pollId>/<member>.json          one vote (`member`: file-safe form of the name); rewritten to change it
 *   .cadycam/polls/<pollId>/voters.txt             names of the voters, one per line (git: merged by union)
 *   .cadycam/polls/<pollId>/_closed.json           the poll was closed (by whom, when)
 * The path of a page is chosen at its creation (from its title) and kept when it is renamed: two people never rename
 * the same file.
 *
 * Wiki of a document (lot 9): one page per part or assembly (`doc`: its project id, page id `w-<docId>`), its text in
 *   wiki/<name of the document>.md                 (plain Markdown, same metadata file as a discussion page)
 * and its history in the metadata: who, when, size, and the hash of a content object `{ "page.json": { text } }` of
 * that revision (written by the interface before the operation: `.cadycam/objects/…` of the folder, objects of the
 * online project), so that any revision can be read again and restored. Online, a page is one team item with its text (`page`), a vote one item (`vote`), a closing one item
 * (`poll`).
 *
 * A poll is a fenced block of a page:
 *   ```poll
 *   id: frame-material
 *   question: Which material for the frame?
 *   options:
 *     - Steel S235
 *     - Aluminium 6060
 *   multiple: false
 *   closes: 2027-01-15
 *   anonymous: false       (true: the names of the voters are not shown)
 *   voters: all            (managers: only the owner and the admins vote)
 *   by: Alice              (author of the poll: closes it, edits it while nobody voted)
 *   task: t1abc            (or proposal: <docId>/<branch>)
 *   ```
 * or the same fields as a JSON object. A vote names the options it chooses (by their text). The interface writes and
 * reads this block through a form (pollBlock / setPollBlock): the user never sees it.
 */

export interface Page {
  format: number;
  /** Stable id (file name of its metadata, key of its comment thread). */
  id: string;
  title: string;
  /** Path of the Markdown file, relative to the project folder (`discussion/….md`). */
  path: string;
  author: string;
  created: string;
  updatedBy: string;
  updated: string;
  text: string;
  /** Wiki page of this document (project document id); absent: a discussion page. */
  doc?: string;
  /** Revisions of the text, oldest first (wiki pages; at most MAX_REVISIONS, the oldest dropped). */
  history?: PageRevision[];
}

/** One saved text of a page: who, when, its size, the content object holding it (`page.json`). */
export interface PageRevision {
  by: string;
  at: string;
  /** Characters of the text. */
  size: number;
  /** Hash of the content object of this text (absent: not kept, it cannot be restored). */
  rev?: string;
  /** This revision brings back the text of the revision saved at that date. */
  restored?: string;
}

export interface PollDef {
  id: string;
  question: string;
  options: string[];
  multiple: boolean;
  /** ISO date (a day: the poll closes at the end of it, UTC). */
  closes?: string;
  /** Names of the voters hidden in the interface (the votes stay one file or item per member). */
  anonymous?: boolean;
  /** Who votes: every member (default) or the owner and the admins only. */
  voters?: "all" | "managers";
  /** Author of the poll (closes it; edits it while nobody voted). */
  by?: string;
  task?: string;
  proposal?: string;
}

export interface Vote {
  format: number;
  poll: string;
  member: string;
  /** Options chosen, by their text (empty: the vote is withdrawn). */
  choices: string[];
  at: string;
}

export interface PollClosing {
  format: number;
  poll: string;
  by: string;
  at: string;
}

export const DISCUSSION_DIR = "discussion";
export const WIKI_DIR = "wiki";
export const MAX_REVISIONS = 100;
/** Page id of the wiki of a document. */
export const wikiPageId = (docId: string): string => `w-${docId}`;
export const pageMetaFile = (id: string) => `.cadycam/discussion/${id}.json`;
export const PAGE_IDS_FILE = ".cadycam/discussion/ids.txt";
export const voteFile = (poll: string, member: string) => `.cadycam/polls/${poll}/${memberFileName(member)}.json`;
export const votersFile = (poll: string) => `.cadycam/polls/${poll}/voters.txt`;
export const pollClosedFile = (poll: string) => `.cadycam/polls/${poll}/_closed.json`;

/** File-safe, reversible form of a member name (every character outside `[A-Za-z0-9-]` as `_hh`): never `_closed`. */
export const memberFileName = (name: string): string =>
  [...new TextEncoder().encode(name)].map((b) => (/[A-Za-z0-9-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `_${b.toString(16).padStart(2, "0")}`)).join("");

/** Key of a vote (team item, file): `<pollId>-<member file name>`. */
export const voteKey = (poll: string, member: string): string => `${poll}-${memberFileName(member)}`;

/** Node of the comment thread of a page (team.ts `addComment`). */
export const pageNode = (id: string): string => `page:${id}`;
export const pageOfNode = (node: string): string | null => (node.startsWith("page:") ? node.slice(5) : null);

export const validPageId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,66}$/.test(id);
export const validPollId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

const MAX_TITLE = 200;
export const MAX_PAGE_TEXT = 200_000;
const MAX_OPTIONS = 30;
const MAX_OPTION = 200;

/** Lines of a list file (`ids.txt`, `voters.txt`): a union merge may repeat a line or leave a blank one. */
export const listLines = (text: string): string[] => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
export const listText = (items: Iterable<string>): string => `${[...new Set(items)].sort().join("\n")}\n`;

export function readPage(raw: unknown, text?: string): Page {
  const p = raw as Partial<Page> | null;
  if (!p || !validPageId(p.id) || typeof p.path !== "string") throw new ProjectError("bad-format", "page");
  return {
    format: p.format ?? PROJECT_FORMAT,
    id: p.id,
    title: String(p.title ?? p.id),
    path: p.path,
    author: String(p.author ?? ""),
    created: String(p.created ?? ""),
    updatedBy: String(p.updatedBy ?? p.author ?? ""),
    updated: String(p.updated ?? p.created ?? ""),
    text: text ?? String(p.text ?? ""),
    ...(typeof p.doc === "string" && p.doc ? { doc: p.doc } : {}),
    ...(Array.isArray(p.history) ? { history: p.history.map(readRevision).filter((r): r is PageRevision => !!r).slice(-MAX_REVISIONS) } : {}),
  };
}

const isHash = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

function readRevision(raw: unknown): PageRevision | null {
  const r = raw as Partial<PageRevision> | null;
  if (!r || typeof r.by !== "string" || typeof r.at !== "string") return null;
  return { by: r.by, at: r.at, size: Number(r.size) || 0, ...(isHash(r.rev) ? { rev: r.rev } : {}), ...(typeof r.restored === "string" && r.restored ? { restored: r.restored } : {}) };
}

export function readVote(raw: unknown): Vote {
  const v = raw as Partial<Vote> | null;
  if (!v || !validPollId(v.poll) || typeof v.member !== "string" || !Array.isArray(v.choices)) throw new ProjectError("bad-format", "vote");
  return { format: v.format ?? PROJECT_FORMAT, poll: v.poll, member: v.member, choices: v.choices.filter((c): c is string => typeof c === "string"), at: String(v.at ?? "") };
}

export function readClosing(raw: unknown): PollClosing {
  const c = raw as Partial<PollClosing> | null;
  if (!c || !validPollId(c.poll)) throw new ProjectError("bad-format", "poll");
  return { format: c.format ?? PROJECT_FORMAT, poll: c.poll, by: String(c.by ?? ""), at: String(c.at ?? "") };
}

/** Path of a new page: `discussion/<slug of the title>.md` (a wiki page: `wiki/…`), made unique against the other pages. */
export function pagePath(t: Team, title: string, dir = DISCUSSION_DIR): string {
  const base =
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "page";
  const used = new Set(Object.values(t.pages ?? {}).map((p) => p.path.toLowerCase()));
  for (let i = 1; ; i++) {
    const path = `${dir}/${base}${i > 1 ? `-${i}` : ""}.md`;
    if (!used.has(path.toLowerCase())) return path;
  }
}

/** Path of a page read from a file: under `discussion/` or `wiki/`, relative, a `.md`. */
export const validPagePath = (path: unknown): path is string =>
  typeof path === "string" && (path.startsWith(`${DISCUSSION_DIR}/`) || path.startsWith(`${WIKI_DIR}/`)) && path.endsWith(".md") && !path.split("/").some((s) => s === ".." || s === "." || s === "") && !/[\\:]/.test(path) && path.length <= 200;

// --- Polls in the Markdown ------------------------------------------------------------------------------------------------------

/** Fenced ```poll blocks of a page (an unreadable block is left out: the page shows it as code). */
export function pollsOf(text: string): PollDef[] {
  const out: PollDef[] = [];
  const re = new RegExp(POLL_RE.source, POLL_RE.flags);
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const p = parsePoll(m[1] ?? "");
    if (p && !out.some((x) => x.id === p.id)) out.push(p);
  }
  return out;
}

/** Body of a ```poll block: a JSON object, or `key: value` lines with the options as `- item` lines. */
export function parsePoll(body: string): PollDef | null {
  let raw: Record<string, unknown> = {};
  const src = body.trim();
  if (src.startsWith("{")) {
    try {
      raw = JSON.parse(src) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else {
    let list: string | null = null;
    for (const line of src.split(/\r?\n/)) {
      const item = /^\s*-\s+(.*)$/.exec(line);
      if (item && list) {
        (raw[list] as string[]).push(unquote(item[1]!));
        continue;
      }
      const kv = /^\s*([A-Za-z]+)\s*:\s*(.*)$/.exec(line);
      if (!kv) continue;
      const key = kv[1]!;
      const value = kv[2]!.trim();
      if (!value) {
        raw[key] = [];
        list = key;
      } else {
        list = null;
        raw[key] = value.startsWith("[") ? value.slice(1, value.endsWith("]") ? -1 : undefined).split(",").map((s) => unquote(s.trim())).filter(Boolean) : unquote(value);
      }
    }
  }
  const id = String(raw.id ?? "");
  if (!validPollId(id)) return null;
  const options = (Array.isArray(raw.options) ? raw.options : [])
    .map((o) => String(o).trim().slice(0, MAX_OPTION))
    .filter(Boolean)
    .filter((o, i, a) => a.indexOf(o) === i)
    .slice(0, MAX_OPTIONS);
  if (options.length < 2) return null;
  const multiple = raw.multiple === true || raw.multiple === "true" || raw.multiple === "yes";
  const closes = typeof raw.closes === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw.closes) ? raw.closes : undefined;
  const anonymous = raw.anonymous === true || raw.anonymous === "true" || raw.anonymous === "yes";
  return {
    id,
    question: String(raw.question ?? "").trim().slice(0, 500),
    options,
    multiple,
    ...(closes ? { closes } : {}),
    ...(anonymous ? { anonymous } : {}),
    ...(raw.voters === "managers" ? { voters: "managers" as const } : {}),
    ...(typeof raw.by === "string" && raw.by.trim() ? { by: raw.by.trim().slice(0, 200) } : {}),
    ...(typeof raw.task === "string" && raw.task ? { task: raw.task } : {}),
    ...(typeof raw.proposal === "string" && raw.proposal ? { proposal: raw.proposal } : {}),
  };
}

const unquote = (s: string): string => {
  const m = /^"(.*)"$/.exec(s);
  if (m) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return m[1]!;
    }
  }
  return s.replace(/^'(.*)'$/, "$1");
};

/** A value of the block on one line, quoted when it could be read otherwise (`: `, `#`, quotes, brackets, spaces around). */
const yamlValue = (v: string): string => {
  const one = v.replace(/[\r\n]+/g, " ");
  return /^[\s"'[{\-]|[\s]$|: |#|^(true|false|yes|no)$/i.test(one) || !one ? JSON.stringify(one) : one;
};

/** Fenced block of a poll (the format pollsOf reads back): what the form writes into the page. */
export function pollBlock(p: PollDef): string {
  const lines = ["```poll", `id: ${p.id}`, `question: ${yamlValue(p.question)}`, "options:", ...p.options.map((o) => `  - ${yamlValue(o)}`), `multiple: ${p.multiple ? "true" : "false"}`];
  if (p.closes) lines.push(`closes: ${p.closes}`);
  if (p.anonymous) lines.push("anonymous: true");
  if (p.voters === "managers") lines.push("voters: managers");
  if (p.by) lines.push(`by: ${yamlValue(p.by)}`);
  if (p.task) lines.push(`task: ${p.task}`);
  if (p.proposal) lines.push(`proposal: ${p.proposal}`);
  lines.push("```");
  return lines.join("\n");
}

const POLL_RE = /^```poll[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;

/**
 * Page text with the block of poll `id` replaced by `def` (null: removed); a poll not in the text is added at its end.
 */
export function setPollBlock(text: string, id: string, def: PollDef | null): string {
  let found = false;
  const out = text.replace(POLL_RE, (all, body: string) => {
    if (found || parsePoll(body)?.id !== id) return all;
    found = true;
    return def ? pollBlock(def) : "";
  });
  if (found || !def) return found ? out.replace(/\n{3,}/g, "\n\n") : out;
  return `${text.replace(/\s*$/, "")}${text.trim() ? "\n\n" : ""}${pollBlock(def)}\n`;
}

/** Who may vote on a poll (managers only, or every member). */
export const mayVote = (p: Project | undefined, def: PollDef, user: string): boolean => def.voters !== "managers" || (!!p && isManager(p, user));

/** Who may close a poll: its author, the author of its page, an owner or admin. */
export const mayClosePoll = (p: Project | undefined, page: Page, def: PollDef, user: string): boolean => (def.by ? def.by === user : false) || page.author === user || (!!p && isManager(p, user));

/** End of the poll: its date (a day alone: the end of that day, UTC). */
export const closesAt = (p: PollDef): string | undefined => (p.closes ? (p.closes.length === 10 ? `${p.closes}T23:59:59.999Z` : p.closes) : undefined);

export function pollClosed(t: Team | undefined, p: PollDef, now: string): boolean {
  if (t?.closings?.[p.id]) return true;
  const end = closesAt(p);
  return !!end && Date.parse(now) > Date.parse(end);
}

/** Page and definition of a poll (first page that has it). */
export function findPoll(t: Team | undefined, poll: string, page?: string): { page: Page; poll: PollDef } | null {
  const pages = page ? [t?.pages?.[page]].filter((x): x is Page => !!x) : Object.values(t?.pages ?? {});
  for (const pg of pages) {
    const def = pollsOf(pg.text).find((x) => x.id === poll);
    if (def) return { page: pg, poll: def };
  }
  return null;
}

export interface PollResult {
  counts: Record<string, number>;
  voters: number;
  /** Options chosen by each member. */
  votes: Record<string, string[]>;
}

/** Counts of a poll: a choice no longer among the options (edited) is not counted. */
export function pollResult(t: Team | undefined, p: PollDef): PollResult {
  const counts: Record<string, number> = Object.fromEntries(p.options.map((o) => [o, 0]));
  const votes: Record<string, string[]> = {};
  for (const v of Object.values(t?.votes ?? {})) {
    if (v.poll !== p.id) continue;
    const ok = v.choices.filter((c) => c in counts);
    const kept = p.multiple ? ok : ok.slice(0, 1);
    if (!kept.length) continue;
    votes[v.member] = kept;
    for (const c of kept) counts[c]!++;
  }
  return { counts, voters: Object.keys(votes).length, votes };
}

// --- Operations ----------------------------------------------------------------------------------------------------------------

const none = (t: Team): TeamResult => ({ team: t, tasks: [], threads: [], index: false });

const cleanTitle = (s: unknown): string => {
  const v = String(s ?? "").trim();
  if (!v || v.length > MAX_TITLE) throw new ProjectError("bad-format", "title");
  return v;
};
const cleanText = (s: unknown): string => {
  const v = String(s ?? "");
  if (v.length > MAX_PAGE_TEXT) throw new ProjectError("bad-format", "text");
  return v;
};

export function createPage(t: Team, input: { id: string; title: string; text?: string; doc?: string; rev?: string }, actor: Actor): TeamResult {
  if (!validPageId(input.id)) throw new ProjectError("bad-format", "page");
  if (t.pages?.[input.id]) throw new ProjectError("duplicate-page", input.id);
  if (input.doc !== undefined && input.id !== wikiPageId(input.doc)) throw new ProjectError("bad-format", "page");
  const title = cleanTitle(input.title);
  const text = cleanText(input.text ?? (input.doc ? "" : `# ${title}\n`));
  const page: Page = { format: PROJECT_FORMAT, id: input.id, title, path: pagePath(t, title, input.doc ? WIKI_DIR : DISCUSSION_DIR), author: actor.user, created: actor.now, updatedBy: actor.user, updated: actor.now, text };
  if (input.doc) {
    page.doc = input.doc;
    page.history = text ? [revision(text, actor, input.rev)] : [];
  }
  return { ...none({ ...t, pages: { ...(t.pages ?? {}), [page.id]: page } }), pages: [page.id] };
}

const revision = (text: string, actor: Actor, rev?: string, restored?: string): PageRevision => ({ by: actor.user, at: actor.now, size: text.length, ...(isHash(rev) ? { rev } : {}), ...(restored ? { restored } : {}) });

/**
 * Text or title changed by any member (a wiki: the last one wins; git keeps the history). A wiki page also records the
 * revision (`rev`: hash of the content object of the new text; `restored`: date of the revision brought back).
 */
export function updatePage(t: Team, id: string, patch: { title?: string; text?: string; rev?: string; restored?: string }, actor: Actor): TeamResult {
  const cur = t.pages?.[id];
  if (!cur) throw new ProjectError("unknown-page", id);
  const next: Page = { ...cur, updatedBy: actor.user, updated: actor.now };
  if (patch.title !== undefined) next.title = cleanTitle(patch.title);
  if (patch.text !== undefined) next.text = cleanText(patch.text);
  if (cur.doc && patch.text !== undefined && patch.text !== cur.text) next.history = [...(cur.history ?? []), revision(next.text, actor, patch.rev, patch.restored)].slice(-MAX_REVISIONS);
  return { ...none({ ...t, pages: { ...t.pages, [id]: next } }), pages: [id] };
}

/** Vote of the actor (rewritten: a new vote replaces the old one; no choice withdraws it). */
export function castVote(t: Team, input: { poll: string; page?: string; choices: string[] }, actor: Actor, p?: Project): TeamResult {
  const found = findPoll(t, input.poll, input.page);
  if (!found) throw new ProjectError("unknown-poll", input.poll);
  const { poll } = found;
  if (pollClosed(t, poll, actor.now)) throw new ProjectError("poll-closed", poll.id);
  if (p && !mayVote(p, poll, actor.user)) throw new ProjectError("forbidden", poll.id);
  const choices = [...new Set((input.choices ?? []).map(String))];
  if (choices.some((c) => !poll.options.includes(c))) throw new ProjectError("bad-format", "choices");
  if (!poll.multiple && choices.length > 1) throw new ProjectError("bad-format", "choices");
  const vote: Vote = { format: PROJECT_FORMAT, poll: poll.id, member: actor.user, choices, at: actor.now };
  const key = voteKey(poll.id, actor.user);
  return { ...none({ ...t, votes: { ...(t.votes ?? {}), [key]: vote } }), votes: [key] };
}

/** Closed by its author, the author of its page or an owner (after its date it is closed anyway). */
export function closePoll(t: Team, p: Project, input: { poll: string; page?: string }, actor: Actor): TeamResult {
  const found = findPoll(t, input.poll, input.page);
  if (!found) throw new ProjectError("unknown-poll", input.poll);
  if (!mayClosePoll(p, found.page, found.poll, actor.user)) throw new ProjectError("forbidden", input.poll);
  if (t.closings?.[input.poll]) return none(t);
  const c: PollClosing = { format: PROJECT_FORMAT, poll: input.poll, by: actor.user, at: actor.now };
  return { ...none({ ...t, closings: { ...(t.closings ?? {}), [c.poll]: c } }), closings: [c.poll] };
}

/** Wiki page of a document (none yet: null). */
export const wikiOf = (t: Team | undefined, docId: string): Page | null => t?.pages?.[wikiPageId(docId)] ?? null;

/** Discussion pages only (the wiki pages of the documents are shown with their document). */
export const discussionPages = (t: Team | undefined): Page[] => livePages(t).filter((p) => !p.doc);

/** Content object of a revision of a page (its hash is the `rev` of the revision). */
export const revisionObject = (text: string) => ({ format: "cadycam.object" as const, kind: "page", ext: ".md", files: { "page.json": { text } } });
/** Text of a revision object (null: not one). */
export const revisionText = (obj: { files?: Record<string, unknown> } | null | undefined): string | null => {
  const f = obj?.files?.["page.json"] as { text?: unknown } | undefined;
  return typeof f?.text === "string" ? f.text : null;
};

export interface SearchHit {
  kind: "doc" | "wiki" | "page";
  /** Document id (doc, wiki) or page id. */
  id: string;
  title: string;
  /** Words around the first match of the text (empty: the title matched). */
  snippet: string;
}

/** Text of a page without its Markdown marks (pictures left out, links as their text), on one line. */
export const plainText = (text: string): string =>
  text
    .replace(/```poll[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|[-*+]\s+\[[ xX]\]|[-*+>]|\d+\.)\s*/gm, "")
    .replace(/[*_`~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const fold = (s: string): string => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Search of the Project panel: documents (name, number, path), wiki pages (title and text, under their document) and
 * discussion pages (title and text). Every word must be found (accents and case ignored).
 */
export function searchProject(p: Project, t: Team | undefined, query: string, max = 50): SearchHit[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = (s: string) => words.every((w) => s.includes(w));
  const snippet = (text: string): string => {
    const plain = plainText(text);
    const f = fold(plain);
    const i = Math.min(...words.map((w) => f.indexOf(w)).filter((x) => x >= 0));
    if (!Number.isFinite(i)) return "";
    // From the start of a word, about 40 characters before the match.
    let a = Math.max(0, i - 40);
    while (a > 0 && a < i && plain[a - 1] !== " ") a++;
    return `${a > 0 ? "…" : ""}${plain.slice(a, i + 80).trim()}${i + 80 < plain.length ? "…" : ""}`;
  };
  const out: SearchHit[] = [];
  for (const d of p.documents) {
    const wiki = wikiOf(t, d.id);
    const head = fold(`${d.name} ${d.number?.code ?? ""} ${d.path}`);
    if (all(head)) out.push({ kind: "doc", id: d.id, title: d.name, snippet: "" });
    else if (wiki && all(`${head} ${fold(plainText(wiki.text))}`)) out.push({ kind: "wiki", id: d.id, title: d.name, snippet: snippet(wiki.text) });
  }
  for (const pg of discussionPages(t)) {
    const title = fold(pg.title);
    if (all(title)) out.push({ kind: "page", id: pg.id, title: pg.title, snippet: "" });
    else if (all(`${title} ${fold(plainText(pg.text))}`)) out.push({ kind: "page", id: pg.id, title: pg.title, snippet: snippet(pg.text) });
  }
  return out.slice(0, max);
}

export const livePages = (t: Team | undefined): Page[] => Object.values(t?.pages ?? {}).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
