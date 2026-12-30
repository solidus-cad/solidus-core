import { createSignal, For, Show, type JSX } from "solid-js";
import { blockedBy, canEditTask, commentsOf, isManager, TASK_STATUSES, type Task, type TaskPatch, type TaskStatus, type TeamComment } from "../engine/index.ts";
import { busy, currentUser, project } from "./store.ts";
import { CommentText, MoreMenu } from "./ModerationView.tsx";
import { isCommentHidden } from "./moderation.ts";
import {
  addComment,
  assignees,
  createTask,
  deleteComment,
  deleteTask,
  editComment,
  editing,
  layout,
  nodeFilter,
  nodeLabel,
  onlyMine,
  setEditing,
  setLayout,
  setNodeFilter,
  setNodeProgress,
  setOnlyMine,
  setStatus,
  setTasksOpen,
  tasksOpen,
  team,
  tasks,
  updateTask,
  visibleTasks,
} from "./team-store.ts";
import { forgeAdapter, forgeSettings, forgeTokenWhere, issueFromTask, issueUrl } from "./forge-store.ts";
import { tt, type ProjectKey } from "./texts.ts";

const issuesOn = (): boolean => forgeSettings().issues && !!forgeTokenWhere() && !!forgeAdapter();

/**
 * Tasks of the project (Project panel): a list or a board by status, filtered on my tasks or on a node of the graph;
 * a task opens in an editor (title, node, member in charge, status, progress, due date, dependencies) with its comment
 * thread; a node has its own thread too. Free for everyone, local folder or online project.
 */

const statusText = (s: TaskStatus) => tt(`task.status.${s}` as ProjectKey);
const date = (iso?: string) => (iso ? iso.slice(0, 10) : "");

/** Nodes a task can be on: the documents of the project (and the interface nodes already used by tasks). */
function nodeOptions(): { node: string; label: string }[] {
  const docs = (project()?.documents ?? []).map((d) => d.id);
  const used = tasks().map((t) => t.node).filter((n) => n.includes(":"));
  return [...new Set([...docs, ...used])].map((node) => ({ node, label: nodeLabel(node) }));
}

function Progress(p: { value: number }) {
  return (
    <span class="prj-progress" title={`${p.value} %`}>
      <span style={{ width: `${p.value}%` }} />
    </span>
  );
}

/** Line of a task (list) or card (board). */
function TaskItem(p: { t: Task; board?: boolean }) {
  const blocked = () => blockedBy(team(), p.t);
  const canEdit = () => !!project() && canEditTask(project()!, p.t, currentUser());
  const move = (step: number) => {
    const i = TASK_STATUSES.indexOf(p.t.status) + step;
    if (i >= 0 && i < TASK_STATUSES.length) void setStatus(p.t.id, TASK_STATUSES[i]!);
  };
  return (
    <li
      class="prj-task"
      classList={{ open: editing() === p.t.id, blocked: blocked().length > 0 }}
      data-task={p.t.id}
      data-status={p.t.status}
      draggable={p.board && canEdit()}
      onDragStart={(e) => e.dataTransfer?.setData("text/x-cadycam-task", p.t.id)}
    >
      <button class="prj-task-main" onClick={() => setEditing(editing() === p.t.id ? null : p.t.id)} title={tt("task.edit")}>
        <Show when={!p.board}>
          <span class="prj-chip" data-status={p.t.status}>
            {statusText(p.t.status)}
          </span>
        </Show>
        <span class="prj-task-title">{p.t.title}</span>
        <span class="prj-hint">
          {nodeLabel(p.t.node)}
          {p.t.assignee ? ` · ${p.t.assignee}` : ""}
          {p.t.due ? ` · ${date(p.t.due)}` : ""}
          <Show when={(commentsOf(team(), p.t.node, p.t.id).filter((c) => !c.deleted).length ?? 0) > 0}> · 💬{commentsOf(team(), p.t.node, p.t.id).filter((c) => !c.deleted).length}</Show>
        </span>
        <Progress value={p.t.progress} />
      </button>
      <Show when={issuesOn()}>
        <Show
          when={p.t.issue}
          fallback={
            <button class="link-btn" data-testid="prj-task-issue" disabled={busy()} onClick={() => void issueFromTask(p.t.id)}>
              {tt("forge.makeIssue")}
            </button>
          }
        >
          <a class="prj-chip" data-testid="prj-task-issue-link" href={issueUrl(p.t.issue!)} target="_blank" rel="noreferrer noopener">
            #{p.t.issue}
          </a>
        </Show>
      </Show>
      <Show when={blocked().length}>
        <span class="prj-hint warn" data-testid="prj-task-blocked">
          {tt("task.blocked").replace("{list}", blocked().map((b) => b.title).join(", "))}
        </span>
      </Show>
      <Show when={p.board && canEdit()}>
        <span class="prj-task-move">
          <button class="link-btn" disabled={busy() || p.t.status === "todo"} aria-label={tt("task.back")} title={tt("task.back")} onClick={() => move(-1)}>
            ◀
          </button>
          <button class="link-btn" disabled={busy() || p.t.status === "done"} aria-label={tt("task.next")} title={tt("task.next")} onClick={() => move(1)}>
            ▶
          </button>
        </span>
      </Show>
      <Show when={editing() === p.t.id}>
        <TaskEditor t={p.t} />
      </Show>
    </li>
  );
}

/** Editor of a task: its fields, then its comment thread. */
function TaskEditor(p: { t: Task }) {
  // Each field shows the task as it is now (a synchronisation may change it while the editor is open) until it is
  // changed here; « Save » sends only the fields changed here, so the work of the others is never undone.
  const cur = () => tasks().find((x) => x.id === p.t.id) ?? p.t;
  const field = <T,>(remote: () => T) => {
    const [local, setLocal] = createSignal<{ v: T } | null>(null);
    return { get: () => (local() ? local()!.v : remote()), set: (v: T) => setLocal({ v }), touched: () => local() !== null };
  };
  const fTitle = field(() => cur().title);
  const fNode = field(() => cur().node);
  const fAssignee = field(() => cur().assignee ?? "");
  const fStatus = field<TaskStatus>(() => cur().status);
  const fProgress = field(() => cur().progress);
  const fDue = field(() => date(cur().due));
  const fDeps = field<string[]>(() => cur().dependsOn);
  const [title, setTitle, node, setNode, assignee, setAssignee] = [fTitle.get, fTitle.set, fNode.get, fNode.set, fAssignee.get, fAssignee.set];
  const [status, setStatusField, progress, setProgress, due, setDue, deps, setDeps] = [fStatus.get, fStatus.set, fProgress.get, fProgress.set, fDue.get, fDue.set, fDeps.get, fDeps.set];
  const canEdit = () => !!project() && canEditTask(project()!, cur(), currentUser());
  const canDelete = () => !!project() && (cur().createdBy === currentUser() || isManager(project()!, currentUser()));
  const save = () => {
    const patch: TaskPatch = {};
    if (fTitle.touched()) patch.title = title();
    if (fNode.touched()) patch.node = node();
    if (fAssignee.touched()) patch.assignee = assignee() || null;
    if (fStatus.touched()) patch.status = status();
    if (fProgress.touched()) patch.progress = progress();
    if (fDue.touched()) patch.due = due() || null;
    if (fDeps.touched()) patch.dependsOn = deps();
    void updateTask(p.t.id, patch).then((ok) => ok && setEditing(null));
  };
  return (
    <div class="prj-task-editor" data-testid="prj-task-editor" onClick={(e) => e.stopPropagation()}>
      <fieldset disabled={!canEdit() || busy()}>
        <input type="text" aria-label={tt("task.title")} placeholder={tt("task.title")} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        <div class="prj-row">
          <label>
            {tt("task.node")}
            <select value={node()} onChange={(e) => setNode(e.currentTarget.value)}>
              <For each={nodeOptions()}>{(o) => <option value={o.node}>{o.label}</option>}</For>
            </select>
          </label>
          <label>
            {tt("task.assignee")}
            <select aria-label={tt("task.assignee")} value={assignee()} onChange={(e) => setAssignee(e.currentTarget.value)}>
              <option value="">{tt("task.nobody")}</option>
              <For each={assignees()}>{(m) => <option value={m}>{m}</option>}</For>
            </select>
          </label>
        </div>
        <div class="prj-row">
          <label>
            {tt("task.status")}
            <select aria-label={tt("task.status")} value={status()} onChange={(e) => setStatusField(e.currentTarget.value as TaskStatus)}>
              <For each={TASK_STATUSES}>{(s) => <option value={s}>{statusText(s)}</option>}</For>
            </select>
          </label>
          <label>
            {tt("task.due")}
            <input type="date" aria-label={tt("task.due")} value={due()} onInput={(e) => setDue(e.currentTarget.value)} />
          </label>
        </div>
        <label class="prj-row">
          {tt("task.progress")} <input type="range" min="0" max="100" step="5" aria-label={tt("task.progress")} value={progress()} onInput={(e) => setProgress(Number(e.currentTarget.value))} />
          <span>{progress()} %</span>
        </label>
        <Show when={tasks().length > 1}>
          <details>
            <summary>
              {tt("task.dependsOn")} ({deps().length})
            </summary>
            <For each={tasks().filter((x) => x.id !== p.t.id)}>
              {(x) => (
                <label class="check">
                  <input type="checkbox" checked={deps().includes(x.id)} onChange={(e) => setDeps(e.currentTarget.checked ? [...deps(), x.id] : deps().filter((d) => d !== x.id))} />
                  {x.title} <span class="prj-hint">({statusText(x.status)})</span>
                </label>
              )}
            </For>
          </details>
        </Show>
        <div class="prj-actions">
          <button class="btn primary" disabled={!title().trim()} onClick={save}>
            {tt("task.save")}
          </button>
          <Show when={canDelete()}>
            <button class="link-btn" onClick={() => void deleteTask(p.t.id).then((ok) => ok && setEditing(null))}>
              {tt("task.delete")}
            </button>
          </Show>
        </div>
      </fieldset>
      <p class="prj-hint">{tt("task.by").replace("{user}", p.t.createdBy).replace("{date}", date(p.t.created))}</p>
      <Thread node={p.t.node} task={p.t.id} />
    </div>
  );
}

/** Comment thread of a task or of a node: answers under their parent, edit and delete by their author. */
export function Thread(p: { node: string; task?: string }) {
  const [text, setText] = createSignal("");
  const [replyTo, setReplyTo] = createSignal<string | null>(null);
  const list = () => commentsOf(team(), p.node, p.task);
  const roots = () => list().filter((c) => !c.parent || !list().some((x) => x.id === c.parent));
  const answers = (id: string) => list().filter((c) => c.parent === id);
  const send = () => {
    const t = text().trim();
    if (!t) return;
    void addComment(p.node, t, p.task, replyTo() ?? undefined).then((ok) => ok && (setText(""), setReplyTo(null)));
  };
  const Item = (q: { c: TeamComment; depth: number }): JSX.Element => {
    const [edit, setEdit] = createSignal<string | null>(null);
    const mine = () => q.c.author === currentUser();
    return (
      <li class="prj-comment" data-comment={q.c.id} style={{ "margin-inline-start": `${Math.min(q.depth, 4) * 12}px` }}>
        <Show
          when={edit() === null}
          fallback={
            <div class="prj-row">
              <input type="text" aria-label={tt("comment.edit")} value={edit()!} onInput={(e) => setEdit(e.currentTarget.value)} />
              <button class="btn" disabled={busy() || !edit()!.trim()} onClick={() => void editComment(q.c.id, edit()!).then((ok) => ok && setEdit(null))}>
                {tt("task.save")}
              </button>
            </div>
          }
        >
          <span class="prj-hint">
            <strong>{q.c.author}</strong> · {date(q.c.created)}
            {q.c.edited && !q.c.deleted ? ` · ${tt("comment.edited")}` : ""}
          </span>
          <CommentText c={q.c} />
          <Show when={!q.c.deleted}>
            <span class="prj-actions">
              <button class="link-btn" onClick={() => setReplyTo(q.c.id)}>
                {tt("comment.reply")}
              </button>
              <Show when={mine() && !isCommentHidden(q.c)}>
                <button class="link-btn" onClick={() => setEdit(q.c.text)}>
                  {tt("comment.edit")}
                </button>
              </Show>
              <Show when={mine() || (project() && isManager(project()!, currentUser()))}>
                <button class="link-btn" disabled={busy()} onClick={() => void deleteComment(q.c.id)}>
                  {tt("comment.delete")}
                </button>
              </Show>
              <MoreMenu target={{ kind: "comment", key: q.c.id, label: q.c.text.slice(0, 80), author: q.c.author }} hideKey={{ kind: "comment", key: q.c.id, hidden: isCommentHidden(q.c) }} />
            </span>
          </Show>
        </Show>
        <Show when={answers(q.c.id).length}>
          <ul class="prj-comments">
            <For each={answers(q.c.id)}>{(a) => <Item c={a} depth={q.depth + 1} />}</For>
          </ul>
        </Show>
      </li>
    );
  };
  return (
    <div class="prj-thread" data-testid="prj-thread">
      <ul class="prj-comments">
        <For each={roots()} fallback={<li class="prj-hint">{tt("comment.none")}</li>}>
          {(c) => <Item c={c} depth={0} />}
        </For>
      </ul>
      <Show when={replyTo()}>
        <p class="prj-hint">
          {tt("comment.replyingTo").replace("{user}", list().find((c) => c.id === replyTo())?.author ?? "")}{" "}
          <button class="link-btn" onClick={() => setReplyTo(null)}>
            ✕
          </button>
        </p>
      </Show>
      <div class="prj-row">
        <input type="text" aria-label={tt("comment.add")} placeholder={tt("comment.add")} value={text()} onInput={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && send()} />
        <button class="btn" disabled={busy() || !text().trim()} onClick={send}>
          {tt("comment.send")}
        </button>
      </div>
    </div>
  );
}

/** New task: title and node (the filtered node, else the first document). */
function NewTask() {
  const [title, setTitle] = createSignal("");
  const [node, setNode] = createSignal("");
  const target = () => node() || nodeFilter() || project()?.documents[0]?.id || "";
  const add = () => void createTask({ title: title(), node: target() }).then((id) => id && setTitle(""));
  return (
    <div class="prj-row" data-testid="prj-task-new">
      <input type="text" aria-label={tt("task.new")} placeholder={tt("task.new")} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && title().trim() && add()} />
      <select aria-label={tt("task.node")} value={target()} onChange={(e) => setNode(e.currentTarget.value)}>
        <For each={nodeOptions()}>{(o) => <option value={o.node}>{o.label}</option>}</For>
      </select>
      <button class="btn" disabled={busy() || !title().trim() || !target()} onClick={add}>
        {tt("task.addBtn")}
      </button>
    </div>
  );
}

/** Hand-set progress of the filtered node (empty: computed from its tasks). */
function NodeProgress(p: { node: string }) {
  const value = () => team()?.progress[p.node];
  return (
    <label class="prj-row">
      {tt("task.nodeProgress")}
      <input
        type="number"
        min="0"
        max="100"
        class="prj-days"
        aria-label={tt("task.nodeProgress")}
        placeholder={tt("task.auto")}
        value={value() ?? ""}
        onChange={(e) => void setNodeProgress(p.node, e.currentTarget.value === "" ? null : Number(e.currentTarget.value))}
      />
      %
    </label>
  );
}

export function TasksView(p: { full?: boolean } = {}) {
  const byStatus = (s: TaskStatus) => visibleTasks().filter((t) => t.status === s);
  const openCount = () => tasks().filter((t) => t.status !== "done").length;
  return (
    <details class="prj-tasks" classList={{ "prj-full": !!p.full }} data-testid="prj-tasks" open={!!p.full || tasksOpen()} onToggle={(e) => !p.full && setTasksOpen(e.currentTarget.open)}>
      <summary>
        {tt("task.title.section")} ({openCount()})
      </summary>
      <div class="prj-row">
        <div role="radiogroup" class="prj-row">
          <label class="check">
            <input type="radio" name="prj-task-layout" checked={layout() === "list"} onChange={() => setLayout("list")} />
            {tt("task.list")}
          </label>
          <label class="check">
            <input type="radio" name="prj-task-layout" checked={layout() === "board"} onChange={() => setLayout("board")} />
            {tt("task.board")}
          </label>
        </div>
        <label class="check">
          <input type="checkbox" checked={onlyMine()} onChange={(e) => setOnlyMine(e.currentTarget.checked)} />
          {tt("task.mine")}
        </label>
        <select aria-label={tt("task.filterNode")} value={nodeFilter() ?? ""} onChange={(e) => setNodeFilter(e.currentTarget.value || null)}>
          <option value="">{tt("task.allNodes")}</option>
          <For each={nodeOptions()}>{(o) => <option value={o.node}>{o.label}</option>}</For>
        </select>
      </div>
      <NewTask />
      <Show
        when={layout() === "board"}
        fallback={
          <ul class="prj-task-list" data-testid="prj-task-list">
            <For each={visibleTasks()} fallback={<li class="prj-hint">{tt("task.none")}</li>}>
              {(t) => <TaskItem t={t} />}
            </For>
          </ul>
        }
      >
        <div class="prj-board" data-testid="prj-board">
          <For each={TASK_STATUSES}>
            {(s) => (
              <div
                class="prj-board-col"
                data-status={s}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const id = e.dataTransfer?.getData("text/x-cadycam-task");
                  if (id) void setStatus(id, s);
                }}
              >
                <h5>
                  {statusText(s)} ({byStatus(s).length})
                </h5>
                <ul>
                  <For each={byStatus(s)}>{(t) => <TaskItem t={t} board />}</For>
                </ul>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={nodeFilter()}>
        {(n) => (
          <div class="prj-card" data-testid="prj-node-thread">
            <h5>{tt("comment.onNode").replace("{name}", nodeLabel(n()))}</h5>
            <NodeProgress node={n()} />
            <Thread node={n()} />
          </div>
        )}
      </Show>
    </details>
  );
}
