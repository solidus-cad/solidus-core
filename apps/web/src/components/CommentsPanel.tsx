import { createSignal, For, Show, type JSX } from "solid-js";
import { newId, type DocComment } from "@solidus-cad/sdk";
import { t, uiLang } from "../i18n.ts";
import { setPartComments, state } from "../store.ts";
import { activeKind, setAsmComments, ws } from "../workspace.ts";
import { editBlocked } from "../edition.ts";
import { userName } from "../profile.ts";
import { openUserSettings } from "./UserDialog.tsx";
import { openContextMenu } from "./ContextMenu.tsx";

/** Comments of the active document (part or assembly). */
function comments(): DocComment[] {
  return (activeKind() === "assembly" ? ws.asm?.comments : activeKind() === "part" ? state.doc.comments : undefined) ?? [];
}

function edit(mutate: (list: DocComment[]) => void): void {
  if (editBlocked()) return;
  if (activeKind() === "assembly") setAsmComments(mutate);
  else if (activeKind() === "part") setPartComments(mutate);
}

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
  const hasDone = () => comments().some((c) => c.task && c.done);

  const add = () => {
    const body = text().trim();
    if (!body) return;
    const c: DocComment = { id: newId(), text: body, at: new Date().toISOString() };
    if (userName()) c.author = userName();
    if (task()) c.task = true;
    edit((l) => void l.push(c));
    setText("");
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
            <li class="comment" classList={{ task: !!c.task, done: !!c.done }} onContextMenu={(e) => menu(e, c)}>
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
