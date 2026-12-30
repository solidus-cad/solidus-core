import { parsePoll, type PollDef } from "../engine/index.ts";

/**
 * Small Markdown renderer of the discussion pages (no dependency): headings, paragraphs, lists and task lists, quotes,
 * rules, fenced code, simple tables, emphasis, inline code, links, pictures of the project, mentions. Safe by
 * construction: every character of the source is escaped first and only the tags written here come out; raw HTML of
 * the source shows as text; no attribute ever comes from the source but escaped text in `href`, `data-*`, `alt`.
 *
 * - Links: http(s) and mailto only (opened in a new tab); `javascript:`, `data:` and the rest show their label alone.
 *   `[[Name]]` and links to a document path or `doc:<id>` become links to that document or page (data attributes,
 *   handled by the view).
 * - Pictures: `![alt](obj:<sha256>)` only, a picture pasted or dropped into the page and kept as a content object of
 *   the project (its data URL comes from `links.image`, checked: png, jpeg, gif or webp in base64). Any other source
 *   (`https:`, `data:`…) shows as a link or as its text: a page never loads a picture from elsewhere.
 * - Mentions: `@Name` or `@[Name with spaces]` of a member of the project.
 *
 * ```poll blocks come out as their own blocks (the view draws the widget).
 */

export type MdBlock = { kind: "html"; html: string } | { kind: "poll"; poll: PollDef | null; source: string };

export interface MdLinks {
  /** Document id of a name (`[[Bride]]`) or of a project path (`parts/Bride.vpart`). */
  doc(nameOrPath: string): string | null;
  /** Page id of a page title. */
  page(title: string): string | null;
  /** Data URL of a picture of the project (null: unknown or still loading). */
  image?(hash: string): string | null;
  /** Name of the member mentioned (as the project writes it), null if nobody has it. */
  member?(name: string): string | null;
  /** Name of the current user (its mentions are marked). */
  me?: string;
  /** A document link (`[[Bride]]`) is followed by 📖, which opens its wiki (the name opens the document). */
  wiki?: boolean;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Data URL of a picture accepted on a page: png, jpeg, gif or webp, base64 only (nothing that could run). */
export const safeImageUrl = (url: string | null | undefined): string | null =>
  url && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url) ? url : null;

export const isObjectHash = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);

// Links, pictures, document links and mentions (each a group).
const INLINE_RE = /(!?)\[([^\]]{0,500})\]\(([^)\s]{1,2000})\)|\[\[([^\]]{1,200})\]\]|(^|[\s(])@(?:\[([^\]\n]{1,80})\]|([\p{L}\p{N}_.-]{1,40}))/gu;

/** Inline Markdown of a source line. */
function inline(src: string, links: MdLinks): string {
  // Code spans first: their content is not formatted.
  const parts = src.split(/(`[^`]+`)/);
  return parts
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
      let out = "";
      const re = new RegExp(INLINE_RE.source, INLINE_RE.flags);
      let last = 0;
      for (let m = re.exec(part); m; m = re.exec(part)) {
        if (m[5] !== undefined) {
          // Mention: the space or bracket before it stays text.
          const name = (m[6] ?? m[7] ?? "").trim();
          const who = links.member?.(name) ?? null;
          if (!who) continue;
          out += emphasis(esc(part.slice(last, m.index + m[5].length)));
          last = m.index + m[0].length;
          out += `<span class="prj-md-mention${who === links.me ? " me" : ""}" data-member="${esc(who)}">@${esc(who)}</span>`;
          continue;
        }
        out += emphasis(esc(part.slice(last, m.index)));
        last = m.index + m[0].length;
        if (m[4] !== undefined) {
          const name = m[4].trim();
          const doc = links.doc(name);
          const page = doc ? null : links.page(name);
          out += doc
            ? `<a href="#" class="prj-md-doc" data-doc="${esc(doc)}">${esc(name)}</a>${links.wiki ? `<a href="#" class="prj-md-wiki" data-wiki="${esc(doc)}" title="Wiki" aria-label="Wiki ${esc(name)}">📖</a>` : ""}`
            : page ? `<a href="#" class="prj-md-page" data-page="${esc(page)}">${esc(name)}</a>` : `<span class="prj-md-missing">${esc(name)}</span>`;
          continue;
        }
        const href = m[3]!;
        if (m[1]) {
          // Picture: only one of the project.
          const hash = href.startsWith("obj:") ? href.slice(4) : "";
          const url = isObjectHash(hash) ? safeImageUrl(links.image?.(hash)) : null;
          if (url) out += `<img class="prj-md-img" src="${esc(url)}" alt="${esc(m[2]!)}" loading="lazy">`;
          else if (isObjectHash(hash)) out += `<span class="prj-md-img-wait" data-obj="${hash}">${esc(m[2] || "…")}</span>`;
          else out += `<span class="prj-md-missing">${esc(m[2] || href)}</span>`;
          continue;
        }
        const label = emphasis(esc(m[2]!));
        if (/^(https?:\/\/|mailto:)/i.test(href)) out += `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        else {
          const target = href.startsWith("doc:") ? href.slice(4) : decodeURIComponentSafe(href.replace(/^\.\//, ""));
          const doc = /^[a-z][a-z0-9+.-]*:/i.test(target) && !href.startsWith("doc:") ? null : links.doc(target);
          out += doc ? `<a href="#" class="prj-md-doc" data-doc="${esc(doc)}">${label}</a>` : label;
        }
      }
      return out + emphasis(esc(part.slice(last)));
    })
    .join("");
}

const decodeURIComponentSafe = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Bold, italic and strike on escaped text (`**x**`, `__x__`, `*x*`, `_x_`, `~~x~~`). */
const emphasis = (s: string): string =>
  s
    .replace(/\*\*(?=\S)(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__(?=\S)(.+?)__/g, "<strong>$1</strong>")
    .replace(/~~(?=\S)(.+?)~~/g, "<del>$1</del>")
    .replace(/(^|[^*\w])\*(?=\S)([^*]+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_(?=\S)([^_]+?)_(?!\w)/g, "$1<em>$2</em>");

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
const isTableSep = (line: string): boolean => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes("|");

export function renderMarkdown(text: string, links: MdLinks): MdBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let html = "";
  const flush = () => {
    if (html) blocks.push({ kind: "html", html });
    html = "";
  };
  let para: string[] = [];
  const endPara = () => {
    if (para.length) html += `<p>${para.map((l) => inline(l, links)).join("<br>")}</p>`;
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^```\s*([A-Za-z0-9_-]*)\s*$/.exec(line);
    if (fence) {
      endPara();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) body.push(lines[i++]!);
      i++;
      const source = body.join("\n");
      if (fence[1] === "poll") {
        flush();
        blocks.push({ kind: "poll", poll: parsePoll(source), source });
      } else html += `<pre><code>${esc(source)}</code></pre>`;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      endPara();
      html += `<h${h[1]!.length}>${inline(h[2]!.trim(), links)}</h${h[1]!.length}>`;
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      endPara();
      html += "<hr>";
      i++;
      continue;
    }
    // Table: a row of cells, a separator line, rows.
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      endPara();
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      html += `<table><thead><tr>${head.map((c) => `<th>${inline(c, links)}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? "", links)}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
      continue;
    }
    if (/^\s*>/.test(line)) {
      endPara();
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      html += `<blockquote>${q.map((l) => inline(l, links)).join("<br>")}</blockquote>`;
      continue;
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      endPara();
      const ordered = /\d/.test(li[1]!);
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]!);
        if (!m || /\d/.test(m[1]!) !== ordered) break;
        const task = /^\[( |x|X)\]\s+(.*)$/.exec(m[2]!);
        items.push(task ? `<li class="task"><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ${inline(task[2]!, links)}</li>` : `<li>${inline(m[2]!, links)}</li>`);
        i++;
      }
      html += ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`;
      continue;
    }
    if (!line.trim()) {
      endPara();
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  endPara();
  flush();
  return blocks;
}

/** Pictures of the project a text shows (`![…](obj:<hash>)`). */
export const imagesOf = (text: string): string[] => [...new Set([...text.matchAll(/!\[[^\]]{0,500}\]\(obj:([0-9a-f]{64})\)/g)].map((m) => m[1]!))];

/** Members mentioned in a text (`@Name`, `@[Name]`), among `members`. */
export function mentionsOf(text: string, members: string[]): string[] {
  const low = new Map(members.map((m) => [m.toLowerCase(), m]));
  const out = new Set<string>();
  const src = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  for (const m of src.matchAll(/(^|[\s(])@(?:\[([^\]\n]{1,80})\]|([\p{L}\p{N}_.-]{1,40}))/gu)) {
    const who = low.get((m[2] ?? m[3] ?? "").trim().toLowerCase());
    if (who) out.add(who);
  }
  return [...out];
}

/** How a member is written in a mention. */
export const mentionOf = (name: string): string => (/^[\p{L}\p{N}_.-]+$/u.test(name) ? `@${name}` : `@[${name}]`);

// --- Editor: poll blocks out of sight -----------------------------------------------------------------------------------------

/** Line standing for a poll in the editor (the block itself is kept aside and written back on saving). */
export const pollToken = (id: string, question: string): string => `{{poll:${id}}} ${question.replace(/[\r\n]+/g, " ").slice(0, 80)}`;
const TOKEN_RE = /^\{\{poll:([A-Za-z0-9_-]{1,64})\}\}.*$/gm;

/** Text for the editor: each ```poll block becomes one line `{{poll:id}} question`; the blocks by id. */
export function toEditor(text: string): { text: string; blocks: Record<string, string> } {
  const blocks: Record<string, string> = {};
  const out = text.replace(/^```poll[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm, (all, body: string) => {
    const p = parsePoll(body);
    if (!p || blocks[p.id]) return all;
    blocks[p.id] = all;
    return pollToken(p.id, p.question || p.id);
  });
  return { text: out, blocks };
}

/** Text to save: every poll line back to its block (a line whose poll is unknown stays as it is). */
export const fromEditor = (text: string, blocks: Record<string, string>): string => text.replace(TOKEN_RE, (all, id: string) => blocks[id] ?? all);

// --- Editor: formatting commands ---------------------------------------------------------------------------------------------

export interface Edit {
  text: string;
  start: number;
  end: number;
}

/** Selection wrapped in `before` / `after` (no selection: `placeholder` selected between them). */
export function wrap(e: Edit, before: string, after: string, placeholder: string): Edit {
  const sel = e.text.slice(e.start, e.end) || placeholder;
  const text = e.text.slice(0, e.start) + before + sel + after + e.text.slice(e.end);
  return { text, start: e.start + before.length, end: e.start + before.length + sel.length };
}

/** Each line of the selection starts with `prefix` (`n` in it: numbered from 1); again: taken off. */
export function prefixLines(e: Edit, prefix: string): Edit {
  const from = e.text.lastIndexOf("\n", e.start - 1) + 1;
  const toNl = e.text.indexOf("\n", e.end);
  const to = toNl < 0 ? e.text.length : toNl;
  const lines = e.text.slice(from, to).split("\n");
  const plain = prefix.replace("n", "1");
  const has = lines.every((l) => (prefix.includes("n") ? /^\d+\. /.test(l) : l.startsWith(plain)));
  const next = lines.map((l, k) => (has ? l.replace(prefix.includes("n") ? /^\d+\. / : plain, "") : prefix.replace("n", String(k + 1)) + l)).join("\n");
  const text = e.text.slice(0, from) + next + e.text.slice(to);
  return { text, start: from, end: from + next.length };
}

/** `snippet` put at the cursor (on its own lines when `block`), the cursor after it or on `select` in it. */
export function insert(e: Edit, snippet: string, block = false, select?: string): Edit {
  let s = snippet;
  if (block) {
    const before = e.text.slice(0, e.start);
    if (before && !before.endsWith("\n\n")) s = (before.endsWith("\n") ? "\n" : "\n\n") + s;
    const after = e.text.slice(e.end);
    if (!after.startsWith("\n")) s += "\n";
  }
  const text = e.text.slice(0, e.start) + s + e.text.slice(e.end);
  const k = select ? s.indexOf(select) : -1;
  return k >= 0 ? { text, start: e.start + k, end: e.start + k + select!.length } : { text, start: e.start + s.length, end: e.start + s.length };
}
