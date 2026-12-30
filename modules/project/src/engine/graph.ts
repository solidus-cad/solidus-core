// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { dirOf, joinPath, normalizePath, parseProjectPath } from "./content.ts";
import { documentAt, documentOf } from "./project.ts";
import { docState, type DocState } from "./reservations.ts";
import { branchList, headOf } from "./versions.ts";
import { occurrenceStatus } from "./occurrences.ts";
import { followUp, ifaceTeamNode, type Team } from "./team.ts";
import { MAIN, type DocRefs, type Project, type ProjectDocument, type Reservations, type Version } from "./types.ts";

/**
 * Project graph: what depends on what, computed from the documents themselves (never stored, one source of truth).
 *
 * Nodes: the project documents (parts, assemblies, drawings, CAM programs, module documents) and the published
 * interfaces of the parts (skeletons above all). An edge `from → to` reads "from depends on to":
 * - `occurrence`: assembly → part or sub-assembly it places (frozen on a version, or on a branch working copy);
 * - `interface`: published interface → the part that publishes it;
 * - `derive`: part → interface brought in by a Derive feature (or the source part when no interface is named);
 * - `mate`: assembly → interface targeted by one of its constraints;
 * - `drawing` / `cam`: drawing or CAM program → the model it shows or machines;
 * - `reference`: any other document reference (module document).
 * The impact of a change of a node is the set of the nodes that depend on it, directly or not.
 */

export type GraphEdgeKind = "occurrence" | "interface" | "derive" | "mate" | "drawing" | "cam" | "reference";

/**
 * State of a document in the team flow: `todo` nothing published yet, `progress` someone takes care of it, `review` a
 * proposed fork waits for a decision, `done` published and free.
 */
export type GraphState = "todo" | "progress" | "review" | "done";

/**
 * Team follow-up of a node (tasks, comments, progress: team.ts), filled by `withFollowUp`; the view draws them when present.
 */
export interface GraphNodeFollowUp {
  /** Progress, 0 to 100 (ring on the node). */
  progress?: number;
  /** Open tasks on the node (badge). */
  openTasks?: number;
  /** Comments on the node (badge). */
  comments?: number;
}

export interface GraphDocNode extends GraphNodeFollowUp {
  type: "document";
  id: string;
  docId: string;
  kind: string;
  name: string;
  path: string;
  state: GraphState;
  /** Reservation state (free, reserved, asleep) and its holder. */
  reservation: DocState;
  holder: string | null;
  /** Head of main (null: nothing published). */
  head: string | null;
  /** Published versions known for this document (all branches). */
  versions: number;
  /** Open branches other than main (forks included). */
  branches: string[];
  /** Occurrences of this assembly frozen on an older version than the head of main. */
  updates: number;
  /** The document file could not be read (missing, unreadable). */
  unreadable?: boolean;
}

export interface GraphIfaceNode extends GraphNodeFollowUp {
  type: "interface";
  id: string;
  /** Part that publishes the interface. */
  docId: string;
  ifaceId: string;
  name: string;
  /** Interface kind (plane, axis, body…). */
  kind: string;
  /** Referenced by a derive feature or a constraint but no longer published by its part. */
  missing?: boolean;
}

export type GraphNode = GraphDocNode | GraphIfaceNode;

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  /** How many references this edge stands for (occurrences of the same part, constraints on the same interface). */
  count: number;
  /** Occurrence frozen on a published version (`occurrence`). */
  frozen?: string;
  /** Occurrence of a branch working copy (`occurrence`). */
  branch?: string;
  /** Frozen occurrence behind the head of main. */
  updateAvailable?: boolean;
}

export interface ProjectGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Top-level JSON files of a document archive (document.json, assembly.json, references.json…). */
export type DocFiles = Record<string, unknown>;

export interface GraphInput {
  project: Project;
  /** Parsed files of each document, by project document id (working file of main); absent: unreadable. */
  files: Record<string, DocFiles | undefined>;
  /** Branches of the documents (state of the project). */
  refs?: Record<string, DocRefs>;
  reservations?: Reservations;
  /** Known published versions, by id. */
  versions?: Record<string, Version>;
  /** ISO date (reservation state). */
  now?: string;
}

/** Node id of a project document. */
export const docNodeId = (docId: string): string => `doc:${docId}`;
/** Node id of a published interface. */
export const ifaceNodeId = (docId: string, ifaceId: string): string => `iface:${docId}:${ifaceId}`;

// --- Reading the documents ------------------------------------------------------------------------------------------------

interface RefEntry {
  id?: string;
  kind?: string;
  path?: string;
  absolute?: string;
}

interface Component {
  id?: string;
  partId?: string;
  assemblyId?: string;
  suppressed?: boolean;
}

interface MateLike {
  a?: { component?: string; iface?: string };
  b?: { component?: string; iface?: string };
  suppressed?: boolean;
}

interface IfaceLike {
  id?: string;
  name?: string;
  kind?: string;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Main JSON of a document archive: the file whose `format` names the document (cad.part, cad.assembly, cad.drawing…). */
function mainJson(files: DocFiles): Record<string, unknown> | null {
  for (const name of ["document.json", "assembly.json"]) if (obj(files[name])) return obj(files[name]);
  for (const [name, v] of Object.entries(files)) if (name !== "references.json" && typeof obj(v)?.format === "string") return obj(v);
  return null;
}

/** Where a reference points: project document, and the frozen version or branch of a `.cadycam/` copy. */
interface Target {
  docId: string;
  frozen?: string;
  branch?: string;
}

function graphState(reservation: DocState, head: string | null, proposed: boolean): GraphState {
  if (reservation === "reserved") return "progress";
  if (proposed) return "review";
  return head ? "done" : "todo";
}

/** Project graph of the documents (see the top of the file). Pure: same documents, same graph. */
export function buildProjectGraph(input: GraphInput): ProjectGraph {
  const { project } = input;
  const refsOf = (docId: string) => input.refs?.[docId];
  const versionList = Object.values(input.versions ?? {});
  const getVersion = (id: string) => input.versions?.[id];

  // Document id written in each file (it may differ from the project id): derive sources and module documents use it.
  const byFileId = new Map<string, string>();
  for (const d of project.documents) {
    const id = mainJson(input.files[d.id] ?? {})?.id;
    if (typeof id === "string" && !byFileId.has(id)) byFileId.set(id, d.id);
  }
  const byId = (id: string | undefined): Target | null => {
    if (!id) return null;
    if (documentOf(project, id)) return { docId: id };
    const f = byFileId.get(id);
    if (f) return { docId: f };
    // Branch or version copy opened under a derived id (`<docId>-b-…` / `<docId>-v-…`).
    const m = /^(.+)-(?:b|v)-[A-Za-z0-9_-]+$/.exec(id);
    return m && documentOf(project, m[1]!) ? { docId: m[1]! } : null;
  };
  /** Reference of `owner` (path relative to its file, or to the project folder in a version) → target. */
  const resolveRef = (owner: ProjectDocument, r: RefEntry): Target | null => {
    if (typeof r.path === "string" && r.path) {
      for (const rel of [joinPath(dirOf(owner.path), r.path), normalizePath(r.path)]) {
        const pp = parseProjectPath(rel);
        if (pp?.kind === "snapshot" && documentOf(project, pp.docId)) return { docId: pp.docId, frozen: pp.version };
        if (pp?.kind === "work" && documentOf(project, pp.docId)) return { docId: pp.docId, branch: pp.branch };
        const d = !pp ? documentAt(project, rel) : undefined;
        if (d) return { docId: d.id };
      }
    }
    return byId(r.id);
  };

  // Document nodes and the published interfaces.
  const nodes: GraphNode[] = [];
  const ifaces = new Map<string, GraphIfaceNode>();
  const edges = new Map<string, GraphEdge>();
  const addEdge = (from: string, to: string, kind: GraphEdgeKind, extra: Partial<GraphEdge> = {}) => {
    if (from === to) return;
    const key = `${from}|${to}|${kind}|${extra.frozen ?? ""}|${extra.branch ?? ""}`;
    const e = edges.get(key);
    if (e) e.count++;
    else edges.set(key, { from, to, kind, count: 1, ...extra });
  };
  const ifaceNode = (docId: string, ifaceId: string, missing: boolean): string => {
    const id = ifaceNodeId(docId, ifaceId);
    if (!ifaces.has(id)) {
      const n: GraphIfaceNode = { type: "interface", id, docId, ifaceId, name: ifaceId, kind: "", ...(missing ? { missing: true } : {}) };
      ifaces.set(id, n);
      addEdge(id, docNodeId(docId), "interface");
    }
    return id;
  };

  const docNodes = new Map<string, GraphDocNode>();
  for (const d of project.documents) {
    const refs = refsOf(d.id);
    const head = refs ? headOf(refs, MAIN) : null;
    const res = input.reservations
      ? docState(input.reservations, d.id, versionList.filter((v) => v.docId === d.id), input.now ?? new Date().toISOString(), project.settings.reservationDays)
      : { state: "free" as DocState };
    const open = refs ? branchList(refs).filter((b) => b.name !== MAIN && (b.status === "active" || b.status === "proposed")) : [];
    const n: GraphDocNode = {
      type: "document",
      id: docNodeId(d.id),
      docId: d.id,
      kind: d.kind,
      name: d.name,
      path: d.path,
      state: graphState(res.state, head, open.some((b) => b.status === "proposed")),
      reservation: res.state,
      holder: res.info && res.state === "reserved" ? res.info.reservation.by : null,
      head,
      versions: versionList.filter((v) => v.docId === d.id).length,
      branches: open.map((b) => b.name),
      updates: 0,
      ...(input.files[d.id] ? {} : { unreadable: true }),
    };
    docNodes.set(d.id, n);
    nodes.push(n);
    for (const i of arr<IfaceLike>(mainJson(input.files[d.id] ?? {})?.interfaces)) {
      if (typeof i?.id !== "string") continue;
      ifaceNode(d.id, i.id, false);
      const node = ifaces.get(ifaceNodeId(d.id, i.id))!;
      node.name = String(i.name ?? i.id);
      node.kind = String(i.kind ?? "");
    }
  }
  /** Interface of a target document: its node (flagged missing if the part does not publish it). */
  const ifaceOf = (docId: string, ifaceId: string) => ifaceNode(docId, ifaceId, !ifaces.has(ifaceNodeId(docId, ifaceId)));

  for (const d of project.documents) {
    const files = input.files[d.id];
    if (!files) continue;
    const from = docNodeId(d.id);
    const main = mainJson(files);
    const refEntries = arr<RefEntry>(obj(files["references.json"])?.references);
    const fromRefs = new Map<string, Target>();
    for (const r of refEntries) {
      const t = resolveRef(d, r);
      if (t && typeof r.id === "string") fromRefs.set(r.id, t);
    }
    const target = (id: string | undefined): Target | null => (id ? (fromRefs.get(id) ?? byId(id)) : null);

    if (main?.format === "cad.assembly" || d.kind === "assembly") {
      // Occurrences, and which project document each component shows (for the constraints).
      const compDoc = new Map<string, string>();
      for (const c of arr<Component>(main?.components)) {
        if (!c || c.suppressed) continue;
        const t = target(c.assemblyId || c.partId);
        if (!t) continue;
        if (c.id) compDoc.set(c.id, t.docId);
        let updateAvailable = false;
        if (t.frozen) {
          updateAvailable = occurrenceStatus({ docId: t.docId, frozen: t.frozen }, refsOf(t.docId), getVersion).updateAvailable;
          if (updateAvailable) docNodes.get(d.id)!.updates++;
        }
        addEdge(from, docNodeId(t.docId), "occurrence", { ...(t.frozen ? { frozen: t.frozen, updateAvailable } : {}), ...(t.branch && t.branch !== MAIN ? { branch: t.branch } : {}) });
      }
      for (const m of arr<MateLike>(main?.mates)) {
        if (!m || m.suppressed) continue;
        for (const ref of [m.a, m.b]) {
          const owner = ref?.component ? compDoc.get(ref.component) : undefined;
          if (owner && ref?.iface) addEdge(from, ifaceOf(owner, ref.iface), "mate");
        }
      }
      continue;
    }

    if (main?.format === "cad.part" || d.kind === "part") {
      for (const f of arr<{ type?: string; suppressed?: boolean; derive?: { source?: string; ifaces?: string[] } }>(main?.features)) {
        if (f?.type !== "derive" || f.suppressed || !f.derive) continue;
        const t = byId(f.derive.source);
        if (!t) continue;
        const list = arr<string>(f.derive.ifaces).filter((x) => typeof x === "string");
        if (!list.length) addEdge(from, docNodeId(t.docId), "derive");
        for (const i of list) addEdge(from, ifaceOf(t.docId, i), "derive");
      }
      continue;
    }

    // Drawing, CAM program, other module documents: their references (and the ids the main JSON names).
    const kind: GraphEdgeKind = main?.format === "cad.drawing" || d.kind === "drawing" ? "drawing" : main?.format === "cad.cam" || d.kind === "cam" ? "cam" : "reference";
    const targets = new Map<string, Target>();
    for (const t of fromRefs.values()) targets.set(t.docId, t);
    if (kind === "cam") for (const id of [main?.partId, main?.machineId]) {
      const t = typeof id === "string" ? target(id) : null;
      if (t) targets.set(t.docId, t);
    }
    for (const t of targets.values()) addEdge(from, docNodeId(t.docId), kind, t.frozen ? { frozen: t.frozen } : {});
  }

  return { nodes: [...nodes, ...ifaces.values()], edges: [...edges.values()] };
}

/** Node of the team follow-up (task, comment) for a node of the graph: the document id, or `<docId>:<interfaceId>`. */
export const teamNode = (n: GraphNode): string => (n.type === "document" ? n.docId : ifaceTeamNode(n.docId, n.ifaceId));

/** The graph with the progress, open tasks and comments of each node (assemblies roll up their occurrences). */
export function withFollowUp(g: ProjectGraph, team: Team | undefined): ProjectGraph {
  const children: Record<string, Record<string, number>> = {};
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const e of g.edges) {
    if (e.kind !== "occurrence") continue;
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const m = (children[teamNode(a)] ??= {});
    m[teamNode(b)] = (m[teamNode(b)] ?? 0) + e.count;
  }
  const f = followUp(team, g.nodes.map(teamNode), children);
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      const x = f[teamNode(n)]!;
      const { progress: _p, openTasks: _o, comments: _c, ...rest } = n;
      return { ...rest, ...(x.progress !== undefined ? { progress: x.progress } : {}), ...(x.openTasks ? { openTasks: x.openTasks } : {}), ...(x.comments ? { comments: x.comments } : {}) } as GraphNode;
    }),
  };
}

// --- Analysis -----------------------------------------------------------------------------------------------------------------

function adjacency(g: ProjectGraph, reverse: boolean): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const e of g.edges) {
    const [a, b] = reverse ? [e.to, e.from] : [e.from, e.to];
    const l = m.get(a);
    if (l) l.push(b);
    else m.set(a, [b]);
  }
  return m;
}

function reach(adj: Map<string, string[]>, start: string): Map<string, number> {
  const seen = new Map<string, number>([[start, 0]]);
  const queue = [start];
  while (queue.length) {
    const n = queue.shift()!;
    for (const m of adj.get(n) ?? []) {
      if (seen.has(m)) continue;
      seen.set(m, seen.get(n)! + 1);
      queue.push(m);
    }
  }
  seen.delete(start);
  return seen;
}

/** Everything that depends on `nodeId`, directly or not, nearest first (the node itself left out). */
export function impactOf(g: ProjectGraph, nodeId: string): string[] {
  return [...reach(adjacency(g, true), nodeId).entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/** Everything `nodeId` depends on, directly or not. */
export function dependenciesOf(g: ProjectGraph, nodeId: string): string[] {
  return [...reach(adjacency(g, false), nodeId).entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/**
 * Would a new dependency `from → to` close a cycle (an assembly inserted into one of its own sub-assemblies, a skeleton
 * deriving from a part that derives from it)? True when `to` already depends on `from`, or `from` is `to`.
 */
export function wouldCreateCycle(g: ProjectGraph, from: string, to: string): boolean {
  return from === to || reach(adjacency(g, false), to).has(from);
}

/** Cycles already in the graph (each as a list of node ids), e.g. a hand-edited file. */
export function findCycles(g: ProjectGraph): string[][] {
  const adj = adjacency(g, false);
  const color = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const out: string[][] = [];
  const visit = (n: string) => {
    color.set(n, 1);
    stack.push(n);
    for (const m of adj.get(n) ?? []) {
      if (color.get(m) === 1) out.push(stack.slice(stack.indexOf(m)));
      else if (!color.has(m)) visit(m);
    }
    stack.pop();
    color.set(n, 2);
  };
  for (const n of g.nodes) if (!color.has(n.id)) visit(n.id);
  return out;
}

// --- Layout -------------------------------------------------------------------------------------------------------------------

export type GraphLayoutMode = "tree" | "deps";

export interface GraphLayout {
  /** Position of each node (column = layer, row = place in the layer), by node id. */
  pos: Record<string, { layer: number; row: number }>;
  layers: number;
  rows: number;
}

/**
 * Layered layout of the graph:
 * - `tree` (product tree): top assemblies first, then what they place, layer by layer down the occurrences; interfaces
 *   below the part that publishes them; drawings and programs next to their model;
 * - `deps` (dependencies): a node one layer after everything it depends on (skeleton and its interfaces first, then the
 *   parts derived from them, then the assemblies, the drawings last).
 * Rows ordered by the mean row of the neighbours of the previous layer (fewer crossings). Cycles do not loop forever.
 */
export function layoutGraph(g: ProjectGraph, mode: GraphLayoutMode): GraphLayout {
  const layer = new Map<string, number>();
  const ids = g.nodes.map((n) => n.id);
  const deps = adjacency(g, false);
  if (mode === "deps") {
    // Longest path to a node without dependencies (bounded by the node count: cycles stop).
    const memo = new Map<string, number>();
    const depth = (n: string, guard: Set<string>): number => {
      if (memo.has(n)) return memo.get(n)!;
      if (guard.has(n)) return 0;
      guard.add(n);
      let d = 0;
      for (const m of deps.get(n) ?? []) d = Math.max(d, depth(m, guard) + 1);
      guard.delete(n);
      memo.set(n, d);
      return d;
    };
    for (const id of ids) layer.set(id, depth(id, new Set()));
  } else {
    const occ = g.edges.filter((e) => e.kind === "occurrence");
    const placed = new Set(occ.map((e) => e.to));
    const kids = new Map<string, string[]>();
    for (const e of occ) kids.set(e.from, [...(kids.get(e.from) ?? []), e.to]);
    const docs = g.nodes.filter((n) => n.type === "document") as GraphDocNode[];
    const roots = docs.filter((n) => !placed.has(n.id) && (n.kind === "assembly" || kids.has(n.id)));
    const queue = roots.map((n) => n.id);
    for (const r of queue) layer.set(r, 0);
    while (queue.length) {
      const n = queue.shift()!;
      for (const k of kids.get(n) ?? []) {
        if (layer.has(k)) continue;
        layer.set(k, layer.get(n)! + 1);
        queue.push(k);
      }
    }
    // Documents outside the product tree (drawings, programs, lone parts): next to what they reference, else on top.
    for (const n of docs) {
      if (layer.has(n.id)) continue;
      const t = (deps.get(n.id) ?? []).map((x) => layer.get(x)).find((x) => x !== undefined);
      layer.set(n.id, t ?? 0);
    }
    for (const n of g.nodes) if (n.type === "interface") layer.set(n.id, (layer.get(docNodeId(n.docId)) ?? 0) + 1);
  }
  const byLayer: string[][] = [];
  for (const id of ids) (byLayer[layer.get(id) ?? 0] ??= []).push(id);
  const rowOf = new Map<string, number>();
  const neighbours = new Map<string, string[]>();
  for (const e of g.edges) {
    neighbours.set(e.from, [...(neighbours.get(e.from) ?? []), e.to]);
    neighbours.set(e.to, [...(neighbours.get(e.to) ?? []), e.from]);
  }
  for (let l = 0; l < byLayer.length; l++) {
    const list = byLayer[l] ?? (byLayer[l] = []);
    const key = (id: string) => {
      const rows = (neighbours.get(id) ?? []).map((n) => rowOf.get(n)).filter((r): r is number => r !== undefined);
      return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : Number.POSITIVE_INFINITY;
    };
    const keyed = list.map((id, i) => ({ id, i, k: key(id) }));
    keyed.sort((a, b) => (a.k === b.k ? a.i - b.i : a.k - b.k));
    keyed.forEach((x, row) => rowOf.set(x.id, row));
    byLayer[l] = keyed.map((x) => x.id);
  }
  const pos: GraphLayout["pos"] = {};
  for (const id of ids) pos[id] = { layer: layer.get(id) ?? 0, row: rowOf.get(id) ?? 0 };
  return { pos, layers: byLayer.length, rows: Math.max(0, ...byLayer.map((l) => l.length)) };
}
