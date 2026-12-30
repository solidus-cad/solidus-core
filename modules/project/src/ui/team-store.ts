import { createSignal } from "solid-js";
import { setMessage } from "@app/store.ts";
import {
  documentOf,
  liveTasks,
  nodeDoc,
  type Task,
  type TaskInput,
  type TaskPatch,
  type TaskStatus,
  type Team,
} from "../engine/index.ts";
import { currentUser, project, run, state } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * Team follow-up in the interface: tasks, progress and comments of the open project (rules in the engine, team.ts),
 * and what the Tasks view shows (list or board, filters). Every change is one operation of the project: local folder
 * or server alike.
 */

export const team = (): Team | undefined => state()?.team;
export const tasks = (): Task[] => liveTasks(team());

/** Random id of a task or a comment (file name, unique enough across the members). */
export const newTeamId = (prefix: string): string => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// --- View state ------------------------------------------------------------------------------------------------------------

export type TasksLayout = "list" | "board";
const [layout, setLayout] = createSignal<TasksLayout>("list");
const [onlyMine, setOnlyMine] = createSignal(false);
/** Node shown (null: all). */
const [nodeFilter, setNodeFilter] = createSignal<string | null>(null);
/** Task opened in the editor. */
const [editing, setEditing] = createSignal<string | null>(null);
/** Tasks section unfolded (the graph opens it on a node). */
const [tasksOpen, setTasksOpen] = createSignal(false);
export { layout, setLayout, onlyMine, setOnlyMine, nodeFilter, setNodeFilter, editing, setEditing, tasksOpen, setTasksOpen };

/** Shows the tasks of a node (badge of the graph, card of the active document). */
export function focusNode(node: string | null): void {
  setNodeFilter(node);
  setEditing(null);
  setTasksOpen(true);
  queueMicrotask(() => document.querySelector("[data-testid=prj-tasks]")?.scrollIntoView?.({ block: "nearest" }));
}

export const visibleTasks = (): Task[] =>
  tasks().filter((t) => (!onlyMine() || t.assignee === currentUser()) && (nodeFilter() === null || t.node === nodeFilter() || (!nodeFilter()!.includes(":") && nodeDoc(t.node) === nodeFilter())));

/** Name of a node: its document, and the interface after it. */
export function nodeLabel(node: string): string {
  const p = project();
  const docId = nodeDoc(node);
  const name = (p && documentOf(p, docId)?.name) || docId;
  return node.includes(":") ? `${name} › ${node.slice(docId.length + 1)}` : name;
}

/** Members who can be in charge of a task. */
export const assignees = (): string[] => (project()?.members ?? []).map((m) => m.name);

// --- Commands ---------------------------------------------------------------------------------------------------------------

export async function createTask(input: Omit<TaskInput, "id">): Promise<string | null> {
  const id = newTeamId("t");
  if (!(await run({ type: "task", task: { ...input, id } }, nodeDoc(input.node)))) return null;
  setMessage(tt("msg.taskCreated").replace("{title}", input.title));
  return id;
}

/** Sends only what changed (two people editing different fields of a task both keep their change). */
export async function updateTask(id: string, patch: TaskPatch): Promise<boolean> {
  const cur = team()?.tasks[id];
  if (!cur) return false;
  const diff: TaskPatch = {};
  for (const [k, v] of Object.entries(patch) as [keyof TaskPatch, unknown][]) {
    const was = cur[k as keyof Task];
    const norm = (x: unknown) => (x === null || x === "" ? undefined : x);
    const same = Array.isArray(v) ? JSON.stringify(v) === JSON.stringify(was ?? []) : norm(v) === norm(was);
    if (!same) (diff as Record<string, unknown>)[k] = v;
  }
  if (!Object.keys(diff).length) return true;
  return run({ type: "task-update", id, patch: diff }, nodeDoc(cur.node));
}

export const setStatus = (id: string, status: TaskStatus) => updateTask(id, { status });
export const deleteTask = (id: string) => run({ type: "task-delete", id });

export const addComment = (node: string, text: string, task?: string, parent?: string) =>
  run({ type: "comment", comment: { id: newTeamId("c"), node, text, ...(task ? { task } : {}), ...(parent ? { parent } : {}) } }, nodeDoc(node));
export const editComment = (id: string, text: string) => run({ type: "comment-edit", id, text });
export const deleteComment = (id: string) => run({ type: "comment-delete", id });

/** Progress set by hand on a node (null: computed again). */
export const setNodeProgress = (node: string, value: number | null) => run({ type: "progress", node, value }, nodeDoc(node));

/**
 * "Take the part": reserves the document and puts its task in progress in one operation (my open task on it, else
 * one that nobody holds, else a new one named after the document).
 */
export async function takeDoc(docId: string, message = ""): Promise<boolean> {
  const me = currentUser();
  const open = tasks().filter((t) => t.node === docId && t.status !== "done");
  const task = open.find((t) => t.assignee === me) ?? open.find((t) => !t.assignee);
  const ok = await run({ type: "take", docId, task: task?.id ?? newTeamId("t"), ...(message.trim() ? { message: message.trim() } : {}) }, docId);
  if (ok) setMessage(tt("msg.taken").replace("{name}", documentOf(project()!, docId)?.name ?? docId));
  return ok;
}
