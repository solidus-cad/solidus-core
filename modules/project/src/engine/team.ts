// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { documentOf, isManager } from "./project.ts";
import { PROJECT_FORMAT, ProjectError, type Actor, type Project } from "./types.ts";
import type { Page, PollClosing, Vote } from "./discussion.ts";
import { BADGE_STATE_PROGRESS, type DocBadges } from "./badges.ts";

/**
 * Team follow-up of a project (free for everyone): tasks, progress and threaded comments, attached to a node of the
 * project graph (a document, or an interface a part publishes). Same operations as the rest of the project (applyOp),
 * so a local folder and an online project behave alike.
 *
 * Local storage, readable and git friendly (one small file per task and per comment, the index sorted):
 *   .cadycam/team.json                          index: task ids, thread keys, explicit progress by node
 *   .cadycam/tasks/<taskId>.json                one task
 *   .cadycam/comments/<threadKey>/<id>.json     one comment of a task, or of a node outside any task
 *   .cadycam/comments/<threadKey>/ids.txt       ids of the thread, one per line (git: merged by union)
 * Nothing is ever removed: a deleted task or comment stays as a tombstone (a shared folder or a server cursor cannot
 * express a removal), and the views leave it out.
 */

export type TaskStatus = "todo" | "doing" | "review" | "done";
export const TASK_STATUSES: readonly TaskStatus[] = ["todo", "doing", "review", "done"];

export interface Task {
  format: number;
  /** Stable id, chosen by the client (letters, digits, `-`, `_`): a repeated operation is refused, not doubled. */
  id: string;
  title: string;
  /** Node of the graph: a project document id, or `<docId>:<interfaceId>`. */
  node: string;
  /** Member in charge (project name of the account); absent: anyone may take it. */
  assignee?: string;
  status: TaskStatus;
  /** 0 to 100. */
  progress: number;
  /** ISO date. */
  due?: string;
  /** Tasks to finish first (ids of this project). */
  dependsOn: string[];
  createdBy: string;
  created: string;
  updatedBy: string;
  updated: string;
  deleted?: boolean;
  /** Issue of the forge made from this task (level 2). */
  issue?: number;
}

export interface TeamComment {
  id: string;
  node: string;
  /** Task the comment belongs to (its thread); absent: comment on the node. */
  task?: string;
  author: string;
  text: string;
  created: string;
  /** Comment answered (same thread). */
  parent?: string;
  edited?: string;
  deleted?: boolean;
  /** Pin in the 3D view, as the comments of a document (`CommentAnchor` of the SDK), kept as is. */
  anchor?: unknown;
}

/** Comments of a task, or of a node outside any task (one file each). */
export interface Thread {
  format: number;
  key: string;
  comments: TeamComment[];
}

export interface Team {
  format: number;
  tasks: Record<string, Task>;
  threads: Record<string, Thread>;
  /** Progress set by hand on a node (0 to 100), before the one computed from its tasks. */
  progress: Record<string, number>;
  /** Discussion pages, votes and closed polls (discussion.ts). */
  pages?: Record<string, Page>;
  votes?: Record<string, Vote>;
  closings?: Record<string, PollClosing>;
  /** Badges of the documents, by document id (badges.ts). */
  badges?: Record<string, DocBadges>;
}

/** `.cadycam/team.json`: what to read (sorted lists: two people adding a task touch different lines). */
export interface TeamIndex {
  format: number;
  tasks: string[];
  threads: string[];
  progress: Record<string, number>;
}

export const emptyTeam = (): Team => ({ format: PROJECT_FORMAT, tasks: {}, threads: {}, progress: {}, pages: {}, votes: {}, closings: {}, badges: {} });

export const teamIndex = (t: Team): TeamIndex => ({
  format: PROJECT_FORMAT,
  tasks: Object.keys(t.tasks).sort(),
  threads: Object.keys(t.threads).sort(),
  progress: t.progress,
});

export function readTeamIndex(raw: unknown): TeamIndex {
  const r = raw as Partial<TeamIndex> | null;
  if (!r || !Array.isArray(r.tasks) || !Array.isArray(r.threads)) throw new ProjectError("bad-format", "team.json");
  return { format: r.format ?? PROJECT_FORMAT, tasks: r.tasks.filter(validTeamId), threads: r.threads.filter(validThreadKey), progress: r.progress && typeof r.progress === "object" ? r.progress : {} };
}

export function readTask(raw: unknown): Task {
  const t = raw as Partial<Task> | null;
  if (!t || typeof t.id !== "string" || typeof t.node !== "string" || !TASK_STATUSES.includes(t.status as TaskStatus)) throw new ProjectError("bad-format", "task");
  return {
    format: t.format ?? PROJECT_FORMAT,
    id: t.id,
    title: String(t.title ?? ""),
    node: t.node,
    ...(t.assignee ? { assignee: String(t.assignee) } : {}),
    status: t.status as TaskStatus,
    progress: clampProgress(t.progress),
    ...(t.due ? { due: String(t.due) } : {}),
    dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.filter((x): x is string => typeof x === "string") : [],
    createdBy: String(t.createdBy ?? ""),
    created: String(t.created ?? ""),
    updatedBy: String(t.updatedBy ?? t.createdBy ?? ""),
    updated: String(t.updated ?? t.created ?? ""),
    ...(t.deleted ? { deleted: true } : {}),
    ...(Number.isInteger(t.issue) && t.issue! > 0 ? { issue: t.issue } : {}),
  };
}

export function readThread(raw: unknown): Thread {
  const t = raw as Partial<Thread> | null;
  if (!t || typeof t.key !== "string" || !Array.isArray(t.comments)) throw new ProjectError("bad-format", "comments");
  return { format: t.format ?? PROJECT_FORMAT, key: t.key, comments: t.comments };
}

/** Id of a task or a comment (also a file name). */
export const validTeamId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const validThreadKey = (k: unknown): k is string => typeof k === "string" && /^[tn]-[A-Za-z0-9_-]{1,300}$/.test(k);

export const clampProgress = (v: unknown): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
};

/** Document of a node (`<docId>` or `<docId>:<interfaceId>`). */
export const nodeDoc = (node: string): string => node.split(":")[0] ?? "";

/** Node of an interface published by a part. */
export const ifaceTeamNode = (docId: string, ifaceId: string): string => `${docId}:${ifaceId}`;

/** File-safe, reversible form of a node (`_` and every other character outside `[A-Za-z0-9-]` as `_hh`). */
const encodeNode = (node: string): string => [...new TextEncoder().encode(node)].map((b) => (/[A-Za-z0-9-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `_${b.toString(16).padStart(2, "0")}`)).join("");

/** Thread of a task, or of the node outside any task. */
export const threadKey = (node: string, task?: string): string => (task ? `t-${task}` : `n-${encodeNode(node)}`);

export const liveTasks = (t: Team | undefined): Task[] => Object.values(t?.tasks ?? {}).filter((x) => !x.deleted).sort((a, b) => (a.created === b.created ? a.id.localeCompare(b.id) : a.created.localeCompare(b.created)));
export const tasksOfNode = (t: Team | undefined, node: string): Task[] => liveTasks(t).filter((x) => x.node === node);
export const commentsOf = (t: Team | undefined, node: string, task?: string): TeamComment[] => t?.threads[threadKey(node, task)]?.comments ?? [];
export const isOpen = (task: Task): boolean => task.status !== "done";

/** Tasks it waits for that are not done (a deleted one does not block). */
export function blockedBy(t: Team | undefined, task: Task): Task[] {
  return task.dependsOn.map((id) => t?.tasks[id]).filter((d): d is Task => !!d && !d.deleted && d.status !== "done");
}

// --- Operations ----------------------------------------------------------------------------------------------------------------

export interface TaskInput {
  id: string;
  title: string;
  node: string;
  assignee?: string;
  status?: TaskStatus;
  progress?: number;
  due?: string;
  dependsOn?: string[];
}

/** Fields of a task that an update may change; null clears an optional field. */
export interface TaskPatch {
  title?: string;
  node?: string;
  assignee?: string | null;
  status?: TaskStatus;
  progress?: number;
  due?: string | null;
  dependsOn?: string[];
  /** Issue of the forge (null: unlinked). */
  issue?: number | null;
}

export interface CommentInput {
  id: string;
  node: string;
  task?: string;
  text: string;
  parent?: string;
  anchor?: unknown;
}

export interface TeamResult {
  team: Team;
  /** Files to write: these tasks, these threads, the index. */
  tasks: string[];
  threads: string[];
  index: boolean;
  /** Discussion items to write: pages, votes, closed polls. */
  pages?: string[];
  votes?: string[];
  closings?: string[];
  /** Badges of these documents to write. */
  badges?: string[];
}

const MAX_TITLE = 300;
const MAX_TEXT = 8000;
const MAX_NODE = 200;

function checkNode(p: Project, node: string): void {
  if (typeof node !== "string" || !node || node.length > MAX_NODE) throw new ProjectError("bad-format", "node");
  if (!documentOf(p, nodeDoc(node))) throw new ProjectError("unknown-document", nodeDoc(node));
}

const isMember = (p: Project, user: string) => p.members.some((m) => m.name === user);

/** Who may change a task: an owner, its author, the member in charge, anyone while nobody is in charge. */
export const canEditTask = (p: Project, task: Task, user: string): boolean => isManager(p, user) || task.createdBy === user || task.assignee === user || !task.assignee;

function liveTask(t: Team, id: string): Task {
  const task = t.tasks[id];
  if (!task || task.deleted) throw new ProjectError("unknown-task", id);
  return task;
}

/** Dependencies of `id`: known live tasks, and no loop back to `id`. */
function checkDeps(t: Team, id: string, deps: string[]): string[] {
  const list = [...new Set(deps)];
  for (const d of list) {
    if (d === id) throw new ProjectError("cycle", d);
    liveTask(t, d);
  }
  const seen = new Set<string>();
  const stack = [...list];
  while (stack.length) {
    const n = stack.pop()!;
    if (n === id) throw new ProjectError("cycle", id);
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(t.tasks[n]?.dependsOn ?? []));
  }
  return list;
}

/** Status and progress kept consistent: done is 100 %, work started on a task to do puts it in progress. */
function settle(task: Task, patch: { status?: TaskStatus; progress?: number }): Task {
  const out = { ...task };
  if (patch.progress !== undefined) out.progress = clampProgress(patch.progress);
  if (patch.status !== undefined) out.status = patch.status;
  if (out.status === "done") out.progress = 100;
  else if (patch.status === undefined && out.status === "todo" && out.progress > 0) out.status = "doing";
  return out;
}

const cleanTitle = (s: unknown) => {
  const v = String(s ?? "").trim();
  if (!v || v.length > MAX_TITLE) throw new ProjectError("bad-format", "title");
  return v;
};

export function createTask(t: Team, p: Project, input: TaskInput, actor: Actor): TeamResult {
  if (!validTeamId(input.id)) throw new ProjectError("bad-format", "task");
  if (t.tasks[input.id]) throw new ProjectError("duplicate-task", input.id);
  checkNode(p, input.node);
  if (input.assignee && !isMember(p, input.assignee)) throw new ProjectError("unknown-member", input.assignee);
  const status = input.status && TASK_STATUSES.includes(input.status) ? input.status : "todo";
  const base: Task = {
    format: PROJECT_FORMAT,
    id: input.id,
    title: cleanTitle(input.title),
    node: input.node,
    ...(input.assignee ? { assignee: input.assignee } : {}),
    status: "todo",
    progress: 0,
    ...(input.due ? { due: input.due } : {}),
    dependsOn: checkDeps(t, input.id, input.dependsOn ?? []),
    createdBy: actor.user,
    created: actor.now,
    updatedBy: actor.user,
    updated: actor.now,
  };
  const task = settle(base, { ...(input.status ? { status } : {}), progress: input.progress ?? 0 });
  return { team: { ...t, tasks: { ...t.tasks, [task.id]: task } }, tasks: [task.id], threads: [], index: true };
}

/**
 * Changes the given fields only: two people changing different fields of a task both keep their change; the same
 * field, the last one wins.
 */
export function updateTask(t: Team, p: Project, id: string, patch: TaskPatch, actor: Actor): TeamResult {
  const cur = liveTask(t, id);
  if (!canEditTask(p, cur, actor.user)) throw new ProjectError("forbidden", id);
  let next: Task = { ...cur, updatedBy: actor.user, updated: actor.now };
  if (patch.title !== undefined) next.title = cleanTitle(patch.title);
  if (patch.node !== undefined) {
    checkNode(p, patch.node);
    next.node = patch.node;
  }
  if (patch.assignee !== undefined) {
    if (patch.assignee === null || patch.assignee === "") delete next.assignee;
    else {
      if (!isMember(p, patch.assignee)) throw new ProjectError("unknown-member", patch.assignee);
      next.assignee = patch.assignee;
    }
  }
  if (patch.due !== undefined) {
    if (patch.due) next.due = patch.due;
    else delete next.due;
  }
  if (patch.dependsOn !== undefined) next.dependsOn = checkDeps(t, id, patch.dependsOn);
  if (patch.issue !== undefined) {
    if (patch.issue === null) delete next.issue;
    else if (Number.isInteger(patch.issue) && patch.issue > 0) next.issue = patch.issue;
    else throw new ProjectError("bad-format", "issue");
  }
  if (patch.status !== undefined && !TASK_STATUSES.includes(patch.status)) throw new ProjectError("bad-format", "status");
  next = settle(next, patch);
  return { team: { ...t, tasks: { ...t.tasks, [id]: next } }, tasks: [id], threads: [], index: false };
}

/** Deleted (tombstone) by its author or an owner; the tasks that waited for it no longer do. */
export function deleteTask(t: Team, p: Project, id: string, actor: Actor): TeamResult {
  const cur = liveTask(t, id);
  if (cur.createdBy !== actor.user && !isManager(p, actor.user)) throw new ProjectError("forbidden", id);
  const tasks = { ...t.tasks, [id]: { ...cur, deleted: true, updatedBy: actor.user, updated: actor.now } };
  const touched = [id];
  for (const x of Object.values(t.tasks)) {
    if (x.id === id || !x.dependsOn.includes(id)) continue;
    tasks[x.id] = { ...x, dependsOn: x.dependsOn.filter((d) => d !== id) };
    touched.push(x.id);
  }
  return { team: { ...t, tasks }, tasks: touched, threads: [], index: false };
}

function findComment(t: Team, id: string): [Thread, TeamComment] {
  for (const th of Object.values(t.threads)) {
    const c = th.comments.find((x) => x.id === id);
    if (c) return [th, c];
  }
  throw new ProjectError("unknown-comment", id);
}

const cleanText = (s: unknown) => {
  const v = String(s ?? "").trim();
  if (!v || v.length > MAX_TEXT) throw new ProjectError("bad-format", "text");
  return v;
};

export function addComment(t: Team, p: Project, input: CommentInput, actor: Actor): TeamResult {
  if (!validTeamId(input.id)) throw new ProjectError("bad-format", "comment");
  let node = input.node;
  if (input.task) node = liveTask(t, input.task).node;
  else if (node.startsWith("page:")) {
    // Thread of a discussion page.
    if (!t.pages?.[node.slice(5)]) throw new ProjectError("unknown-page", node.slice(5));
  } else checkNode(p, node);
  const key = threadKey(node, input.task);
  const th = t.threads[key] ?? { format: PROJECT_FORMAT, key, comments: [] };
  if (Object.values(t.threads).some((x) => x.comments.some((c) => c.id === input.id))) throw new ProjectError("duplicate-comment", input.id);
  if (input.parent && !th.comments.some((c) => c.id === input.parent)) throw new ProjectError("unknown-comment", input.parent);
  const c: TeamComment = {
    id: input.id,
    node,
    ...(input.task ? { task: input.task } : {}),
    author: actor.user,
    text: cleanText(input.text),
    created: actor.now,
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.anchor !== undefined ? { anchor: input.anchor } : {}),
  };
  return { team: { ...t, threads: { ...t.threads, [key]: { ...th, comments: [...th.comments, c] } } }, tasks: [], threads: [key], index: !t.threads[key] };
}

/** Edited by its author only. */
export function editComment(t: Team, id: string, text: string, actor: Actor): TeamResult {
  const [th, c] = findComment(t, id);
  if (c.deleted) throw new ProjectError("unknown-comment", id);
  if (c.author !== actor.user) throw new ProjectError("forbidden", id);
  const next = { ...c, text: cleanText(text), edited: actor.now };
  return { team: { ...t, threads: { ...t.threads, [th.key]: { ...th, comments: th.comments.map((x) => (x.id === id ? next : x)) } } }, tasks: [], threads: [th.key], index: false };
}

/** Deleted by its author or an owner: its text goes, its place in the thread stays (answers keep their parent). */
export function deleteComment(t: Team, p: Project, id: string, actor: Actor): TeamResult {
  const [th, c] = findComment(t, id);
  if (c.author !== actor.user && !isManager(p, actor.user)) throw new ProjectError("forbidden", id);
  const next: TeamComment = { ...c, text: "", deleted: true, edited: actor.now };
  delete next.anchor;
  return { team: { ...t, threads: { ...t.threads, [th.key]: { ...th, comments: th.comments.map((x) => (x.id === id ? next : x)) } } }, tasks: [], threads: [th.key], index: false };
}

/** Progress set by hand on a node (null: computed again from its tasks and children). */
export function setNodeProgress(t: Team, p: Project, node: string, value: number | null): TeamResult {
  checkNode(p, node);
  const progress = { ...t.progress };
  if (value === null) delete progress[node];
  else progress[node] = clampProgress(value);
  return { team: { ...t, progress }, tasks: [], threads: [], index: true };
}

/**
 * "Take the part": the task of the document in progress, in the name of the actor (created if needed). The
 * reservation itself is made by applyOp in the same operation.
 */
export function takeTask(t: Team, p: Project, docId: string, input: { task: string; title?: string; due?: string }, actor: Actor): TeamResult {
  const cur = t.tasks[input.task];
  if (cur && !cur.deleted) {
    if (cur.assignee && cur.assignee !== actor.user && !isManager(p, actor.user)) throw new ProjectError("forbidden", input.task);
    return updateTask(t, p, input.task, { assignee: actor.user, status: "doing", ...(input.due ? { due: input.due } : {}) }, actor);
  }
  const doc = documentOf(p, docId);
  return createTask(t, p, { id: input.task, title: input.title?.trim() || doc?.name || docId, node: docId, assignee: actor.user, status: "doing", ...(input.due ? { due: input.due } : {}) }, actor);
}

/** A fork of the document is proposed: the actor's tasks in progress on it are to review. */
export function proposeTasks(t: Team, docId: string, actor: Actor): TeamResult {
  const tasks = { ...t.tasks };
  const touched: string[] = [];
  for (const x of liveTasks(t)) {
    if (nodeDoc(x.node) !== docId || x.assignee !== actor.user || x.status !== "doing") continue;
    tasks[x.id] = { ...x, status: "review", updatedBy: actor.user, updated: actor.now };
    touched.push(x.id);
  }
  return { team: { ...t, tasks }, tasks: touched, threads: [], index: false };
}

/**
 * Decision on a change request: the proposer's tasks in review on the document go to done (accepted) or back to doing
 * (rejected).
 */
export function decideTasks(t: Team, docId: string, proposer: string, accepted: boolean, actor: Actor): TeamResult {
  const tasks = { ...t.tasks };
  const touched: string[] = [];
  for (const x of liveTasks(t)) {
    if (nodeDoc(x.node) !== docId || x.assignee !== proposer || x.status !== "review") continue;
    tasks[x.id] = { ...x, status: accepted ? "done" : "doing", ...(accepted ? { progress: 100 } : {}), updatedBy: actor.user, updated: actor.now };
    touched.push(x.id);
  }
  return { team: { ...t, tasks }, tasks: touched, threads: [], index: false };
}

// --- Follow-up of the graph -------------------------------------------------------------------------------------------------

export interface NodeFollowUp {
  progress?: number;
  openTasks: number;
  comments: number;
}

/**
 * Follow-up of each node: open tasks, comments (task threads included) and progress. Progress of a node: set by hand
 * if it is, 100 if its document carries the « Done » badge, otherwise the mean of its tasks, otherwise the value of its
 * state badge (to start 0, draft 20, in progress 50, to review 80: badges.ts); an assembly with no hand-set value rolls up its children along the
 * occurrences, each weighted by how many times it is placed, with its own tasks weighing as one child. A node without
 * any of these has no progress (not 0: nothing says where it stands).
 *
 * `children`: occurrences of each document (child document id → count).
 */
export function followUp(t: Team | undefined, nodes: readonly string[], children: Record<string, Record<string, number>> = {}): Record<string, NodeFollowUp> {
  const tasks = liveTasks(t);
  const own = new Map<string, Task[]>();
  for (const x of tasks) own.set(x.node, [...(own.get(x.node) ?? []), x]);
  const comments = new Map<string, number>();
  for (const th of Object.values(t?.threads ?? {})) for (const c of th.comments) {
      const task = c.task ? t?.tasks[c.task] : undefined;
      if (c.deleted || task?.deleted) continue;
      // A task moved to another node takes its thread along.
      const node = task?.node ?? c.node;
      comments.set(node, (comments.get(node) ?? 0) + 1);
    }

  const memo = new Map<string, number | undefined>();
  const progress = (node: string, guard: Set<string>): number | undefined => {
    if (memo.has(node)) return memo.get(node);
    if (guard.has(node)) return undefined;
    guard.add(node);
    let out: number | undefined = t?.progress[node];
    const state = node.includes(":") ? null : (t?.badges?.[node]?.state?.id ?? null);
    if (out === undefined && state === "done") out = 100;
    if (out === undefined) {
      const list = own.get(node) ?? [];
      const mine = list.length ? list.reduce((a, x) => a + x.progress, 0) / list.length : undefined;
      let sum = mine ?? 0;
      let weight = mine === undefined ? 0 : 1;
      for (const [child, count] of Object.entries(children[node] ?? {})) {
        const v = progress(child, guard);
        if (v === undefined || count <= 0) continue;
        sum += v * count;
        weight += count;
      }
      out = weight ? sum / weight : undefined;
      if (out === undefined && state) out = BADGE_STATE_PROGRESS[state];
    }
    guard.delete(node);
    memo.set(node, out);
    return out;
  };

  const res: Record<string, NodeFollowUp> = {};
  for (const n of nodes) {
    const p = progress(n, new Set());
    res[n] = { openTasks: (own.get(n) ?? []).filter(isOpen).length, comments: comments.get(n) ?? 0, ...(p !== undefined ? { progress: Math.round(p) } : {}) };
  }
  return res;
}
