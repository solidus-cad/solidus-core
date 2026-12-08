import { createEffect, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { newId, type DocComment } from "@solidus-cad/sdk";
import { t, uiLang } from "../i18n.ts";
import { getViewer, setPartComments, state } from "../store.ts";
import { activeKind, setAsmComments, ws } from "../workspace.ts";
import { editBlocked } from "../edition.ts";
import { userName } from "../profile.ts";
import { openUserSettings } from "./UserDialog.tsx";
import { openContextMenu } from "./ContextMenu.tsx";
import { anchorLost, commentsRequest, focusedComment, pendingAnchor, pinning, setCommentsRequest, setFocusedComment, setPendingAnchor, setPinning, locateComment, locatingPin, pinReachable } from "../comments3d.ts";

/** Comments of the active document (part or assembly). */
export function comments(): DocComment[] {
  return (activeKind() === "assembly" ? ws.asm?.comments : activeKind() === "part" ? state.doc.comments : undefined) ?? [];
}

export function editComments(mutate: (list: DocComment[]) => void): void {
  if (editBlocked()) return;
  if (activeKind() === "assembly") setAsmComments(mutate);
  else if (activeKind() === "part") setPartComments(mutate);
}

const edit = editComments;

/** Number of the pin of each pinned comment (order of the list, from 1). */
export function pinNumbers(): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of comments()) if (c.anchor) out.set(c.id, out.size + 1);
  return out;
}

const PIN_ICON = (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11z" />
    <circle cx="12" cy="10" r="2.2" />
  </svg>
);

const TARGET_ICON = (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="7" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
  </svg>
);

const at = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(uiLang(), { dateStyle: "short", timeStyle: "short" });
};

/** Tasks still open: shown on the tab. */
const openTasks = () => comments().filter((c) => c.task && !c.done).length;

/** Discussion and to-do list saved in the document. */
export function CommentsPanel() {
  const [text, setText] = createSignal("");
  const [task, setTask] = createSignal(false);
  const [hideDone, setHideDone] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);

  const shown = () => comments().filter((c) => !(hideDone() && c.task && c.done));
  const numbers = () => pinNumbers();
  // Lost anchors: checked again after each redraw of the view (recompute, occurrence moved), at most 4 times a second.
  const [lostTick, setLostTick] = createSignal(0);
  let lostTimer: ReturnType<typeof setTimeout> | undefined;
  const v = getViewer();
  if (v)
    onCleanup(
      v.onViewChange(() => {
        lostTimer ??= setTimeout(() => {
          lostTimer = undefined;
          setLostTick((x) => x + 1);
        }, 250);
      }),
    );
  onCleanup(() => clearTimeout(lostTimer));
  const lost = (c: DocComment) => {
    void lostTick();
    return anchorLost(getViewer(), c);
  };
  // Pin clicked in the view: its comment brought into view and briefly highlighted.
  const items = new Map<string, HTMLLIElement>();
  createEffect(() => {
    const id = focusedComment();
    const el = id ? items.get(id) : undefined;
    if (!el) return;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
    setFocusedComment(null);
  });
  let input!: HTMLTextAreaElement;
  createEffect(() => {
    if (!commentsRequest()?.compose) return;
    queueMicrotask(() => input?.focus());
    setCommentsRequest(null);
  });
  const hasDone = () => comments().some((c) => c.task && c.done);

  const add = () => {
    const body = text().trim();
    if (!body) return;
    const c: DocComment = { id: newId(), text: body, at: new Date().toISOString() };
    if (userName()) c.author = userName();
    if (task()) c.task = true;
    const anchor = pendingAnchor();
    if (anchor) c.anchor = JSON.parse(JSON.stringify(anchor));
    edit((l) => void l.push(c));
    setText("");
    setPendingAnchor(null);
  };
  const update = (id: string, f: (c: DocComment) => void) =>
    edit((l) => {
      const c = l.find((x) => x.id === id);
      if (c) f(c);
    });
  const remove = (id: string) =>
    edit((l) => {
      const i = l.findIndex((x) => x.id === id);
      if (i >= 0) l.splice(i, 1);
    });

  const menu = (ev: MouseEvent, c: DocComment) => {
    ev.preventDefault();
    openContextMenu(ev, [
      { label: t("cmt.edit"), run: () => setEditing(c.id) },
      c.task
        ? {
            label: t("cmt.toMessage"),
            run: () =>
              update(c.id, (x) => {
                delete x.task;
                delete x.done;
              }),
          }
        : { label: t("cmt.toTask"), run: () => update(c.id, (x) => void (x.task = true)) },
      { label: t(c.anchor ? "cmt.movePin" : "cmt.pin"), separator: true, run: () => setPinning(c.id) },
      ...(c.anchor ? [{ label: t("cmt.unpin"), run: () => update(c.id, (x) => void delete x.anchor) }] : []),
      { label: t("tree.delete"), run: () => remove(c.id), danger: true },
    ]);
  };

  return (
    <div class="comments">
      <Show when={comments().length === 0}>
        <p class="empty">{t("cmt.empty")}</p>
      </Show>
      <Show when={hasDone()}>
        <label class="comments-filter">
          <input type="checkbox" checked={hideDone()} onChange={(e) => setHideDone(e.currentTarget.checked)} />
          {t("cmt.hideDone")}
        </label>
      </Show>
      <ul class="comment-list">
        <For each={shown()}>
          {(c) => (
            <li class="comment" ref={(el) => items.set(c.id, el)} classList={{ task: !!c.task, done: !!c.done }} onContextMenu={(e) => menu(e, c)}>
              <div class="comment-head">
                <Show when={c.task}>
                  <input
                    type="checkbox"
                    checked={!!c.done}
                    title={c.done ? t("cmt.reopen") : t("cmt.markDone")}
                    onChange={(e) => {
                      const done = e.currentTarget.checked;
                      update(c.id, (x) => {
                        if (done) x.done = true;
                        else delete x.done;
                      });
                    }}
                  />
                </Show>
                <span class="comment-author">{c.author || t("cmt.anonymous")}</span>
                <span class="comment-date">{at(c.at)}</span>
                <Show when={c.anchor}>
                  <span class="comment-pin" classList={{ lost: lost(c) }} title={lost(c) ? t("cmt.pinLost") : t("cmt.pinned")}>
                    {PIN_ICON}
                    {numbers().get(c.id)}
                  </span>
                  <button
                    class="icon-btn comment-locate"
                    classList={{ active: locatingPin() === c.id }}
                    title={t("cmt.locate")}
                    aria-label={t("cmt.locate")}
                    disabled={(void lostTick(), !pinReachable(c))}
                    onClick={() => locateComment(c)}
                  >
                    {TARGET_ICON}
                  </button>
                </Show>
                <button class="icon-btn" title={t("tree.delete")} onClick={() => remove(c.id)}>
                  ×
                </button>
              </div>
              <Show
                when={editing() === c.id}
                fallback={
                  <div class="comment-text" onDblClick={() => setEditing(c.id)}>
                    {c.text}
                  </div>
                }
              >
                <textarea
                  class="comment-edit"
                  value={c.text}
                  ref={(el) => queueMicrotask(() => el.focus())}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing(null);
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim();
                    if (editing() === c.id && v && v !== c.text) update(c.id, (x) => void (x.text = v));
                    setEditing(null);
                  }}
                />
              </Show>
            </li>
          )}
        </For>
      </ul>
      <div class="comment-new">
        <textarea
          ref={input}
          rows={3}
          placeholder={task() ? t("cmt.taskPlaceholder") : t("cmt.placeholder")}
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              add();
            }
          }}
        />
        <div class="comment-actions">
          <label title={t("cmt.taskTip")}>
            <input type="checkbox" checked={task()} onChange={(e) => setTask(e.currentTarget.checked)} />
            {t("cmt.task")}
          </label>
          <Show
            when={pendingAnchor()}
            fallback={
              <button class="btn comment-pin-btn" classList={{ pressed: pinning() === "new" }} aria-pressed={pinning() === "new"} title={t("cmt.pinTip")} onClick={() => setPinning(pinning() === "new" ? null : "new")}>
                {PIN_ICON}
                {t("cmt.pinShort")}
              </button>
            }
          >
            <span class="comment-pin-pending" title={t("cmt.pinTip")}>
              {PIN_ICON}
              {t("cmt.pinned")}
              <button class="icon-btn" title={t("cmt.unpin")} onClick={() => setPendingAnchor(null)}>
                ×
              </button>
            </span>
          </Show>
          <button class="btn primary" disabled={!text().trim()} onClick={add} title="Ctrl+Enter">
            {t("cmt.add")}
          </button>
        </div>
        <Show when={!userName()}>
          <button class="link-btn comment-hint" onClick={() => openUserSettings()}>
            {t("cmt.noName")}
          </button>
        </Show>
      </div>
    </div>
  );
}

/** Tab chosen in the left panel (shared by parts and assemblies, for the session). */
const [leftTab, setLeftTab] = createSignal<"tree" | "comments">("tree");

/** Left panel of a part or an assembly: Tree / Comments tabs. */
export function LeftTabs(props: { children: JSX.Element }) {
  createEffect(() => {
    if (commentsRequest()) setLeftTab("comments");
  });
  return (
    <>
      <div class="left-tabs" role="tablist">
        <button role="tab" aria-selected={leftTab() === "tree"} classList={{ active: leftTab() === "tree" }} onClick={() => setLeftTab("tree")}>
          {t("cmt.treeTab")}
        </button>
        <button role="tab" aria-selected={leftTab() === "comments"} classList={{ active: leftTab() === "comments" }} onClick={() => setLeftTab("comments")}>
          {t("cmt.tab")}
          <Show when={comments().length}>
            <span class="count" classList={{ pending: openTasks() > 0 }} title={openTasks() ? t("cmt.openTasks").replace("{n}", String(openTasks())) : undefined}>
              {openTasks() || comments().length}
            </span>
          </Show>
        </button>
      </div>
      <Show when={leftTab() === "comments"} fallback={props.children}>
        <CommentsPanel />
      </Show>
    </>
  );
}
