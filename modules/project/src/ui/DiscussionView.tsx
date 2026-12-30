import { createEffect, createMemo, createSignal, For, Index, onCleanup, Show } from "solid-js";
import { docAtPath } from "@app/docfiles/fs.ts";
import { activate } from "@app/workspace.ts";
import {
  closesAt,
  documentAt,
  discussionPages,
  isManager,
  MAIN,
  mayClosePoll,
  mayVote,
  pageNode,
  pollClosed,
  pollResult,
  pollsOf,
  setPollBlock,
  type Page,
  type PollDef,
} from "../engine/index.ts";
import { imageUrl, putImage } from "./images.ts";
import { openWiki } from "./wiki.ts";
import { fromEditor, insert, mentionOf, mentionsOf, pollToken, prefixLines, renderMarkdown, toEditor, wrap, type Edit, type MdLinks } from "./markdown.ts";
import { branchLabel, busy, currentUser, fullPath, nowIso, openBranch, project, requests, run, setMessage } from "./store.ts";
import { newTeamId, team } from "./team-store.ts";
import { Thread } from "./TasksView.tsx";
import { MoreMenu } from "./ModerationView.tsx";
import { canModerate, isPageHidden } from "./moderation.ts";
import { tt } from "./texts.ts";

/**
 * Discussion of the project (Project panel): Markdown pages of `discussion/` (architecture notes, decisions, general
 * threads), each with a preview, an editor (toolbar, Write / Preview, pictures pasted or dropped, mentions, draft kept
 * when closed unsaved), its comment thread and its polls (made with a form; the ```poll block stays inside the page
 * but out of sight: a widget with bars, counts, my vote). Free for everyone, local folder, git or online project.
 */

const [selected, setSelected] = createSignal<string | null>(null);
const [open, setOpen] = createSignal(false);
export { selected as selectedPage, setSelected as selectPage };

/** Discussion pages (the wiki pages of the documents are opened from their document). */
export const pages = (): Page[] => discussionPages(team());

export async function createPage(title: string, text?: string): Promise<string | null> {
  const id = newTeamId("p");
  return (await run({ type: "page", page: { id, title, ...(text !== undefined ? { text } : {}) } })) ? id : null;
}
export const savePage = (id: string, patch: { title?: string; text?: string }) => run({ type: "page-update", id, ...patch });
export const vote = (poll: string, page: string, choices: string[]) => run({ type: "vote", poll, page, choices });
export const closePoll = (poll: string, page: string) => run({ type: "poll-close", poll, page });

/** Writes a poll into a page (new: at its end; known: its block replaced). No page: the page « Polls », made if needed. */
export async function savePoll(def: PollDef, pageId?: string | null): Promise<string | null> {
  let id = pageId ?? pages().find((p) => p.title === tt("poll.page"))?.id ?? null;
  if (!id) id = await createPage(tt("poll.page"), `# ${tt("poll.page")}\n`);
  const pg = id ? pages().find((p) => p.id === id) : undefined;
  if (!pg) return null;
  return (await savePage(pg.id, { text: setPollBlock(pg.text, def.id, def) })) ? pg.id : null;
}

/** Ticks every 30 s: a poll whose date has passed shows closed without reloading. */
const [clock, setClock] = createSignal(nowIso());
let ticking = false;
const now = (): string => {
  if (!ticking && typeof window !== "undefined") {
    ticking = true;
    setInterval(() => setClock(nowIso()), 30_000);
  }
  return clock();
};

const members = (): string[] => project()?.members.map((m) => m.name) ?? [];
const canManage = () => !!project() && isManager(project()!, currentUser());

/** Opens a project document (already open: its tab). */
export function openDoc(docId: string): void {
  const d = project()?.documents.find((x) => x.id === docId);
  if (!d) return;
  const id = docAtPath(fullPath(d.path));
  if (id) activate(id);
  else void openBranch(d.id, MAIN);
}

export const links = (): MdLinks => ({
  wiki: true,
  doc: (s) => {
    const p = project();
    if (!p) return null;
    const lower = s.toLowerCase();
    return p.documents.find((d) => d.id === s || d.name.toLowerCase() === lower)?.id ?? documentAt(p, s)?.id ?? null;
  },
  page: (s) => pages().find((x) => x.title.toLowerCase() === s.toLowerCase())?.id ?? null,
  image: imageUrl,
  member: (s) => members().find((m) => m.toLowerCase() === s.toLowerCase()) ?? null,
  me: currentUser(),
});

// --- Mentions: pages that name me, changed by someone else since I last opened them -------------------------------------------

const SEEN_KEY = () => `cad.project.seen.${project()?.id ?? ""}`;
const readSeen = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY()) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
};
const [seenVersion, setSeenVersion] = createSignal(0);
function markSeen(pg: Page): void {
  try {
    localStorage.setItem(SEEN_KEY(), JSON.stringify({ ...readSeen(), [pg.id]: pg.updated }));
  } catch {
    /* private browsing: the mark comes back */
  }
  setSeenVersion((n) => n + 1);
}
/** Pages that mention the current user and that someone else changed since they last opened them. */
export const unseenMentions = (): Page[] => {
  seenVersion();
  const me = currentUser();
  const seen = readSeen();
  return pages().filter((p) => p.updatedBy !== me && seen[p.id] !== p.updated && mentionsOf(p.text, members()).includes(me));
};

// --- Poll form -----------------------------------------------------------------------------------------------------------------

const requestKey = (r: { docId: string; branch: string }) => `${r.docId}/${r.branch}`;
const requestName = (key: string): string => {
  const r = requests().find((x) => requestKey(x) === key);
  return r ? `${r.docName} · ${r.message || branchLabel(r.branch, r.docId)}` : key;
};

/** Form of a poll: question, choices (added, removed, moved), one or several, end date, anonymous, who votes, request. */
export function PollForm(p: { initial?: PollDef; proposal?: string; onSubmit: (def: PollDef) => Promise<unknown> | void; onCancel: () => void }) {
  const init = p.initial;
  const [question, setQuestion] = createSignal(init?.question ?? "");
  const [options, setOptions] = createSignal<string[]>(init?.options ?? ["", ""]);
  const [multiple, setMultiple] = createSignal(init?.multiple ?? false);
  const [closes, setCloses] = createSignal(init?.closes?.slice(0, 10) ?? "");
  const [anonymous, setAnonymous] = createSignal(init?.anonymous ?? false);
  const [voters, setVoters] = createSignal<"all" | "managers">(init?.voters ?? "all");
  const [proposal, setProposal] = createSignal(init?.proposal ?? p.proposal ?? "");
  const [error, setError] = createSignal("");
  const clean = () => [...new Set(options().map((o) => o.trim()).filter(Boolean))];
  const setOption = (i: number, v: string) => setOptions((o) => o.map((x, k) => (k === i ? v : x)));
  const move = (i: number, d: number) =>
    setOptions((o) => {
      const n = [...o];
      const j = i + d;
      if (j < 0 || j >= n.length) return o;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  const submit = () => {
    const opts = clean();
    if (!question().trim() || opts.length < 2) return setError(tt("poll.form.invalid"));
    setError("");
    void p.onSubmit({
      id: init?.id ?? newTeamId("v"),
      question: question().trim().slice(0, 500),
      options: opts.map((o) => o.slice(0, 200)).slice(0, 30),
      multiple: multiple(),
      ...(closes() ? { closes: closes() } : {}),
      ...(anonymous() ? { anonymous: true } : {}),
      ...(voters() === "managers" ? { voters: "managers" as const } : {}),
      by: init?.by ?? currentUser(),
      ...(init?.task ? { task: init.task } : {}),
      ...(proposal() ? { proposal: proposal() } : {}),
    });
  };
  const pending = () => requests().filter((r) => r.state === "pending" || requestKey(r) === proposal());
  return (
    <form
      class="prj-poll-form"
      data-testid="prj-poll-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label class="prj-field">
        <span>{tt("poll.form.question")}</span>
        <input type="text" data-testid="prj-poll-question" maxLength={500} value={question()} onInput={(e) => (setQuestion(e.currentTarget.value), setError(""))} />
      </label>
      <fieldset>
        <legend>{tt("poll.form.choices")}</legend>
        <Index each={options()}>
          {(o, i) => (
            <div class="prj-poll-option">
              <input
                type="text"
                data-testid="prj-poll-option"
                aria-label={tt("poll.form.choice").replace("{n}", String(i + 1))}
                placeholder={tt("poll.form.choice").replace("{n}", String(i + 1))}
                maxLength={200}
                value={o()}
                onInput={(e) => (setOption(i, e.currentTarget.value), setError(""))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (i === options().length - 1 && o().trim()) setOptions((x) => [...x, ""]);
                  }
                }}
              />
              <button type="button" class="link-btn" title={tt("poll.form.up")} aria-label={tt("poll.form.up")} disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" class="link-btn" title={tt("poll.form.down")} aria-label={tt("poll.form.down")} disabled={i === options().length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
              <button type="button" class="link-btn" title={tt("poll.form.remove")} aria-label={tt("poll.form.remove")} disabled={options().length <= 2} onClick={() => setOptions((x) => x.filter((_, k) => k !== i))}>
                ✕
              </button>
            </div>
          )}
        </Index>
        <button type="button" class="link-btn" data-testid="prj-poll-add-option" disabled={options().length >= 30} onClick={() => setOptions((x) => [...x, ""])}>
          {tt("poll.form.add")}
        </button>
      </fieldset>
      <div class="prj-row">
        <label class="check">
          <input type="radio" name="prj-poll-kind" checked={!multiple()} onChange={() => setMultiple(false)} />
          <span>{tt("poll.form.single")}</span>
        </label>
        <label class="check">
          <input type="radio" name="prj-poll-kind" checked={multiple()} onChange={() => setMultiple(true)} />
          <span>{tt("poll.form.multi")}</span>
        </label>
      </div>
      <label class="prj-field">
        <span>{tt("poll.form.closes")}</span>
        <input type="date" data-testid="prj-poll-closes" value={closes()} onInput={(e) => setCloses(e.currentTarget.value)} />
      </label>
      <label class="check">
        <input type="checkbox" data-testid="prj-poll-anonymous" checked={anonymous()} onChange={(e) => setAnonymous(e.currentTarget.checked)} />
        <span>{tt("poll.form.anonymous")}</span>
      </label>
      <label class="prj-field">
        <span>{tt("poll.form.voters")}</span>
        <select data-testid="prj-poll-voters" value={voters()} onChange={(e) => setVoters(e.currentTarget.value as "all" | "managers")}>
          <option value="all">{tt("poll.form.all")}</option>
          <option value="managers">{tt("poll.form.managers")}</option>
        </select>
      </label>
      <Show when={pending().length || proposal()}>
        <label class="prj-field">
          <span>{tt("poll.form.request")}</span>
          <select data-testid="prj-poll-request" value={proposal()} onChange={(e) => setProposal(e.currentTarget.value)}>
            <option value="">{tt("poll.form.none")}</option>
            <For each={pending()}>{(r) => <option value={requestKey(r)}>{requestName(requestKey(r))}</option>}</For>
          </select>
        </label>
      </Show>
      <Show when={error()}>
        <p class="prj-error" role="alert">
          {error()}
        </p>
      </Show>
      <div class="prj-row">
        <button type="submit" class="btn" data-testid="prj-poll-submit" disabled={busy()}>
          {init ? tt("poll.form.save") : tt("poll.form.create")}
        </button>
        <button type="button" class="link-btn" onClick={() => p.onCancel()}>
          {tt("page.cancel")}
        </button>
      </div>
    </form>
  );
}

// --- Poll widget ---------------------------------------------------------------------------------------------------------------

export function PollWidget(p: { poll: PollDef; page: Page }) {
  const closed = () => pollClosed(team(), p.poll, now());
  const result = () => pollResult(team(), p.poll);
  const mine = () => result().votes[currentUser()] ?? [];
  const total = () => Math.max(1, result().voters);
  const allowed = () => mayVote(project() ?? undefined, p.poll, currentUser());
  const canClose = () => !closed() && mayClosePoll(project() ?? undefined, p.page, p.poll, currentUser());
  const canEdit = () => !closed() && !result().voters && ((p.poll.by ? p.poll.by === currentUser() : p.page.author === currentUser()) || canManage());
  const [changing, setChanging] = createSignal(false);
  const [sel, setSel] = createSignal<string[]>([]);
  const [editing, setEditing] = createSignal(false);
  const choosing = () => !closed() && allowed() && (changing() || !mine().length);
  createEffect(() => {
    if (choosing()) setSel(mine());
  });
  const pick = (o: string) => setSel((cur) => (p.poll.multiple ? (cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o]) : [o]));
  const send = (choices: string[]) => void vote(p.poll.id, p.page.id, choices).then((ok) => ok && setChanging(false));
  const closing = () => team()?.closings?.[p.poll.id];
  const task = () => (p.poll.task ? team()?.tasks[p.poll.task] : undefined);
  const pct = (o: string) => Math.round(((result().counts[o] ?? 0) / total()) * 100);
  return (
    <Show
      when={!editing()}
      fallback={
        <PollForm
          initial={p.poll}
          onCancel={() => setEditing(false)}
          onSubmit={(def) => savePoll(def, p.page.id).then((ok) => ok && setEditing(false))}
        />
      }
    >
      <div class="prj-poll" data-testid="prj-poll" data-poll={p.poll.id} classList={{ closed: closed() }}>
        <strong class="prj-poll-q">📊 {p.poll.question || p.poll.id}</strong>
        <ul>
          <For each={p.poll.options}>
            {(o) => (
              <li classList={{ mine: mine().includes(o) }}>
                <label class="check">
                  <Show when={choosing()} fallback={<span class="prj-poll-mark">{mine().includes(o) ? "✓" : ""}</span>}>
                    <input type={p.poll.multiple ? "checkbox" : "radio"} name={`prj-poll-${p.poll.id}`} checked={sel().includes(o)} disabled={busy()} onChange={() => pick(o)} />
                  </Show>
                  <span>{o}</span>
                </label>
                <span class="prj-poll-bar" title={`${result().counts[o] ?? 0}`}>
                  <span style={{ width: `${pct(o)}%` }} />
                </span>
                <span class="prj-poll-count" data-testid="prj-poll-count">
                  {result().counts[o] ?? 0}
                </span>
                <span class="prj-poll-pct">{pct(o)} %</span>
              </li>
            )}
          </For>
        </ul>
        <div class="prj-row">
          <Show when={choosing()}>
            <button class="btn" data-testid="prj-poll-vote" disabled={busy() || !sel().length} onClick={() => send(sel())}>
              {tt("poll.vote")}
            </button>
            <Show when={changing()}>
              <button class="link-btn" onClick={() => setChanging(false)}>
                {tt("page.cancel")}
              </button>
            </Show>
          </Show>
          <Show when={!choosing() && mine().length}>
            <span class="prj-poll-mine" data-testid="prj-poll-mine">
              {tt("poll.mine").replace("{choices}", mine().join(", "))}
            </span>
            <Show when={!closed()}>
              <button class="link-btn" data-testid="prj-poll-change" onClick={() => setChanging(true)}>
                {tt("poll.change")}
              </button>
              <button class="link-btn" disabled={busy()} onClick={() => send([])}>
                {tt("poll.withdraw")}
              </button>
            </Show>
          </Show>
          <Show when={!closed() && !allowed()}>
            <span class="prj-hint">{tt("poll.cannotVote")}</span>
          </Show>
        </div>
        <p class="prj-hint">
          {tt("poll.voters").replace("{n}", String(result().voters))}
          {` · ${p.poll.multiple ? tt("poll.multiple") : tt("poll.single")}`}
          {p.poll.anonymous ? ` · ${tt("poll.anonymous")}` : ""}
          {p.poll.voters === "managers" ? ` · ${tt("poll.managersOnly")}` : ""}
          {closing()
            ? ` · ${tt("poll.closedBy").replace("{who}", closing()!.by).replace("{date}", closing()!.at.slice(0, 10))}`
            : closed()
              ? ` · ${tt("poll.closedAt").replace("{date}", p.poll.closes!.slice(0, 10))}`
              : closesAt(p.poll)
                ? ` · ${tt("poll.closes").replace("{date}", p.poll.closes!.slice(0, 10))}`
                : ""}
          <Show when={task()}> · {tt("poll.task").replace("{task}", task()!.title)}</Show>
          <Show when={p.poll.proposal}> · {tt("poll.request").replace("{name}", requestName(p.poll.proposal!))}</Show>
        </p>
        <Show when={!p.poll.anonymous && Object.keys(result().votes).length}>
          <p class="prj-hint" data-testid="prj-poll-names">
            {Object.entries(result().votes)
              .map(([m, c]) => `${m} : ${c.join(", ")}`)
              .join(" · ")}
          </p>
        </Show>
        <div class="prj-row">
          <Show when={canEdit()}>
            <button class="link-btn" data-testid="prj-poll-edit" onClick={() => setEditing(true)}>
              {tt("poll.edit")}
            </button>
          </Show>
          <Show when={canClose()}>
            <button class="link-btn" data-testid="prj-poll-close" disabled={busy()} onClick={() => void closePoll(p.poll.id, p.page.id)}>
              {tt("poll.close")}
            </button>
          </Show>
        </div>
      </div>
    </Show>
  );
}

/** Polls attached to a change request (`proposal: <docId>/<branch>`), with a button to start one (requests list). */
export function RequestPolls(p: { docId: string; branch: string; open: boolean }) {
  const key = () => `${p.docId}/${p.branch}`;
  const polls = () => pages().flatMap((pg) => pollsOf(pg.text).filter((x) => x.proposal === key()).map((poll) => ({ poll, page: pg })));
  const [form, setForm] = createSignal(false);
  return (
    <div class="prj-cr-polls">
      <For each={polls()}>{(x) => <PollWidget poll={x.poll} page={x.page} />}</For>
      <Show
        when={form()}
        fallback={
          <Show when={p.open}>
            <button class="link-btn" data-testid="prj-cr-poll" onClick={() => setForm(true)}>
              📊 {tt("poll.attach")}
            </button>
          </Show>
        }
      >
        <PollForm proposal={key()} onCancel={() => setForm(false)} onSubmit={(def) => savePoll(def).then((id) => id && setForm(false))} />
      </Show>
    </div>
  );
}

/** Preview of a page: its Markdown, its polls as widgets; links open documents (📖: their wiki) and pages. */
export function Preview(p: { page: Page; text?: string }) {
  const blocks = createMemo(() => renderMarkdown(p.text ?? p.page.text, links()));
  const click = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a[data-doc], a[data-page], a[data-wiki]") as HTMLAnchorElement | null;
    if (!a) return;
    e.preventDefault();
    if (a.dataset.wiki) openWiki(a.dataset.wiki);
    else if (a.dataset.doc) openDoc(a.dataset.doc);
    else if (a.dataset.page) setSelected(a.dataset.page);
  };
  return (
    <div class="prj-md" data-testid="prj-md" onClick={click}>
      <For each={blocks()}>
        {(b) =>
          b.kind === "html" ? (
            <div innerHTML={b.html} />
          ) : b.poll ? (
            <PollWidget poll={b.poll} page={p.page} />
          ) : (
            <pre class="prj-hint">{tt("poll.invalid")}</pre>
          )
        }
      </For>
    </div>
  );
}

// --- Editor --------------------------------------------------------------------------------------------------------------------

const draftKey = (pageId: string) => `cad.project.draft.${project()?.id ?? ""}.${pageId}`;
const readDraft = (pageId: string): string | null => {
  try {
    return localStorage.getItem(draftKey(pageId));
  } catch {
    return null;
  }
};
const writeDraft = (pageId: string, text: string | null) => {
  try {
    if (text === null) localStorage.removeItem(draftKey(pageId));
    else localStorage.setItem(draftKey(pageId), text);
  } catch {
    /* no storage: no draft */
  }
};

/** Page editor; `onSave`: how the text is saved (default: the discussion page). */
export function Editor(p: { page: Page; onClose: () => void; onSave?: (text: string) => Promise<boolean> }) {
  const start = toEditor(p.page.text);
  const draft = readDraft(p.page.id);
  const restored = draft !== null && draft !== start.text;
  const [text, setText] = createSignal(restored ? draft! : start.text);
  const [blocks, setBlocks] = createSignal<Record<string, string>>(start.blocks);
  const [tab, setTab] = createSignal<"write" | "preview">("write");
  const [showDraft, setShowDraft] = createSignal(restored);
  const [pollForm, setPollForm] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  let ta: HTMLTextAreaElement | undefined;
  const full = () => fromEditor(text(), blocks());
  const update = (v: string) => {
    setText(v);
    writeDraft(p.page.id, v === start.text ? null : v);
  };
  const apply = (fn: (e: Edit) => Edit) => {
    setTab("write");
    const e = ta ? { text: text(), start: ta.selectionStart, end: ta.selectionEnd } : { text: text(), start: text().length, end: text().length };
    const r = fn(e);
    update(r.text);
    requestAnimationFrame(() => {
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(r.start, r.end);
    });
  };
  const save = () => {
    const v = full();
    void (p.onSave ? p.onSave(v) : savePage(p.page.id, { text: v })).then((ok) => {
      if (!ok) return;
      writeDraft(p.page.id, null);
      p.onClose();
    });
  };
  const cancel = () => {
    if (text() !== start.text && !window.confirm(tt("page.discard"))) return;
    writeDraft(p.page.id, null);
    p.onClose();
  };
  const discardDraft = () => {
    update(start.text);
    setShowDraft(false);
  };
  const addImages = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return false;
    setAdding(true);
    try {
      for (const f of imgs) {
        const r = await putImage(f);
        if ("error" in r) {
          setMessage(tt(r.error === "type" ? "md.imgType" : r.error === "size" ? "md.imgSize" : "md.imgSave"));
          continue;
        }
        const name = (f.name || "image").replace(/\.[A-Za-z0-9]+$/, "").replace(/[[\]\n]/g, " ") || "image";
        apply((e) => insert(e, `![${name}](obj:${r.hash})`, true));
      }
    } finally {
      setAdding(false);
    }
    return true;
  };
  const keys = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "b") apply((x) => wrap(x, "**", "**", tt("md.text")));
    else if (k === "i") apply((x) => wrap(x, "*", "*", tt("md.text")));
    else if (k === "k") apply(link);
    else if (k === "s" || k === "enter") save();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const link = (x: Edit) => {
    const sel = x.text.slice(x.start, x.end);
    return /^https?:\/\//.test(sel) ? insert(x, `[${tt("md.text")}](${sel})`, false, tt("md.text")) : insert(x, `[${sel || tt("md.text")}](https://)`, false, "https://");
  };
  const tableText = () => {
    const c = tt("md.column");
    return `| ${c} 1 | ${c} 2 |\n| --- | --- |\n|  |  |\n|  |  |`;
  };
  let file: HTMLInputElement | undefined;
  const docs = () => project()?.documents ?? [];
  const tool = (label: string, title: string, fn: () => void, testId?: string) => (
    <button type="button" class="prj-md-tool" title={title} aria-label={title} data-testid={testId} onMouseDown={(e) => e.preventDefault()} onClick={fn}>
      {label}
    </button>
  );
  return (
    <div class="prj-editor">
      <Show when={showDraft()}>
        <p class="prj-hint prj-draft" data-testid="prj-page-draft">
          {tt("page.draft")}{" "}
          <button class="link-btn" onClick={discardDraft}>
            {tt("page.discardDraft")}
          </button>
        </p>
      </Show>
      <div class="prj-md-tabs" role="tablist">
        <button role="tab" type="button" aria-selected={tab() === "write"} classList={{ active: tab() === "write" }} data-testid="prj-page-tab-write" onClick={() => setTab("write")}>
          {tt("page.write")}
        </button>
        <button role="tab" type="button" aria-selected={tab() === "preview"} classList={{ active: tab() === "preview" }} data-testid="prj-page-tab-preview" onClick={() => setTab("preview")}>
          {tt("page.preview")}
        </button>
      </div>
      <div class="prj-md-toolbar" role="toolbar" aria-label={tt("md.toolbar")} data-testid="prj-md-toolbar">
        {tool("B", tt("md.bold"), () => apply((x) => wrap(x, "**", "**", tt("md.text"))), "prj-md-bold")}
        {tool("I", tt("md.italic"), () => apply((x) => wrap(x, "*", "*", tt("md.text"))))}
        {tool("H", tt("md.heading"), () => apply((x) => prefixLines(x, "## ")))}
        {tool("•", tt("md.list"), () => apply((x) => prefixLines(x, "- ")))}
        {tool("☑", tt("md.checklist"), () => apply((x) => prefixLines(x, "- [ ] ")))}
        {tool("❝", tt("md.quote"), () => apply((x) => prefixLines(x, "> ")))}
        {tool("</>", tt("md.code"), () => apply((x) => (x.text.slice(x.start, x.end).includes("\n") ? wrap(x, "```\n", "\n```", "") : wrap(x, "`", "`", tt("md.text")))))}
        {tool("🔗", tt("md.link"), () => apply(link))}
        {tool("🖼", tt("md.image"), () => file?.click(), "prj-md-image")}
        {tool("▦", tt("md.table"), () => apply((x) => insert(x, tableText(), true, `${tt("md.column")} 1`)))}
        <Show when={!p.page.doc}>{tool("📊", tt("poll.new"), () => setPollForm(true), "prj-md-poll")}</Show>
        <select
          class="prj-md-pick"
          data-testid="prj-md-mention"
          aria-label={tt("md.mention")}
          value=""
          onChange={(e) => {
            const v = e.currentTarget.value;
            e.currentTarget.value = "";
            if (v) apply((x) => insert(x, `${mentionOf(v)} `));
          }}
        >
          <option value="">@ {tt("md.mention")}</option>
          <For each={members()}>{(m) => <option value={m}>{m}</option>}</For>
        </select>
        <select
          class="prj-md-pick"
          data-testid="prj-md-part"
          aria-label={tt("md.part")}
          value=""
          onChange={(e) => {
            const v = e.currentTarget.value;
            e.currentTarget.value = "";
            if (v) apply((x) => insert(x, `[[${v}]]`));
          }}
        >
          <option value="">⧉ {tt("md.part")}</option>
          <For each={docs()}>{(d) => <option value={d.name}>{d.name}</option>}</For>
        </select>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          data-testid="prj-md-file"
          onChange={(e) => {
            const f = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = "";
            void addImages(f);
          }}
        />
      </div>
      <Show when={pollForm()}>
        <PollForm
          onCancel={() => setPollForm(false)}
          onSubmit={(def) => {
            setBlocks((b) => ({ ...b, [def.id]: setPollBlock("", def.id, def).trim() }));
            apply((x) => insert(x, pollToken(def.id, def.question), true));
            setPollForm(false);
          }}
        />
      </Show>
      <Show when={tab() === "write"} fallback={<Preview page={p.page} text={full()} />}>
        <textarea
          ref={ta}
          class="prj-md-editor"
          data-testid="prj-page-text"
          aria-label={tt("page.text")}
          rows={14}
          value={text()}
          onInput={(e) => update(e.currentTarget.value)}
          onKeyDown={keys}
          onPaste={(e) => {
            const files = [...(e.clipboardData?.files ?? [])];
            if (files.some((f) => f.type.startsWith("image/"))) {
              e.preventDefault();
              void addImages(files);
            }
          }}
          onDragOver={(e) => {
            if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === "file")) e.preventDefault();
          }}
          onDrop={(e) => {
            const files = [...(e.dataTransfer?.files ?? [])];
            if (!files.length) return;
            e.preventDefault();
            void addImages(files);
          }}
        />
      </Show>
      <p class="prj-hint">{adding() ? tt("md.imgAdding") : tt("page.syntax")}</p>
      <div class="prj-row">
        <button class="btn" data-testid="prj-page-save" disabled={busy() || adding()} onClick={save}>
          {tt("task.save")}
        </button>
        <button class="link-btn" onClick={cancel}>
          {tt("page.cancel")}
        </button>
      </div>
    </div>
  );
}

function PageView(p: { page: Page }) {
  const [edit, setEdit] = createSignal(readDraft(p.page.id) !== null);
  const [title, setTitle] = createSignal<string | null>(null);
  const [pollForm, setPollForm] = createSignal(false);
  createEffect(() => markSeen(p.page));
  return (
    <div class="prj-page" data-testid="prj-page" data-page={p.page.id}>
      <div class="prj-row">
        <Show
          when={title() !== null}
          fallback={
            <>
              <strong>{p.page.title}</strong>
              <button class="link-btn" onClick={() => setTitle(p.page.title)}>
                {tt("page.rename")}
              </button>
              <MoreMenu target={{ kind: "page", key: p.page.id, label: p.page.title, author: p.page.author }} hideKey={{ kind: "page", key: p.page.id, hidden: isPageHidden(p.page) }} />
            </>
          }
        >
          <input type="text" aria-label={tt("page.title")} value={title()!} onInput={(e) => setTitle(e.currentTarget.value)} />
          <button class="btn" disabled={busy() || !title()!.trim()} onClick={() => void savePage(p.page.id, { title: title()!.trim() }).then((ok) => ok && setTitle(null))}>
            {tt("task.save")}
          </button>
        </Show>
      </div>
      <p class="prj-hint" title={p.page.path}>
        {tt("page.meta").replace("{author}", p.page.author).replace("{user}", p.page.updatedBy).replace("{date}", p.page.updated.slice(0, 16).replace("T", " "))}
      </p>
      <Show when={isPageHidden(p.page)}>
        <p class="prj-hint warn" data-testid="prj-page-hidden">
          {canModerate() ? tt("mod.hiddenPageManager") : tt("mod.hiddenPage")}
        </p>
      </Show>
      <Show
        when={edit()}
        fallback={
          <Show when={!isPageHidden(p.page) || canModerate()}>
            <div class="prj-row">
              <button class="btn" data-testid="prj-page-edit" onClick={() => setEdit(true)}>
                {tt("page.edit")}
              </button>
              <button class="btn" data-testid="prj-page-poll" onClick={() => setPollForm(true)}>
                📊 {tt("poll.new")}
              </button>
            </div>
            <Show when={pollForm()}>
              <PollForm onCancel={() => setPollForm(false)} onSubmit={(def) => savePoll(def, p.page.id).then((ok) => ok && setPollForm(false))} />
            </Show>
            <Preview page={p.page} />
          </Show>
        }
      >
        <Editor page={p.page} onClose={() => setEdit(false)} />
      </Show>
      <h5>{tt("page.comments")}</h5>
      <Thread node={pageNode(p.page.id)} />
    </div>
  );
}

export function DiscussionView(p: { full?: boolean } = {}) {
  const [name, setName] = createSignal("");
  const [pollForm, setPollForm] = createSignal(false);
  const create = () => {
    const t = name().trim();
    if (!t) return;
    void createPage(t).then((id) => id && (setName(""), setSelected(id)));
  };
  const mentioned = createMemo(() => new Set(unseenMentions().map((p) => p.id)));
  const timer = setInterval(() => setSeenVersion((n) => n + 1), 60_000);
  onCleanup(() => clearInterval(timer));
  return (
    <details class="prj-discussion" classList={{ "prj-full": !!p.full }} data-testid="prj-discussion" open={!!p.full || open()} onToggle={(e) => !p.full && setOpen(e.currentTarget.open)}>
      <summary>
        {tt("page.section")} ({pages().length})
        <Show when={mentioned().size}>
          {" "}
          <span class="prj-badge prj-mention-badge" data-testid="prj-mentions" title={tt("page.mentions").replace("{n}", String(mentioned().size))}>
            @ {mentioned().size}
          </span>
        </Show>
      </summary>
      <p class="prj-hint">{tt("page.legend")}</p>
      <ul class="prj-pages">
        <For each={pages()}>
          {(pg) => (
            <li>
              <button class="prj-doc" classList={{ active: selected() === pg.id }} onClick={() => setSelected(selected() === pg.id ? null : pg.id)} title={pg.path}>
                <span>☰</span>
                <span class="prj-doc-name">{pg.title}</span>
                <Show when={mentioned().has(pg.id)}>
                  <span class="prj-mention-dot" data-testid="prj-page-mention" title={tt("page.mentions").replace("{n}", "1")}>
                    @
                  </span>
                </Show>
              </button>
            </li>
          )}
        </For>
      </ul>
      <div class="prj-row">
        <input type="text" data-testid="prj-page-name" aria-label={tt("page.title")} placeholder={tt("page.title")} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
        <button class="btn" data-testid="prj-page-create" disabled={busy() || !name().trim()} onClick={create}>
          {tt("page.new")}
        </button>
        <button class="btn" data-testid="prj-new-poll" disabled={busy()} onClick={() => setPollForm(true)}>
          📊 {tt("poll.new")}
        </button>
      </div>
      <Show when={pollForm()}>
        <PollForm
          onCancel={() => setPollForm(false)}
          onSubmit={(def) =>
            savePoll(def, selected()).then((id) => {
              if (!id) return;
              setPollForm(false);
              setSelected(id);
            })
          }
        />
      </Show>
      <Show when={selected()} keyed>
        {(id) => <Show when={pages().find((x) => x.id === id)}>{(pg) => <PageView page={pg()} />}</Show>}
      </Show>
    </details>
  );
}
