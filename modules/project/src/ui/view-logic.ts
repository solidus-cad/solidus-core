import type { GraphNode, ProjectGraph } from "../engine/index.ts";

/**
 * Logic of the Project ribbon tab (no Solid, no application import: unit-tested in Node).
 *
 * The tab sits at the far left of the ribbon, before Design, as soon as the user has a project (open, known on this
 * computer, online, invited to one, or left open last time). Its central view replaces the 3D view with sub-views.
 */

/** Sub-views of the Project tab, in the order of their bar. */
export const SUBVIEWS = ["projects", "architecture", "discussion", "tasks", "requests", "wiki", "members", "activity", "moderation"] as const;
export type Subview = (typeof SUBVIEWS)[number];

export interface SubviewContext {
  /** A project is open. */
  open: boolean;
  /** The user may moderate the open project (online, owner, admin or designated moderator). */
  canModerate: boolean;
}

/** Sub-views offered: « My projects » always; those of the open project; Moderation for who may moderate. */
export function availableSubviews(c: SubviewContext): Subview[] {
  if (!c.open) return ["projects"];
  return SUBVIEWS.filter((s) => s !== "moderation" || c.canModerate);
}

/** Sub-view to show: the one asked when it is offered, otherwise the architecture of an open project, else My projects. */
export function effectiveSubview(asked: Subview, c: SubviewContext): Subview {
  const list = availableSubviews(c);
  if (list.includes(asked)) return asked;
  return c.open ? "architecture" : "projects";
}

export interface TabVisibility {
  open: boolean;
  /** Projects opened before on this computer (local or online working copies). */
  recent: number;
  /** Online projects of the account (owner or member). */
  onlineMine: number;
  invitations: number;
  /** A project left open last time that could not be reopened without a click. */
  resumable: boolean;
}

/** The Project tab is shown as soon as the user has a project; never for someone who has none. */
export const projectTabVisible = (v: TabVisibility): boolean => v.open || v.recent > 0 || v.onlineMine > 0 || v.invitations > 0 || v.resumable;

// --- Projects opened before -------------------------------------------------------------------------------------------------

export interface RecentProject {
  /** Folder of the project (path on the desktop, folder of the browser's storage, "" for the web folder). */
  root: string;
  name: string;
  /** ISO date of the last opening. */
  at: string;
}

/** Number of projects remembered. */
export const RECENT_MAX = 12;

/** List of the projects opened before, with this one first (same folder: one entry), at most `RECENT_MAX`. */
export function withRecent(list: readonly RecentProject[], p: RecentProject): RecentProject[] {
  return [p, ...list.filter((x) => x.root !== p.root)].slice(0, RECENT_MAX);
}

/** Reads the stored list; anything unreadable gives an empty list. */
export function parseRecent(raw: string | null): RecentProject[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is RecentProject => !!x && typeof x === "object" && typeof (x as RecentProject).root === "string" && typeof (x as RecentProject).name === "string")
      .map((x) => ({ root: x.root, name: x.name, at: typeof x.at === "string" ? x.at : "" }))
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

// --- Architecture: sub-assemblies folded / unfolded ---------------------------------------------------------------------------

export interface FoldedGraph {
  graph: ProjectGraph;
  /** Nodes hidden under each folded node (documents placed below it, and their interfaces). */
  hiddenUnder: Record<string, number>;
  /** Nodes that place other documents (assemblies): they can be folded. */
  foldable: Set<string>;
}

/**
 * Product graph with folded sub-assemblies: a document only placed (occurrence edges) below folded nodes is hidden,
 * with its interfaces and its edges; a part placed both under a folded and an unfolded assembly stays. Documents
 * outside the product tree (drawings, lone parts) always stay.
 */
export function foldGraph(g: ProjectGraph, folded: ReadonlySet<string>): FoldedGraph {
  const occ = g.edges.filter((e) => e.kind === "occurrence");
  const kids = new Map<string, string[]>();
  const placed = new Set<string>();
  for (const e of occ) {
    kids.set(e.from, [...(kids.get(e.from) ?? []), e.to]);
    placed.add(e.to);
  }
  const foldable = new Set([...kids.keys()]);
  const docs = g.nodes.filter((n) => n.type === "document");
  // Visible documents: from the roots (not placed anywhere), down the occurrences of unfolded nodes.
  const visible = new Set<string>();
  const queue = docs.filter((n) => !placed.has(n.id)).map((n) => n.id);
  for (const id of queue) visible.add(id);
  while (queue.length) {
    const n = queue.shift()!;
    if (folded.has(n)) continue;
    for (const k of kids.get(n) ?? []) {
      if (visible.has(k)) continue;
      visible.add(k);
      queue.push(k);
    }
  }
  // A cycle of occurrences with no root: shown rather than lost.
  if (!visible.size) for (const n of docs) visible.add(n.id);
  const shown = (n: GraphNode) => (n.type === "document" ? visible.has(n.id) : visible.has(`doc:${n.docId}`));
  const nodes = g.nodes.filter(shown);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  // Count of hidden nodes below each folded node (its whole subtree, interfaces included).
  const hiddenUnder: Record<string, number> = {};
  for (const f of folded) {
    if (!ids.has(f)) continue;
    const seen = new Set<string>();
    const stack = [...(kids.get(f) ?? [])];
    while (stack.length) {
      const n = stack.pop()!;
      if (seen.has(n) || visible.has(n)) continue;
      seen.add(n);
      stack.push(...(kids.get(n) ?? []));
    }
    const ifaces = g.nodes.filter((n) => n.type === "interface" && seen.has(`doc:${n.docId}`)).length;
    if (seen.size) hiddenUnder[f] = seen.size + ifaces;
  }
  return { graph: { nodes, edges }, hiddenUnder, foldable };
}

/** Zoom of the architecture view, kept between bounds; `factor` multiplies the current zoom. */
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 3;
export const clampZoom = (z: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

/**
 * Zoom about a point of the screen (the mouse): the point under the cursor stays in place. `pan` is the offset of the
 * drawing in screen pixels, `at` the cursor relative to the view.
 */
export function zoomAt(view: { zoom: number; pan: { x: number; y: number } }, factor: number, at: { x: number; y: number }): { zoom: number; pan: { x: number; y: number } } {
  const zoom = clampZoom(view.zoom * factor);
  const k = zoom / view.zoom;
  return { zoom, pan: { x: at.x - (at.x - view.pan.x) * k, y: at.y - (at.y - view.pan.y) * k } };
}

/** Zoom and offset that fit a drawing of `size` into a view of `box` (margin in pixels), never above 1. */
export function fitView(size: { w: number; h: number }, box: { w: number; h: number }, margin = 16): { zoom: number; pan: { x: number; y: number } } {
  if (size.w <= 0 || size.h <= 0 || box.w <= 0 || box.h <= 0) return { zoom: 1, pan: { x: 0, y: 0 } };
  const zoom = clampZoom(Math.min(1, (box.w - 2 * margin) / size.w, (box.h - 2 * margin) / size.h));
  return { zoom, pan: { x: (box.w - size.w * zoom) / 2, y: Math.max(margin, (box.h - size.h * zoom) / 2) } };
}


// --- Adding under an assembly of the architecture (lot B) ------------------------------------------------------------------

/** Who adds and where: rights in the project, state of the target assembly. */
export interface AddHereContext {
  /** Barred from the project (moderation). */
  banned: boolean;
  /** Online project the user has not joined (read-only). */
  notMember: boolean;
  /** Someone else's active reservation on the target assembly (their name), else null. */
  reservedBy: string | null;
  /** Working file of the target assembly unreadable. */
  unreadable: boolean;
}

/** Why nothing can be added under the target assembly (key of the text), null when it can. */
export type AddHereDenial = "banned" | "notMember" | "reserved" | "unreadable";
export function addHereDenial(c: AddHereContext): AddHereDenial | null {
  if (c.banned) return "banned";
  if (c.notMember) return "notMember";
  if (c.unreadable) return "unreadable";
  if (c.reservedBy) return "reserved";
  return null;
}

/** Name of a new document as typed (trimmed, spaces collapsed, at most 80 characters); empty: refused. */
export const cleanDocName = (name: string): string => name.replace(/\s+/g, " ").trim().slice(0, 80);

/**
 * Project documents that can be placed under the assembly `target` (graph node ids `doc:<id>`): parts and
 * assemblies, never the target itself nor an assembly that already contains it (no loop), sorted by name.
 */
export function insertCandidates(g: ProjectGraph, target: string): GraphNode[] {
  const below = new Map<string, string[]>();
  for (const e of g.edges) if (e.kind === "occurrence") below.set(e.from, [...(below.get(e.from) ?? []), e.to]);
  const contains = (from: string, seen = new Set<string>()): boolean => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (below.get(from) ?? []).some((x) => contains(x, seen));
  };
  return g.nodes
    .filter((n) => n.type === "document" && (n.kind === "part" || n.kind === "assembly") && n.id !== target && !(n.kind === "assembly" && contains(n.id)))
    .sort((a, b) => a.name.localeCompare(b.name));
}
