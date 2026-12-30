import { batch, createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { strToU8 } from "fflate";
import {
  createAssemblyDocument,
  createPartDocument,
  envelopeBodies,
  IDENTITY,
  mateAccepts,
  newId,
  planeFrame,
  stableId,
  type AssemblyComponent,
  type AssemblyDocument,
  type DocComment,
  type MassProperties,
  type Mate,
  type MateRef,
  type MateRefKind,
  type MateType,
  type MachineDefinition,
  type FixtureDefinition,
  type MeshPayload,
  type SketchSolveInfo,
  type PartDocument,
  type Feature,
  type MateTopo,
  type PartInterface,
  type RecomputeResult,
  type SkeletonDisplay,
} from "@solidus-cad/sdk";
import { activateConfiguration, applyConfiguration, axisOf, captureConfiguration, chainTransform, copiesFollowSeeds, documentInConfiguration, pruneConfigurations, syncActiveConfiguration, type AssemblyBundle } from "@solidus-cad/assembly";
import { refreshEdgePath } from "./assembly/patternPath.ts";
import { publishedEntities, publishedSketch, SKELETON_COLOR, skeletonBody } from "./assembly/skeleton.ts";
import { IFACE_HOVER_LAYER, ifaceOverlay, resolveInterface, type IfaceResolution } from "./interfaces.ts";
import { faceColorsOf, faceOfTriangle, mateRefOf, remapMateRef, resolveNamed, type AsmItem, type MatePick } from "@solidus-cad/viewer";
import { syncExternalRefs, syncLinkedParts } from "./assembly/external.ts";
import { assemblyLiaisons, containsAssembly, invRigid, leavesOf, localOf, pathMatrix, setPartBoxes, solveAssembly, syncPatterns, type Leaf } from "./assembly/flex.ts";
import type { LiaisonGraph } from "@solidus-cad/assembly";
import { lang, t } from "./i18n.ts";
import { skeletonEntities, skeletonLines, skeletonPoints, skeletonPolyline, skeletonSegments, skeletonSketches, type SkeletonEntity, type SkeletonLine, type SkeletonSketch } from "./sketch/segments.ts";
import {
  computeInterferences,
  forgetKernelDoc,
  getViewer,
  lastPartResult,
  recomputeDoc,
  restoreDoc,
  restorePartSession,
  setMessage,
  setPartMeshVisible,
  state,
  takePartSession,
  startedFromAutosave,
  type PartSession,
} from "./store.ts";
import { saveActive, saveBlob } from "./files.ts";
import { saveDoc } from "./docfiles/documents.ts";
import { forgetDocFile } from "./docfiles/fs.ts";
import { forgetMeshCache, takeMeshCache } from "./docfiles/meshCache.ts";
import { assemblyFloor } from "./assembly/displayFloor.ts";
import { applyOccurrenceOpacity, occurrenceOpacity } from "./assembly/opacity.ts";
import { isLight, lightweightOpen, markLight, unmarkLight } from "./assembly/lightState.ts";
import { clearMissing, type DocReference } from "./docfiles/missing.ts";
import { boxLines, isUnloaded, isUnloadedIn, removeUnloaded, unloadedRefs } from "./docfiles/unloaded.ts";
import { ask, showDialog } from "./components/Dialog.tsx";
import { docKind, docKinds, linkRefusal } from "./host.ts";
import { packHistory, unpackHistory, whenIdle, type History } from "./history.ts";
import {
  addCheckpoint,
  checkpointsOf,
  clearCheckpointDirty,
  forgetCheckpoints,
  isCheckpointDirty,
  setHead,
  snapshotOf,
  type Checkpoint,
} from "./checkpoints.ts";
import { editBlocked } from "./edition.ts";

/**
 * Workspace: several open documents (parts, assemblies, drawings, CAM programs), only one active.
 * The active part lives in `store.ts` (state.doc); the other parts are archived here with their history.
 */

export type DocKind = "part" | "assembly" | "drawing" | "cam" | "quote";

export interface DocEntry {
  id: string;
  kind: DocKind;
  name: string;
  /** Loaded for an assembly: no tab until the user opens it, closed with the assembly. */
  background?: boolean;
}

interface WorkspaceState {
  entries: DocEntry[];
  activeId: string;
  /** Active assembly (null if a part is active). */
  asm: AssemblyDocument | null;
  /** Selected occurrences. */
  selection: string[];
  gizmo: "none" | "translate" | "rotate";
  /** Part masses (for the bill of materials and the status bar), by part identifier. */
  masses: Record<string, MassProperties | null>;
  /** Part opened from an assembly (in-context editing): assembly to return to. */
  returnTo: string | null;
  /** Part edited in place: context assembly, edited occurrence (ghosts of the other parts, external references). */
  inPlace: { asmId: string; path: string; partId: string } | null;
  /** Machine edited from a CAM program ("Machine" context): program to return to. */
  camReturn: string | null;
  canUndo: boolean;
  canRedo: boolean;
  bomOpen: boolean;
  insertOpen: boolean;
  /** Constraint being created: type, value, first selected element (and its highlight in the view). */
  mateDraft: { type: MateType; value: string; flip: boolean; lockRotation: boolean; a: MateRef | null; mark: MatePick | null; replace?: string } | null;
  /** Constraint whose edit panel is open (tree: right click › Edit, double click). */
  mateEdit: string | null;
  /** Remaining degrees of freedom after the last solve (-1: unknown). */
  dof: number;
  /** Unsatisfied constraints. */
  failing: string[];
  /** Error of each component pattern (i18n key suffix), after the last update of the copies. */
  patternErrors: Record<string, string>;
  /** Result of the last interference check (null: not yet run). */
  interferences: { a: string; b: string; volume: number }[] | null;
  /** 3D sketch being edited in the assembly (skeleton occurrence and feature). */
  sketch3d: { componentId: string; partId: string; featureId: string } | null;
  /** Welded frame being edited in the assembly (occurrence and frame part). */
  frame: { componentId: string; partId: string } | null;
  /** Motion workbench open on the assembly: displayed study. */
  motion: { studyId: string } | null;
  /** Feature errors of the assembly's parts, by part then by feature. */
  featureErrors: Record<string, Record<string, string>>;
  /** Change counter of the archived parts (refreshes the tree). */
  partRev: number;
  /** Machine: displayed axis values (demo pose, outside the document; empty = zero position). */
  axisValues: Record<string, number>;
  /** Axes panel closed by the user. */
  jogClosed: boolean;
  /** Machine definition being edited ("Définir comme machine" wizard). */
  machineDraft: MachineDefinition | null;
  /** Fixture definition being edited ("Définir comme posage" wizard). */
  fixtureDraft: FixtureDefinition | null;
  /** Element being selected in the view for the wizard: "spindle", "table", "axis:<rank>". */
  machinePick: string | null;
  /** Version preview tabs (one per versioned document), per open document: source, version and copied documents. */
  previews: Record<string, { source: string; number: number; docs: string[] }>;
}

const firstId = state.doc.id ?? newId();

export const [ws, setWs] = createStore<WorkspaceState>({
  entries: [{ id: firstId, kind: "part", name: state.doc.name }],
  activeId: firstId,
  asm: null,
  selection: [],
  gizmo: "none",
  masses: {},
  returnTo: null,
  inPlace: null,
  camReturn: null,
  canUndo: false,
  canRedo: false,
  bomOpen: false,
  insertOpen: false,
  mateDraft: null,
  mateEdit: null,
  dof: -1,
  failing: [],
  patternErrors: {},
  interferences: null,
  sketch3d: null,
  frame: null,
  motion: null,
  featureErrors: {},
  partRev: 0,
  axisValues: {},
  jogClosed: false,
  machineDraft: null,
  fixtureDraft: null,
  machinePick: null,
  previews: {},
});

const parts = new Map<string, PartSession>();
const assemblies = new Map<string, AssemblyDocument>();
/**
 * Part meshes, recomputed only when the part's document changes (and solved sketches, for skeletons). `final`: the
 * whole recompute, written into the part's file (docfiles/meshCache.ts) when it is saved.
 */
const meshes = new Map<
  string,
  {
    json: string;
    mesh: MeshPayload | null;
    sketches?: Record<string, SketchSolveInfo>;
    faceColors?: (string | null)[];
    stale?: boolean;
    final?: { result: RecomputeResult; minDeflection: number };
  }
>();

/** Bounding box of a computed part (same-part mirror of the assembly patterns, parts and sub-assemblies), per mesh. */
type V3Box = { lo: [number, number, number]; hi: [number, number, number] };
const boxes = new WeakMap<MeshPayload, V3Box>();
setPartBoxes(partBoxOf);

/** Bounds of a part in its own frame, from its last mesh. */
function partBoxOf(partId: string): V3Box | undefined {
  const m = meshes.get(partId)?.mesh;
  if (!m || m.positions.length < 3) return undefined;
  let b = boxes.get(m);
  if (!b) {
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const v = m.positions[i + k]!;
        if (v < lo[k]!) lo[k] = v;
        if (v > hi[k]!) hi[k] = v;
      }
    b = { lo, hi };
    boxes.set(m, b);
  }
  return b;
}

/**
 * Bounds of a part or an assembly in its own frame (saved in references.json, drawn while it is unloaded), undefined
 * while unknown (part not computed).
 */
export function referenceBox(id: string): DocReference["box"] {
  if (partDoc(id)) return partBoxOf(id);
  const a = assemblyDoc(id);
  if (!a) return undefined;
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const grow = (m: readonly number[], b: V3Box) => {
    for (let i = 0; i < 8; i++) {
      const p = [i & 1 ? b.hi[0] : b.lo[0], i & 2 ? b.hi[1] : b.lo[1], i & 4 ? b.hi[2] : b.lo[2]];
      for (let k = 0; k < 3; k++) {
        const v = m[k]! * p[0]! + m[4 + k]! * p[1]! + m[8 + k]! * p[2]! + m[12 + k]!;
        if (v < lo[k]!) lo[k] = v;
        if (v > hi[k]!) hi[k] = v;
      }
    }
  };
  for (const l of asmLeaves(a)) {
    const b = l.skeleton ? undefined : partBoxOf(l.partId);
    if (b) grow(l.matrix, b);
  }
  for (const it of unloadedItems(a, id)) {
    const u = unloadedRefs(it.owner).find((r) => r.id === it.ref)?.box;
    if (u) grow(it.matrix, u);
  }
  return lo[0]! <= hi[0]! ? { lo, hi } : undefined;
}

/**
 * Occurrences of assembly `a` (id `owner`) whose document is not loaded (partial loading, unloaded.ts), sub-assemblies
 * expanded: key, matrix in the frame of `a`, owner of the reference.
 */
function unloadedItems(a: AssemblyDocument, owner: string, parent: AssemblyComponent | null = null, world: number[] = [], prefix = "", depth = 0): { key: string; matrix: number[]; owner: string; ref: string; hidden: boolean }[] {
  const out: { key: string; matrix: number[]; owner: string; ref: string; hidden: boolean }[] = [];
  if (depth > 16) return out;
  for (const c of a.components) {
    if (c.suppressed) continue;
    const matrix = parent ? mul4(world, [...localOf(parent, c)]) : [...c.matrix];
    const key = prefix ? `${prefix}/${c.id}` : c.id;
    const ref = c.assemblyId ?? c.partId;
    if (ref && isUnloadedIn(owner, ref)) out.push({ key, matrix, owner, ref, hidden: !!c.hidden });
    else if (c.assemblyId) {
      const sub = assemblyDoc(c.assemblyId);
      if (sub) out.push(...unloadedItems(sub, c.assemblyId, c, matrix, key, depth + 1));
    }
  }
  return out;
}

/** Edges of the box of each unloaded reference (the same array while the box does not change: no rebuild). */
const boxEdges = new Map<string, { box: string; lines: Float32Array }>();
function unloadedBoxLines(owner: string, ref: string): Float32Array | undefined {
  const box = unloadedRefs(owner).find((r) => r.id === ref)?.box;
  if (!box) return undefined;
  const k = `${owner}:${ref}`;
  const sig = JSON.stringify(box);
  let e = boxEdges.get(k);
  if (!e || e.box !== sig) {
    e = { box: sig, lines: boxLines(box) };
    boxEdges.set(k, e);
  }
  return e.lines;
}

/** Color of the box drawn in place of an unloaded occurrence. */
const UNLOADED_COLOR = "#8a94a3";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(unwrap(v))) as T;

// The active part's name follows the document.
createRoot(() =>
  createEffect(() => {
    const name = state.doc.name;
    const id = state.doc.id;
    if (activeKind() === "part" && id) setWs("entries", (e) => e.id === ws.activeId, { id, name });
  }),
);

export function activeKind(): DocKind {
  return ws.entries.find((e) => e.id === ws.activeId)?.kind ?? "part";
}

/** Part document by identifier (active or archived). */
export function partDoc(id: string): PartDocument | undefined {
  if (activeKind() === "part" && state.doc.id === id) return state.doc;
  return parts.get(id)?.doc;
}

export function openParts(): DocEntry[] {
  return ws.entries.filter((e) => e.kind === "part");
}

// --- Switching between documents ----------------------------------------------------------

export function activate(id: string): void {
  if (id === ws.activeId) return;
  const target = ws.entries.find((e) => e.id === id);
  if (!target) return;
  if (target.background) setWs("entries", (e) => e.id === id, "background", false);
  // Split view: chooses the cell of the target and keeps the camera of the document being left.
  const after = activateHook?.(ws.activeId, id);
  // Edited in place: the context only applies to the edited part.
  if (ws.inPlace && id !== ws.inPlace.partId) setWs("inPlace", null);
  // 3D sketch, frame or motion study in progress: finished before leaving the assembly.
  if (ws.sketch3d || ws.frame || ws.motion) leaveHook?.();
  // Archive of the document being left.
  if (activeKind() === "part") parts.set(ws.activeId, takePartSession());
  else if (activeKind() === "assembly" && ws.asm) {
    assemblies.set(ws.activeId, clone(ws.asm));
    // The history stays in asmHistory (compressed later): no longer an active reference.
    asmPast = [];
    asmFuture = [];
  }
  else docKind(activeKind())?.leave(ws.activeId);
  getViewer()?.attachGizmo(null);
  // The machine pose, the wizard and the "Machine" context do not survive a document change.
  setWs({ axisValues: {}, machineDraft: null, fixtureDraft: null, machinePick: null, camReturn: null });
  // The document and the active identifier change together: the interface never sees an intermediate state.
  if (target.kind === "part") {
    const s = parts.get(id);
    batch(() => {
      if (s) {
        parts.delete(id);
        restorePartSession(s);
      }
      setWs({ activeId: id, selection: [], asm: null });
    });
    getViewer()?.setAssembly(null);
    setPartMeshVisible(true);
    // Sketches linked to other parts: re-aligned to the current state of the context assembly.
    syncExternalRefs(id);
  } else if (docKind(target.kind)) {
    // Document type of a module (drawing, CAM program...): the view is built by the module as soon as the document is active.
    batch(() => {
      docKind(target.kind)!.enter(id);
      setWs({ activeId: id, selection: [], asm: null });
    });
    setPartMeshVisible(false);
  } else {
    shownCount = 0;
    setWs({ asm: clone(assemblies.get(id)!), activeId: id, selection: [] });
    setPartMeshVisible(false);
    const h = asmHistory.get(id);
    if (h) unpackHistory(h);
    asmPast = h?.past ?? [];
    asmFuture = h?.future ?? [];
    syncAsmFlags();
    refreshAssembly();
  }
  recent = [id, ...recent.filter((x) => x !== id)];
  releaseInactive();
  after?.();
}

/** Called at each document change (split view), before the switch; the returned function runs after it. */
let activateHook: ((from: string, to: string) => (() => void) | void) | null = null;
export function onActivate(fn: typeof activateHook): void {
  activateHook = fn;
}

/** Documents from most to least recently activated. */
let recent: string[] = [firstId];

/** The most recently activated of these documents (otherwise: the last opened). */
export function mostRecent(ids: string[]): string | undefined {
  const rank = (id: string) => {
    const i = recent.indexOf(id);
    return i >= 0 ? i : recent.length + ws.entries.length - ws.entries.findIndex((e) => e.id === id);
  };
  return [...ids].sort((a, b) => rank(a) - rank(b))[0];
}

/** Part of the occurrence selected in the active assembly. */
export function selectedPartId(): string | undefined {
  const key = ws.selection[0];
  const c = key ? componentAt(key) : undefined;
  return c && !c.assemblyId ? c.partId : undefined;
}

/** Open assemblies that contain this part (at all levels). */
export function assembliesUsing(partId: string): string[] {
  return ws.entries.filter((e) => e.kind === "assembly" && asmLeaves(assemblyDoc(e.id) ?? null).some((l) => l.partId === partId)).map((e) => e.id);
}

// --- Memory of inactive documents ------------------------------------------------------------
// Each open tab keeps its document, but not everything that depends on it: the histories of inactive documents
// are compressed, the meshes of parts outside the active assembly are bounded, and the kernel keeps
// only the shapes of the most recently recomputed documents (see Engine::trim, core/document/engine.cpp).

/** Maximum size of the meshes kept for parts that are not in the active assembly (bytes). */
const MESH_BUDGET = 256 * 1024 * 1024;

const meshBytes = (m: MeshPayload | null) =>
  m ? [m.positions, m.normals, m.indices, m.faceGroups, m.edges, m.edgeGroups].reduce((n, a) => n + a.byteLength, 0) : 0;

let releaseScheduled = false;

/** After a switch, when the browser is idle: compresses the inactive histories and bounds the meshes. */
function releaseInactive(): void {
  if (releaseScheduled) return;
  releaseScheduled = true;
  whenIdle(() => {
    releaseScheduled = false;
    // `parts` only contains archived parts (the active part lives in store.ts).
    for (const s of parts.values()) packHistory(s);
    for (const [id, h] of asmHistory) if (id !== ws.activeId) packHistory(h);
    for (const k of docKinds()) k.pack(ws.activeId);
    trimMeshes();
  });
}

/** Frees the least recently displayed meshes, except those of the active assembly, beyond the budget. */
function trimMeshes(): void {
  const ctx = ws.inPlace ? (assemblyDoc(ws.inPlace.asmId) ?? null) : null;
  const needed = new Set([...asmLeaves().map((l) => l.partId), ...asmLeaves(ctx).map((l) => l.partId), ...camMeshKeys, ...previewMeshKeys()]);
  let total = 0;
  for (const e of meshes.values()) total += meshBytes(e.mesh);
  // The insertion order of the Map is the usage order (see refreshAssembly).
  for (const [id, e] of meshes) {
    if (total <= MESH_BUDGET) break;
    if (needed.has(id)) continue;
    total -= meshBytes(e.mesh);
    meshes.delete(id);
  }
}

let leaveHook: (() => void) | null = null;
/** Action run before leaving the active assembly (end of a 3D sketch edit). */
export function onLeaveAssembly(fn: (() => void) | null): void {
  leaveHook = fn;
}

export function addEntry(e: DocEntry): void {
  setWs("entries", (list) => [...list, e]);
  // New or opened from a file: nothing to save until it is modified.
  markSaved([e.id]);
}

/** Removes the tab of a document loaded for an assembly. */
export function hideTab(id: string): void {
  setWs("entries", (e) => e.id === id, "background", true);
}

// --- Unsaved changes ---------------------------------------------------------

/** Content of each document at its last save (or at its opening, at its creation). */
const savedJson = new Map<string, string>();
/**
 * Revision of the saved content, per document: a save (or an opening) re-checks that document only. A global
 * revision made every tab compare all its document at each of the N openings of a large assembly (N² JSON writes).
 */
const savedRevs = new Map<string, ReturnType<typeof createSignal<number>>>();
function savedRevOf(id: string) {
  let s = savedRevs.get(id);
  if (!s) savedRevs.set(id, (s = createSignal(0)));
  return s;
}
const bumpSaved = (ids: string[]) => batch(() => ids.forEach((id) => savedRevOf(id)[1]((n) => n + 1)));

/** JSON with sorted keys: the order of properties (variable after `reconcile`) is not a change. */
export const canonical = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x) && !ArrayBuffer.isView(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]]))
      : x,
  );

function docOf(id: string): object | undefined {
  const kind = ws.entries.find((e) => e.id === id)?.kind;
  return kind ? docOfKind(id, kind) : undefined;
}

function docOfKind(id: string, kind: string): object | undefined {
  return kind === "part" ? partDoc(id) : kind === "assembly" ? assemblyDoc(id) : docKind(kind)?.doc(id);
}

/** Records the current content of the documents as saved. */
export function markSaved(ids: string[]): void {
  for (const id of ids) {
    const d = docOf(id);
    if (d) savedJson.set(id, canonical(unwrap(d)));
  }
  clearCheckpointDirty(ids);
  bumpSaved(ids);
}

/** Records documents as differing from their file (unsaved work brought back by the crash recovery). */
export function markUnsaved(ids: string[]): void {
  for (const id of ids) savedJson.delete(id);
  bumpSaved(ids);
}

/** Current content of a document (part, assembly or module document), as compared by isDirty. */
export const docContent = (id: string): object | undefined => docOf(id);

/**
 * Content of a document differs from its last save: one memo per document, shared by every reader (tab, menu, close
 * guard), so that the comparison runs once per change of that document, not once per reader. The active document is
 * read through its store (tracked); the archived ones are plain objects, re-checked when `partRev` moves.
 */
const contentDirty = new Map<string, { memo: () => boolean; dispose: () => void }>();
function contentDirtyOf(id: string, kind: string): () => boolean {
  const known = contentDirty.get(id);
  if (known) return known.memo;
  const entry = createRoot((dispose) => {
    const memo = createMemo(() => {
      void savedRevOf(id)[0]();
      // Read without activeKind() nor the list of tabs: an opening (new tab) must not re-check every document.
      const active = ws.activeId === id;
      let d: object | undefined;
      if (kind === "part") d = active && state.doc.id === id ? state.doc : (void ws.partRev, parts.get(id)?.doc);
      else if (kind === "assembly") d = active && ws.asm ? ws.asm : (void ws.partRev, assemblies.get(id));
      else d = docKind(kind)?.doc(id);
      if (!d) return false;
      return savedJson.get(id) !== canonical(d);
    });
    return { memo, dispose };
  });
  contentDirty.set(id, entry);
  return entry.memo;
}

/** Kind of the open documents, read again when the list of tabs changes (not tracked: see isDirty). */
let openRef: unknown = null;
let openKinds = new Map<string, string>();
function openKindOf(id: string): string | undefined {
  const list = untrack(() => ws.entries);
  if (list !== openRef) {
    openRef = list;
    openKinds = new Map(unwrap(list).map((e) => [e.id, e.kind]));
  }
  return openKinds.get(id);
}

/** Forgets the dirty state of closed documents. */
function dropDirtyState(id: string): void {
  contentDirty.get(id)?.dispose();
  contentDirty.delete(id);
  savedRevs.delete(id);
}

/**
 * Does the document differ from its last saved version? Reactive (the active document is read via the store), but not
 * on the list of tabs: with a thousand documents, every tab re-checked at each opening made the loading quadratic.
 */
export function isDirty(id: string): boolean {
  const kind = openKindOf(id);
  if (!kind) {
    if (contentDirty.has(id)) dropDirtyState(id);
    return false;
  }
  return contentDirtyOf(id, kind)() || isCheckpointDirty(id);
}

/** Parts and subassemblies saved with an assembly (.vasm file). */
export function assemblyContents(id: string): string[] {
  const a = assemblyDoc(id);
  return a ? [id, ...new Set(asmLeaves(a).map((l) => l.partId)), ...subAssemblies(a)] : [];
}

// Starting document: already "saved", unless it comes from the autosave.
if (!startedFromAutosave) markSaved([firstId]);

export function newPart(): void {
  let n = 1;
  while (ws.entries.some((e) => e.name === `${t("ws.part")}${n}`)) n++;
  const doc = createPartDocument(`${t("ws.part")}${n}`);
  parts.set(doc.id!, { doc, past: [], future: [] });
  addEntry({ id: doc.id!, kind: "part", name: doc.name });
  activate(doc.id!);
}

export function newAssembly(): void {
  let n = 1;
  while (ws.entries.some((e) => e.name === `${t("ws.assembly")}${n}`)) n++;
  const a = createAssemblyDocument(`${t("ws.assembly")}${n}`);
  assemblies.set(a.id, a);
  addEntry({ id: a.id, kind: "assembly", name: a.name });
  activate(a.id);
}

/** Opens the most recent assembly, or creates one. */
const kindOf = (id: string | undefined) => ws.entries.find((e) => e.id === id)?.kind;

/** Document represented by the active document: the source of a drawing, the part of a CAM program. */
const sourceOf = (id: string) => docKind(kindOf(id) ?? "")?.source(id) ?? id;

/**
 * Assembly of the active document: the one of the drawing, otherwise the most recent that contains the part,
 * otherwise the most recent open one; failing that, a new assembly.
 */
export function openOrCreateAssembly(): void {
  if (activeKind() === "assembly") return;
  const src = sourceOf(ws.activeId);
  if (src && kindOf(src) === "assembly") return activate(src);
  const target = mostRecent(src ? assembliesUsing(src) : []) ?? mostRecent(ws.entries.filter((e) => e.kind === "assembly").map((e) => e.id));
  if (target) activate(target);
  else newAssembly();
}

/**
 * Part of the active document: the one of the drawing; in an assembly, the selected occurrence
 * or the part of the most recently opened assembly.
 */
export function openLinkedPart(): void {
  const kind = activeKind();
  if (kind === "part") return;
  const src = sourceOf(ws.activeId);
  if (src && kindOf(src) === "part") return activate(src);
  const asm = src && kindOf(src) === "assembly" ? (assemblyDoc(src) ?? null) : null;
  const leaves = asmLeaves(asm);
  const solid = leaves.filter((l) => !l.skeleton).map((l) => l.partId);
  const target =
    (kind === "assembly" ? selectedPartId() : undefined) ??
    mostRecent([...new Set(solid.length ? solid : leaves.map((l) => l.partId))]) ??
    mostRecent(openParts().map((e) => e.id));
  if (target) activate(target);
}

// --- Assembly history ------------------------------------------------------------

let asmPast: AssemblyDocument[] = [];
let asmFuture: AssemblyDocument[] = [];
const asmHistory = new Map<string, History<AssemblyDocument>>();

function syncAsmFlags(): void {
  setWs({ canUndo: asmPast.length > 0, canRedo: asmFuture.length > 0 });
  asmHistory.set(ws.activeId, { past: asmPast, future: asmFuture });
}

export function commitAsm(mutate: (a: AssemblyDocument) => void, before?: AssemblyDocument): void {
  if (!ws.asm || editBlocked()) return;
  asmPast.push(before ?? clone(ws.asm));
  asmFuture = [];
  let errors: Record<string, string> | null = null;
  setWs("asm", produce((a) => {
    mutate(a!);
    errors = updatePatterns(a!);
    // Active configuration: it records the state of the document after each change.
    if (a!.activeConfiguration) {
      copiesFollowSeeds(a!);
      pruneConfigurations(a!);
      syncActiveConfiguration(a!);
    }
  }));
  setPatternErrors(errors);
  syncAsmFlags();
  refreshAssembly();
}

/**
 * Component patterns: sketch geometry refreshed, copies created / placed / removed (within an assembly edit).
 * The errors are shown in the tree.
 */
export function updatePatterns(a: AssemblyDocument): Record<string, string> | null {
  if (!a.patterns?.length && !a.components.some((c) => c.pattern)) return null;
  refreshPatternRefs(a);
  return syncPatterns(a, assemblyDoc);
}

/** Errors of the patterns (outside of an assembly edit). */
export function setPatternErrors(errors: Record<string, string> | null): void {
  if (!errors && !Object.keys(ws.patternErrors).length) return;
  setWs("patternErrors", reconcile(errors ?? {}));
}

/** Copies of the active assembly brought in line with its patterns, without a history entry (pattern being edited). */
export function previewPatterns(mutate?: (a: AssemblyDocument) => void): void {
  if (!ws.asm) return;
  let errors: Record<string, string> | null = null;
  setWs("asm", produce((a) => {
    mutate?.(a!);
    errors = updatePatterns(a!);
  }));
  setPatternErrors(errors);
  // The copies follow the edited values: the view is not reframed at each change of the count.
  keepFraming = true;
  try {
    pushItems();
  } finally {
    keepFraming = false;
  }
}

/** Points and paths of the skeleton sketches used by the patterns, in the skeleton part frame. */
function refreshPatternRefs(a: AssemblyDocument): void {
  for (const p of a.patterns ?? []) {
    if (p.kind === "curve" && p.path === "edges") {
      refreshEdgePath(p, (key) => asmLeaves(a).find((l) => l.key === key)?.partId, partMesh);
      continue;
    }
    if ((p.kind !== "points" && p.kind !== "curve") || !p.sketch) continue;
    const partId = asmLeaves(a).find((l) => l.key === p.sketch!.component)?.partId;
    const doc = partId ? partDoc(partId) : undefined;
    const solved = partId ? meshes.get(partId)?.sketches : undefined;
    if (!doc || !solved) continue; // not computed yet: the last geometry is kept
    const raw = unwrap(doc);
    if (p.kind === "points") {
      const r = skeletonPoints(raw, solved, p.sketch.sketch);
      const next = r ? { points: r.points, origin: r.origin } : {};
      if (JSON.stringify(next) !== JSON.stringify(p.resolved ?? {})) p.resolved = next;
    } else {
      const r = skeletonPolyline(raw, solved, p.sketch.sketch);
      const next = r ? { polyline: r.polyline, closed: r.closed, ...(r.planeNormal ? { planeNormal: r.planeNormal } : {}) } : {};
      if (JSON.stringify(next) !== JSON.stringify(p.resolved ?? {})) p.resolved = next;
    }
  }
}

/** Sketches of the skeleton occurrences of the active assembly, for the points / curve patterns. */
export function patternSketchChoices(): { component: string; componentName: string; sketch: SkeletonSketch }[] {
  const a = ws.asm;
  if (!a) return [];
  meshTick(); // dependency: refreshed when a part is recomputed
  void ws.partRev;
  return asmLeaves(a)
    .filter((l) => l.skeleton)
    .flatMap((l) => {
      const doc = partDoc(l.partId);
      const solved = meshes.get(l.partId)?.sketches;
      if (!doc || !solved) return [];
      // Skeleton restricted to its interfaces: only its published sketches.
      const only = componentAt(l.key)?.ifacesOnly;
      return skeletonSketches(unwrap(doc), solved)
        .filter((sk) => !only || publishedSketch(sk.sketch, doc.interfaces))
        .map((sketch) => ({ component: l.key, componentName: l.name, sketch }));
    });
}

/** Discussion / to-do list of the active assembly: without solve or history. */
export function setAsmComments(mutate: (list: DocComment[]) => void): void {
  if (!ws.asm) return;
  setWs(
    "asm",
    produce((a) => {
      a!.comments ??= [];
      mutate(a!.comments);
      if (!a!.comments.length) delete a!.comments;
    }),
  );
}

/** History snapshot with the current comments of the assembly (undo does not erase the discussion). */
function keepAsmComments(a: AssemblyDocument): AssemblyDocument {
  const c = ws.asm?.comments;
  const out = { ...a };
  if (c?.length) out.comments = clone(c);
  else delete out.comments;
  return out;
}

export function undoAsm(): void {
  const prev = asmPast.pop();
  if (!prev || !ws.asm) return;
  asmFuture.push(clone(ws.asm));
  setWs("asm", reconcile(keepAsmComments(prev)));
  syncAsmFlags();
  refreshAssembly();
}

export function redoAsm(): void {
  const next = asmFuture.pop();
  if (!next || !ws.asm) return;
  asmPast.push(clone(ws.asm));
  setWs("asm", reconcile(keepAsmComments(next)));
  syncAsmFlags();
  refreshAssembly();
}

// --- Assembly display ---------------------------------------------------------------

/** Parts of all occurrences of the active assembly (subassemblies expanded). */
export function asmLeaves(a: AssemblyDocument | null = ws.asm): Leaf[] {
  if (!a) return [];
  // Partial loading: unloaded sub-assemblies and parts have no leaves (their box is drawn instead, pushItems).
  const getAsm = (id: string) => (isUnloaded(id) ? undefined : assemblyDoc(id));
  const leaves = a.components.flatMap((c) => leavesOf(c, getAsm));
  return leaves.some((l) => isUnloaded(l.partId)) ? leaves.filter((l) => !isUnloaded(l.partId)) : leaves;
}

/**
 * Selectable element designated by the path of a part: the top-level occurrence,
 * or the direct part of a flexible subassembly.
 */
export function selectableOf(path: string): string {
  const [head, child] = path.split("/");
  const c = ws.asm?.components.find((x) => x.id === head);
  return c?.assemblyId && c.flexible && child ? `${head}/${child}` : head!;
}

/** Display name of an occurrence path. */
export function occurrenceLabel(path: string): string {
  const names: string[] = [];
  let doc: AssemblyDocument | undefined = ws.asm ?? undefined;
  for (const id of path.split("/")) {
    const c = doc?.components.find((x) => x.id === id);
    if (!c) return names.length ? names.join(" / ") : "?";
    names.push(c.name);
    doc = c.assemblyId ? assemblyDoc(c.assemblyId) : undefined;
  }
  return names.join(" / ");
}

/** Component targeted by a path (top-level occurrence or part of a subassembly). */
export function componentAt(path: string): AssemblyComponent | undefined {
  let doc: AssemblyDocument | undefined = ws.asm ?? undefined;
  let c: AssemblyComponent | undefined;
  for (const id of path.split("/")) {
    c = doc?.components.find((x) => x.id === id);
    if (!c) return undefined;
    doc = c.assemblyId ? assemblyDoc(c.assemblyId) : undefined;
  }
  return c;
}

/** Recomputes the modified parts, then updates the view. */
export function refreshAssembly(): void {
  const a = ws.asm;
  if (!a) return;
  syncFrames(a);
  syncMirroredParts(a);
  const leaves = asmLeaves(a);
  displayFloor = assemblyFloor(leaves);
  const ids = [...new Set(leaves.map((l) => l.partId))];
  // Visible parts first, the heaviest (most features) first among them: the assembly takes shape sooner.
  const visible = new Set(leaves.filter((l) => !l.hidden).map((l) => l.partId));
  const priority = (id: string, doc: PartDocument) => (visible.has(id) ? 0 : 1_000_000) - doc.features.length;
  for (const id of ids) {
    const doc = partDoc(id);
    if (!doc) continue;
    ensurePartMesh(id, doc, (r) => {
      setWs("masses", id, r.mass);
      setMeshTick((n) => n + 1);
      // Replace (not merge): an error that has disappeared must not stay displayed.
      const errs = Object.fromEntries(r.statuses.flatMap((st) => (st.ok ? [] : [[st.id, st.error]])));
      setWs("featureErrors", (all) => ({ ...all, [id]: errs }));
      // Skeleton recomputed: the frames it drives take over its lines.
      if (ws.asm && [...parts.values()].some((p) => p.doc.frameSource?.partId === id)) refreshAssembly();
      // Occurrence replaced: its constraints are re-attached to the new mesh.
      if (pendingRemaps.length) applyRemaps();
      // Part recomputed: the constraints on its named elements follow (dimensions changed, active configuration...).
      if (r.mesh) followNamedMates(id, r.mesh);
      // Parts edited in place: their linked sketches follow the recomputed part.
      if (ws.asm) syncLinkedParts(ws.activeId);
      // Skeleton or part recomputed: the constraints that rely on their planes and lines are solved again (without a history entry).
      const keys = new Set(asmLeaves().filter((l) => l.partId === id).map((l) => l.key));
      if (ws.asm?.mates.some((m) => [m.a, m.b].some((r) => (r.sketchRef || r.iface) && keys.has(r.component)))) {
        setWs("asm", produce((a) => solveInto(a!)));
      }
      // Patterns on the points or curves of this skeleton: the copies follow its sketches (without a history entry).
      // Mirror of this part: same hand, the copy follows its new center; opposite hand, its mirrored version is regenerated.
      if (ws.asm?.patterns?.some((p) => (p.sketch && keys.has(p.sketch.component)) || p.kind === "mirror")) previewPatterns();
      if (ws.asm && syncMirroredParts(ws.asm)) refreshAssembly();
      pushItems();
    }, priority(id, doc));
  }
  // Every mesh read from the files: nothing to compute, the loading is over at once.
  if (loading.pending === 0 && loading.done === 0 && loading.cached > 0) {
    const ms = performance.now() - loading.start;
    if (loading.cached >= LOADING_SHOWN) {
      console.info(`Maillages d'assemblage : 0 pièces calculées, ${loading.cached} lues dans les fichiers, ${Math.round(ms)} ms`);
      setMessage(t("asm.partsLoaded").replace("{n}", String(loading.cached)).replace("{s}", (ms / 1000).toFixed(1)).replace("{c}", String(loading.cached)));
    }
    loading.cached = 0;
  }
  // Parts edited in place: their linked sketches follow the moved occurrences.
  syncLinkedParts(ws.activeId);
  pushItems();
}

/**
 * Mesh of a part, recomputed only when its document changes. `onReady` is called when
 * a new mesh arrives (not if it comes from the cache). `key`: cache key (part identifier, or stock shape).
 * A mesh kept in the part's file (docfiles/meshCache.ts) for its current content is taken as is, without recomputing.
 * `priority`: order among the parts waiting for a mesh kernel (lowest first).
 */
export function ensurePartMesh(key: string, doc: PartDocument, onReady?: (r: RecomputeResult) => void, priority = 0): void {
  // Analysis studies do not change the geometry: no recomputation when they change.
  const json = meshJson(doc);
  const cached = meshes.get(key);
  if (cached?.json === json) {
    // Most recently used: moved to the end of the Map (freed last by trimMeshes).
    meshes.delete(key);
    meshes.set(key, cached);
    return;
  }
  meshes.delete(key);
  const floor = displayFloor;
  // Lightweight opening: a file mesh of the same content is shown as is (engine, plugins or bound aside).
  const light = lightweightOpen() ? takeMeshCache(key, doc, floor, true) : undefined;
  const kept = lightweightOpen() ? light?.result : takeMeshCache(key, doc, floor);
  if (kept) {
    // Not exact (other engine...): not written back into the file before the part is recomputed.
    const final = !light || light.exact ? { result: kept, minDeflection: floor } : undefined;
    meshes.set(key, { json, ...meshEntry(kept, doc), final });
    if (light) markLight(key);
    if (loadingIdle()) loading.start = performance.now();
    loading.cached++;
    // Asynchronous, as after a recompute: the callers do not expect onReady during their loop.
    queueMicrotask(() => {
      if (meshes.get(key)?.json === json) onReady?.(kept);
    });
    return;
  }
  meshes.set(key, { json, mesh: cached?.mesh ?? null, sketches: cached?.sketches, faceColors: cached?.faceColors, stale: true });
  partLoadStarted();
  void recomputeDoc(doc, { priority, minDeflection: floor })
    .then((r) => {
      if (meshes.get(key)?.json !== json) return; // a newer version is on its way
      meshes.set(key, { json, ...meshEntry(r, doc), final: { result: r, minDeflection: floor } });
      unmarkLight(key);
      onReady?.(r);
    })
    .finally(partLoadDone);
}

function meshEntry(r: RecomputeResult, doc: PartDocument) {
  return { mesh: r.mesh, sketches: r.sketches, faceColors: r.mesh ? faceColorsOf(r.mesh, doc.appearance, r.faceFeatures) : undefined };
}

/**
 * Last complete recompute of part `id` for its current content, and the deflection bound it was computed with:
 * written into its file (mesh.bin). The active part: its last recompute, if nothing is being edited or recomputed.
 */
export function finalPartResult(id: string): { result: RecomputeResult; minDeflection: number } | undefined {
  const doc = partDoc(id);
  if (!doc) return undefined;
  if (activeKind() === "part" && state.doc.id === id) {
    const r = lastPartResult();
    if (r && !r.bodiesBefore && !state.editing && state.kernel === "ready") return { result: r, minDeflection: 0 };
  }
  const e = meshes.get(id);
  return e?.final && !e.stale && e.json === meshJson(doc) ? e.final : undefined;
}

// --- Loading the meshes of an assembly --------------------------------------------------------
// Lower bound of the deflection for a large assembly, and progress of the meshes being computed (status bar).

/** Lower bound of the display mesh deflection of the active assembly (mm), 0: full resolution. */
let displayFloor = 0;

/** Meshes being computed since the last idle moment: progress in the status bar, total time at the end. */
const loading = { pending: 0, done: 0, cached: 0, start: 0 };
const loadingIdle = () => loading.pending === 0 && loading.done === 0 && loading.cached === 0;

function partLoadStarted(): void {
  if (loadingIdle()) loading.start = performance.now();
  loading.pending++;
  showLoading();
}

function partLoadDone(): void {
  loading.pending--;
  loading.done++;
  showLoading();
  if (loading.pending > 0) return;
  const total = loading.done + loading.cached;
  const ms = performance.now() - loading.start;
  if (total >= LOADING_SHOWN) {
    console.info(`Maillages d'assemblage : ${loading.done} pièces calculées, ${loading.cached} lues dans les fichiers, ${Math.round(ms)} ms`);
    setMessage(t("asm.partsLoaded").replace("{n}", String(total)).replace("{s}", (ms / 1000).toFixed(1)).replace("{c}", String(loading.cached)));
  }
  loading.done = 0;
  loading.cached = 0;
}

/** Progress shown from this many parts (a single edited part recomputes without a message). */
const LOADING_SHOWN = 3;

function showLoading(): void {
  const all = loading.pending + loading.done;
  if (all < LOADING_SHOWN || loading.pending === 0) return;
  setMessage(t("asm.loadingParts").replace("{done}", String(loading.done)).replace("{n}", String(all)));
}

/** Has the part's mesh been computed (successfully or not) for its current version? (STEP import progress.) */
export function partMeshReady(id: string): boolean {
  const m = meshes.get(id);
  return !!m && !m.stale;
}

/** Face colors of the last mesh of a part. */
export function partFaceColors(key: string): (string | null)[] | undefined {
  return meshes.get(key)?.faceColors;
}

// --- Split view: documents shown in the other cells -------------------------------------------

/** Documents displayed by the cells of the split view (other than the active one): their meshes are kept by trimMeshes. */
let previewDocs: () => readonly (string | null)[] = () => [];
export function setPreviewDocs(fn: typeof previewDocs): void {
  previewDocs = fn;
}

function previewMeshKeys(): string[] {
  return previewDocs().flatMap((id) => {
    if (!id) return [];
    const a = assemblies.get(id);
    return a ? asmLeaves(a).map((l) => l.partId) : [id];
  });
}

/** Cache key of a part document (analysis studies and PMI annotations do not change the geometry). */
function meshJson(doc: PartDocument): string {
  return JSON.stringify(unwrap(doc), (k, v: unknown) => (k === "analysis" || k === "pmi" || k === "interfaces" ? undefined : v));
}

/** Mesh just computed for the active part: written into the cache, so the cells showing it (assemblies) follow without recomputing. */
export function notePartMesh(id: string, doc: PartDocument, r: RecomputeResult): void {
  if (!r.mesh) return;
  meshes.delete(id);
  // While a feature is edited, the mesh may show the part before it: not written into the file.
  const final = r.bodiesBefore ? undefined : { result: r, minDeflection: 0 };
  meshes.set(id, { json: meshJson(doc), ...meshEntry(r, doc), final });
  unmarkLight(id);
}

/**
 * Resolves lightweight parts (assembly/lightState.ts): their mesh read from the file is replaced by a recompute of
 * the kernel (shown in the meantime). All the lightweight parts of the active assembly without `ids`.
 */
export function resolveParts(ids?: readonly string[]): number {
  const todo = (ids ?? asmLeaves().map((l) => l.partId)).filter((id, i, all) => all.indexOf(id) === i && isLight(id));
  for (const id of todo) {
    const e = meshes.get(id);
    // Another content than the current one: ensurePartMesh recomputes it, the file mesh being already taken.
    if (e) e.json = "";
  }
  if (todo.length) refreshAssembly();
  return todo.length;
}

/**
 * Items of an assembly drawn by a cell of the split view (no selection or pose): meshes computed when needed,
 * `onReady` when a missing one arrives.
 */
/** Reserved envelopes of a top-level skeleton leaf drawn apart from the skeleton (body → display). */
function leafEnvelopes(a: AssemblyDocument, key: string, doc: PartDocument | undefined): Map<string, SkeletonDisplay> | undefined {
  if (key.includes("/") || !doc?.interfaces?.length) return undefined;
  const c = a.components.find((x) => x.id === key);
  return c?.skeleton ? envelopeBodies(a, c, doc) : undefined;
}

export function previewAssemblyItems(id: string, onReady: () => void): AsmItem[] {
  const a = assemblyDoc(id);
  if (!a) return [];
  const items: AsmItem[] = [];
  for (const l of asmLeaves(a)) {
    const doc = partDoc(l.partId);
    const body = skeletonBody(l, l.skeletonDisplay === "hidden" ? null : meshOf(l.partId, onReady), leafEnvelopes(a, l.key, doc));
    const mesh = body.mesh;
    const cached = meshes.get(l.partId);
    const lines = l.skeleton && doc && cached?.sketches ? skeletonSegments(unwrap(doc), cached.sketches) : undefined;
    if (!mesh && !lines?.length && !body.wire) continue;
    items.push({
      key: l.key,
      mesh,
      lines,
      matrix: [...l.matrix],
      color: l.skeleton ? SKELETON_COLOR : (l.color ?? doc?.appearance.color ?? "#8fa8c8"),
      // Occurrence color: the whole part, faces included.
      faceColors: mesh && !l.color && !l.skeleton ? cached?.faceColors : undefined,
      ...(mesh && !l.skeleton && doc?.appearance.finish ? { finish: doc.appearance.finish } : {}),
      ...(body.reference ? { reference: body.reference } : {}),
      ...(body.wire ? { wire: body.wire } : {}),
      ...occurrenceOpacity(l, doc),
      selected: false,
      hidden: l.hidden,
    });
  }
  return items;
}

/** Meshes of the CAM view (part, stock, machine): kept by trimMeshes while the program is displayed. */
let camMeshKeys: string[] = [];
export function keepCamMeshes(keys: string[]): void {
  camMeshKeys = keys;
}

let shownCount = 0;
/** Pattern preview: no reframing when copies appear. */
let keepFraming = false;
/** Keys of the occurrences displayed (leaves), and tree paths hovered: highlighted in the view. */
let shownKeys: string[] = [];
let hoveredPaths: string[] = [];

/** Pointer over a node of the assembly tree (occurrence, group, constraint): its parts glow in the view; [] when left. */
export function hoverOccurrences(paths: readonly string[]): void {
  hoveredPaths = [...paths];
  refreshOccurrenceHover();
}

/**
 * Pointer over a constraint of the tree: its designated elements (face, edge, vertex) glow in the view; the
 * occurrence as a whole when the element has no mesh counterpart (skeleton line, part plane). null when left.
 */
export function hoverMate(m: Mate | null): void {
  const v = getViewer();
  if (!m) {
    // Pointer leaving: back to the constraint whose panel is open, if any.
    const open = ws.mateEdit ? ws.asm?.mates.find((x) => x.id === ws.mateEdit) : undefined;
    if (open) return hoverMate(open);
    v?.highlightMateRefs([]);
    hoverOccurrences([]);
    return;
  }
  const refs = [m.a, m.b].filter((r) => r.component && !r.datum);
  const located = refs.filter((r) => !r.sketchRef).map((r) => ({ key: r.component, ref: { kind: r.kind, p: [...r.p] as V3, d: [...r.d] as V3, ...(r.topo ? { topo: { ...r.topo } } : {}) } }));
  const missing = v?.highlightMateRefs(located) ?? located.map((r) => r.key);
  hoverOccurrences([...missing, ...refs.filter((r) => r.sketchRef).map((r) => r.component)]);
}

/**
 * Locates an occurrence (or the part of a sub-assembly) lost in the assembly: framing, blinking, others faded.
 * `camera: false`: blinking and fading only, the view does not move.
 */
export function locateComponent(path: string, opts: { camera?: boolean } = {}): void {
  const keys = shownKeys.filter((k) => k === path || k.startsWith(`${path}/`));
  if (!keys.length) return;
  clearTimeout(locateTimer);
  lastLocate = performance.now();
  getViewer()?.locateComponents(keys, opts);
}

let locateTimer: ReturnType<typeof setTimeout> | undefined;
let lastLocate = -Infinity;

/**
 * Long hover (over 1 s) of a node of the tree: its part blinks and the others fade, without moving the view
 * (only the Locate command frames it). `null`: the pointer left the node.
 * Not armed while a location is shown: after a click in the context menu, the pointer often lands on another node.
 */
export function armLocate(path: string | null): void {
  clearTimeout(locateTimer);
  if (path && performance.now() - lastLocate > 2500) locateTimer = setTimeout(() => locateComponent(path, { camera: false }), 1000);
}

/** Occurrence under the pointer in the view (leaf key), null: none: its node is highlighted in the tree. */
export const [viewHover, setViewHover] = createSignal<string | null>(null);

/** True when the occurrence hovered in the view is `path` or lies under it (sub-assembly). */
export const viewHovers = (path: string): boolean => {
  const k = viewHover();
  return !!k && (k === path || k.startsWith(`${path}/`));
};

function refreshOccurrenceHover(): void {
  const keys = hoveredPaths.length ? shownKeys.filter((k) => hoveredPaths.some((p) => k === p || k.startsWith(`${p}/`))) : [];
  getViewer()?.highlightComponents(keys);
}

/** Color forced on some parts (Measure workbench: parts without a material); undefined: the part's color. */
let colorOverride: ((partId: string) => string | undefined) | null = null;

export function setColorOverride(fn: ((partId: string) => string | undefined) | null): void {
  colorOverride = fn;
}

/**
 * Colors given to the occurrences by modules (Project: « who works on what »), by leaf key; undefined: the part's color.
 * Read at each redraw only: the function must be cheap (a lookup in a map computed on change).
 */
const tints = new Map<string, (key: string, partId: string) => string | undefined>();

export function setOccurrenceTint(id: string, fn: ((key: string, partId: string) => string | undefined) | null): void {
  if (fn) tints.set(id, fn);
  else if (!tints.delete(id)) return;
  pushItems();
}

function tintOf(key: string, partId: string): string | undefined {
  for (const fn of tints.values()) {
    const c = fn(key, partId);
    if (c) return c;
  }
  return undefined;
}

/** Occurrences hidden by default (Structures and FEM workbenches: part replaced by its results map). */
let hiddenOverride: ((key: string) => boolean) | null = null;

export function setHiddenOverride(fn: ((key: string) => boolean) | null): void {
  hiddenOverride = fn;
  pushItems();
}

/**
 * Visibility chosen in the viewer mode (eye of the viewer tree, Isolate, Show all): occurrence key → hidden, for the
 * session only (never written into the assembly). The nearest entry along the key wins (a/b before a).
 */
let viewVisibility = new Map<string, boolean>();
const [viewVisibilityTick, setViewVisibilityTick] = createSignal(0);

/** Hidden by the viewer mode (true / false), or undefined when it did not decide. */
export function viewHidden(key: string): boolean | undefined {
  void viewVisibilityTick();
  return viewHiddenNow(key);
}

function viewHiddenNow(key: string): boolean | undefined {
  for (let k: string | null = key; k; k = k.includes("/") ? k.slice(0, k.lastIndexOf("/")) : null) {
    const v = viewVisibility.get(k);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Replaces the visibility chosen in the viewer mode (empty map: back to the assembly's own). */
export function setViewVisibility(next: ReadonlyMap<string, boolean>): void {
  viewVisibility = new Map(next);
  setViewVisibilityTick((x) => x + 1);
  pushItems();
}

function pushItems(): void {
  const a = ws.asm;
  const v = getViewer();
  if (!a || !v || activeKind() !== "assembly") return;
  // The selection only keeps the occurrences that still exist (after undo, deletion...).
  if (ws.selection.some((k) => !componentAt(k))) {
    setWs("selection", (sel) => sel.filter((k) => !!componentAt(k)));
  }
  const items: AsmItem[] = [];
  const selected = (key: string) => ws.selection.some((s) => key === s || key.startsWith(`${s}/`));
  const pose = posePrefix();
  for (const l of asmLeaves(displayPose ? displayPose(a) : a)) {
    const cached = meshes.get(l.partId);
    const doc = partDoc(l.partId);
    // The 3D sketch being edited is drawn by its editor.
    const lines = l.skeleton && doc && cached?.sketches ? skeletonSegments(unwrap(doc), cached.sketches, ws.sketch3d?.featureId) : undefined;
    const body = skeletonBody(l, cached?.mesh ?? null, leafEnvelopes(a, l.key, doc));
    const m = body.mesh;
    if (!m && !lines?.length && !body.wire) continue;
    // Forced color (Measure workbench), then occurrence color: they apply to the whole part, faces included.
    const tint = !l.skeleton && tints.size ? tintOf(l.key, l.partId) : undefined;
    const forced = !l.skeleton ? (colorOverride?.(l.partId) ?? tint ?? l.color) : undefined;
    items.push({
      key: l.key,
      mesh: m,
      lines,
      matrix: pose ? mul4(pose(l.key), l.matrix) : [...l.matrix],
      color: l.skeleton ? SKELETON_COLOR : (forced ?? doc?.appearance.color ?? "#8fa8c8"),
      ...(body.reference ? { reference: body.reference } : {}),
      ...(body.wire ? { wire: body.wire } : {}),
      faceColors: !l.skeleton && !forced ? cached?.faceColors : undefined,
      ...(!l.skeleton && !colorOverride?.(l.partId) && !tint && doc?.appearance.finish ? { finish: doc.appearance.finish } : {}),
      ...occurrenceOpacity(l, doc),
      selected: selected(l.key),
      hidden: viewHiddenNow(l.key) ?? (l.hidden || !!hiddenOverride?.(l.key)),
    });
  }
  // Partial loading: the box of each unloaded occurrence, in grey, in its place.
  for (const u of unloadedItems(a, ws.activeId)) {
    const lines = unloadedBoxLines(u.owner, u.ref);
    if (!lines) continue;
    items.push({ key: u.key, mesh: null, lines, lineColor: UNLOADED_COLOR, matrix: pose ? mul4(pose(u.key), u.matrix) : u.matrix, color: UNLOADED_COLOR, selected: selected(u.key), hidden: u.hidden });
  }
  exploding = explodeItems?.(items) ?? false;
  v.setAssembly(items);
  shownKeys = items.map((i) => i.key);
  refreshOccurrenceHover();
  // New component displayed: the view is reframed so it is visible.
  if (items.length > shownCount && !keepFraming) v.fit();
  shownCount = items.length;
  updateGizmo();
}

/**
 * Welded frames: each step copies the geometry of the skeleton lines it dresses,
 * and the frame occurrence follows that of the skeleton. No history entry (consequence of the skeleton).
 */
function syncFrames(a: AssemblyDocument): void {
  for (const c of a.components) {
    const s = parts.get(c.partId);
    const src = s?.doc.frameSource;
    if (!s || !src) continue;
    const skel = a.components.find((x) => x.partId === src.partId);
    if (skel && skel.matrix.some((v, i) => Math.abs(v - c.matrix[i]!) > 1e-9)) {
      const i = a.components.indexOf(c);
      setWs("asm", "components", i, "matrix", [...skel.matrix]);
    }
    const lines = skeletonLinesOf(src.partId);
    if (!lines) continue;
    for (const f of s.doc.features) {
      if (f.type !== "frameMembers" || !f.frame) continue;
      const paths = f.frame.segments.flatMap((k) => {
        const l = lines.get(k);
        return l ? [{ key: k, a: l.a, b: l.b }] : [];
      });
      if (JSON.stringify(paths) !== JSON.stringify(f.frame.paths)) {
        f.frame.paths = paths;
        setWs("partRev", (n) => n + 1);
      }
    }
  }
}

/** Lines (2D and 3D) of a skeleton part, by key "sketch:element"; null until it is computed. */
export function skeletonLinesOf(partId: string): Map<string, SkeletonLine> | null {
  const doc = partDoc(partId);
  const solved = meshes.get(partId)?.sketches;
  if (!doc || !solved) return null;
  return new Map(skeletonLines(unwrap(doc), solved, lang()).map((l) => [l.key, l]));
}

/** A part of a flexible subassembly is only locked if the occurrence and the part are fixed. */
function isFixed(key: string): boolean {
  const [head, child] = key.split("/");
  const c = ws.asm?.components.find((x) => x.id === head);
  if (!c) return true;
  if (c.pattern) return true; // driven by its pattern
  if (!child) return !!c.fixed;
  return !!c.fixed && !!componentAt(key)?.fixed;
}

function updateGizmo(): void {
  const v = getViewer();
  const one = ws.selection.length === 1 ? ws.selection[0]! : undefined;
  // The manipulator attaches to a part of the element; the other parts follow (see moveComponent).
  const target = one ? asmLeaves().find((l) => !l.hidden && (l.key === one || l.key.startsWith(`${one}/`)))?.key : undefined;
  if (v && one && target && !isFixed(one) && ws.gizmo !== "none" && !ws.sketch3d && !ws.frame && !isPosed() && (!displayPose || poseDrag) && !exploding) v.attachGizmo(target, ws.gizmo);
  else v?.attachGizmo(null);
}

export function setGizmo(mode: "none" | "translate" | "rotate"): void {
  setWs("gizmo", (m) => (m === mode ? "none" : mode));
  if (ws.gizmo !== "none" && isPosed()) setMessage(t("mach.zeroFirst"));
  else if (ws.gizmo !== "none" && ws.selection.length === 1 && ws.asm?.components.find((c) => c.id === ws.selection[0]!.split("/")[0])?.pattern) setMessage(t("asm.pattern.driven"));
  else if (ws.gizmo !== "none" && ws.selection.length === 0) setMessage(t("asm.selectFirst"));
  updateGizmo();
}

// --- Displayed pose (Motion workbench) ------------------------------------------------------------

/** Assembly displayed in place of the document (image of a motion study); the document is not modified. */
let displayPose: ((a: AssemblyDocument) => AssemblyDocument) | null = null;

export function setDisplayPose(fn: ((a: AssemblyDocument) => AssemblyDocument) | null): void {
  displayPose = fn;
  pushItems();
}

/**
 * Manipulator handed to a module while a pose is displayed (target pose of the ROS 2 connector): the Move / Rotate
 * gizmo stays available on the displayed pose and its drags go to `drag` (world matrix wanted for the part carrying
 * the gizmo, `final` on release) instead of moving the document. The module solves its own pose, displays it with
 * `setDisplayPose` and calls `redrawAssembly`; the document and its history are not touched.
 */
export type PoseDrag = (leaf: string, matrix: number[], final: boolean) => void;
let poseDrag: PoseDrag | null = null;

export function setPoseDrag(fn: PoseDrag | null): void {
  poseDrag = fn;
  dragBefore = null;
  updateGizmo();
}

// --- Exploded view ----------------------------------------------------------------------------

/** Offsets of the exploded view, applied to the displayed occurrences only (the document is not modified). */
let explodeItems: ((items: AsmItem[]) => boolean) | null = null;
/** True if the last display was exploded (the manipulator is then disabled). */
let exploding = false;

export function setExplode(fn: ((items: AsmItem[]) => boolean) | null): void {
  explodeItems = fn;
  pushItems();
}

// --- Machine: demo pose -----------------------------------------------------------
// The assembly stays modeled at the zero position; the pose only applies to the display.

/**
 * Displayed kinematics: machine (or fixture) being edited, otherwise that of the assembly
 * (or the machine of the CAM program, displayed machine).
 */
export function activeMachine(): MachineDefinition | FixtureDefinition | null {
  const ext = docKind(activeKind());
  if (ext) return ext.machine?.() ?? null;
  return ws.machineDraft ?? ws.fixtureDraft ?? ws.asm?.machine ?? ws.asm?.fixture ?? null;
}

/** Assembly of the displayed machine: the active assembly, or the machine of the active CAM program. */
export function machineAsm(): AssemblyDocument | null {
  const ext = docKind(activeKind());
  return ext ? (ext.machineAsm?.() ?? null) : ws.asm;
}

/** True if an axis is not at zero (the manipulator is then disabled: it would change the zero position). */
export function isPosed(): boolean {
  return !!activeMachine() && Object.values(ws.axisValues).some((v) => v !== 0);
}

/** Pose transform of a part (by its path), or null at the zero position. */
function posePrefix(): ((key: string) => number[]) | null {
  const m = activeMachine();
  if (!m || !isPosed()) return null;
  const cache = new Map<string, number[]>();
  return (key) => {
    const head = key.split("/")[0]!;
    let p = cache.get(head);
    if (!p) cache.set(head, (p = chainTransform(m, axisOf(m, head)?.id, ws.axisValues)));
    return p;
  };
}

export function setAxisValue(id: string, value: number): void {
  if (!Number.isFinite(value)) return;
  setWs("axisValues", id, value);
  pushItems();
  updateGizmo();
}

export function zeroAxes(): void {
  setWs("axisValues", reconcile({}));
  pushItems();
  updateGizmo();
}

let machinePickHandler: ((key: string, faceIndex: number) => void) | null = null;
/** Receives the faces selected in the view during the machine wizard. */
export function onMachinePick(fn: ((key: string, faceIndex: number) => void) | null): void {
  machinePickHandler = fn;
}

/** Matrix (zero position) of a part of the active assembly, by its path. */
export function leafMatrix(key: string): number[] | null {
  const l = asmLeaves().find((x) => x.key === key);
  return l ? [...l.matrix] : null;
}

// --- Assembly constraints -------------------------------------------------------------------

/** Solves the constraints and places the occurrences (within an assembly edit). `prefer`: see `solveRaw`. */
function solveInto(a: AssemblyDocument, prefer?: Set<string>): void {
  const r = solveRaw(a, undefined, prefer);
  for (const u of r.updates) {
    const c = a.components.find((x) => x.id === u.id);
    if (!c) continue;
    c.matrix = u.matrix;
    if (u.flex) c.flex = u.flex;
  }
  setWs({ dof: r.dof, failing: r.failing });
  if (!r.ok) setMessage(t("mate.failing"));
}

/**
 * Assembly edit then solve of the constraints, as one history entry (modules adding occurrences and their
 * constraints at once). `prefer`: occurrences expected to move, the others staying in place as far as possible.
 */
export function commitAsmSolved(mutate: (a: AssemblyDocument) => void, prefer?: Set<string>): void {
  commitAsm((a) => {
    mutate(a);
    solveInto(a, prefer);
  });
}

/**
 * Solve only (skeleton references updated in `a`, positions unchanged). `prefer`: occurrences (keys of
 * `selectableOf`) expected to move, the others staying in place as far as possible.
 */
function solveRaw(a: AssemblyDocument, pull?: Map<string, number[]>, prefer?: Set<string>): ReturnType<typeof solveAssembly> {
  refreshIfaceRefs(a);
  refreshSketchRefs(a);
  refreshPatternRefs(a);
  return solveAssembly(a, assemblyDoc, { pull, prefer });
}

/**
 * Occurrence that moves when a constraint is added between `ra` and `rb`: the one carrying fewer active
 * constraints (a part just inserted comes to the assembled ones), the first picked one on a tie. A reference
 * plane of the assembly never moves.
 */
function mateMover(ra: MateRef, rb: MateRef, replace?: string): Set<string> {
  const count = (key: string) =>
    (ws.asm?.mates ?? []).filter((m) => m.id !== replace && !m.suppressed && [m.a, m.b].some((r) => !r.datum && selectableOf(r.component) === key)).length;
  const keys = [ra, rb].filter((r) => !r.datum).map((r) => selectableOf(r.component));
  if (keys.length < 2) return new Set(keys);
  return new Set([count(keys[1]!) < count(keys[0]!) ? keys[1]! : keys[0]!]);
}

/**
 * Remaining degrees of freedom of the constrained occurrences of the active assembly (key: occurrence id, or
 * "occurrence/part" in a flexible sub-assembly), for the status icons of the tree. Solved on a copy: no change.
 */
export function occurrenceFreedom(): Record<string, number> {
  return ws.asm ? solveRaw(clone(ws.asm)).bodyDof : {};
}

/** Copy of the active assembly ready to solve (skeleton references up to date), for the Motion workbench. */
export function solvableAsm(): AssemblyDocument | null {
  if (!ws.asm) return null;
  const a = clone(ws.asm);
  refreshIfaceRefs(a);
  refreshSketchRefs(a);
  refreshPatternRefs(a);
  return a;
}

/** Kinematic liaison graph of the active assembly (Tools workbench), null outside an assembly. */
export function asmLiaisons(): LiaisonGraph | null {
  const a = solvableAsm();
  return a ? assemblyLiaisons(a, assemblyDoc) : null;
}

/** Selects these occurrences (or parts of flexible sub-assemblies) in the active assembly. */
export function selectOccurrences(keys: string[]): void {
  setWs("selection", keys.filter((k) => !!componentAt(k)));
  pushItems();
}

/**
 * Published interfaces of the occurrences (constraint elements `iface`): read again from the recomputed part. A side
 * whose interface no longer resolves (element gone, interface deleted) is flagged, the constraint is then ignored by
 * the solver; it comes back by itself when the interface resolves again. A part still being computed changes nothing.
 */
function refreshIfaceRefs(a: AssemblyDocument): void {
  const lost: string[] = [];
  for (const m of a.mates) {
    for (const side of ["a", "b"] as const) {
      const ref = m[side];
      if (!ref.iface) continue;
      const r = occurrenceInterface(ref.component, ref.iface, a);
      const res = r?.res ?? ({ ok: false, reason: "missing" } as const);
      if (!res.ok && res.reason === "pending") continue;
      if (res.ok && res.kind !== "param" && res.kind !== "body") {
        ref.p = [...res.p];
        ref.d = [...res.d];
        ref.kind = res.kind;
        markFound(m, side);
      } else if (markLost(m, side)) lost.push(`${occurrenceLabel(ref.component)}:${r?.iface.name ?? "?"}`);
    }
  }
  if (lost.length) setMessage(t("iface.mateLost").replace("{name}", lost.join(", ")));
}

/**
 * Published interface of an occurrence (path of `selectableOf`/`asmLeaves`), by id or name, resolved in its part
 * (part frame); undefined if the occurrence or the interface does not exist.
 */
export function occurrenceInterface(component: string, iface: string, a: AssemblyDocument | null = ws.asm): { iface: PartInterface; res: IfaceResolution } | undefined {
  if (!a) return undefined;
  const partId = asmLeaves(a).find((l) => l.key === component)?.partId;
  const doc = partId ? partDoc(partId) : undefined;
  const found = doc?.interfaces?.find((i) => i.id === iface) ?? doc?.interfaces?.find((i) => i.name === iface);
  if (!doc || !found || !partId) return undefined;
  const cached = meshes.get(partId);
  return { iface: found, res: resolveInterface(unwrap(doc), found, cached?.stale ? null : cached?.mesh, cached?.sketches) };
}

/** Bumped when a mesh of an assembly part arrives (the cache `meshes` is not reactive). */
const [meshTick, setMeshTick] = createSignal(0);

/** Published interfaces of an occurrence, resolved (tree folder, AI tools). */
export function occurrenceInterfaces(component: string): { iface: PartInterface; res: IfaceResolution }[] {
  meshTick(); // dependency: refreshed when a part of the assembly is recomputed
  void ws.partRev;
  const a = ws.asm;
  const partId = a ? asmLeaves(a).find((l) => l.key === component)?.partId : undefined;
  const doc = partId ? partDoc(partId) : undefined;
  return (doc?.interfaces ?? []).flatMap((i) => occurrenceInterface(component, i.id) ?? []);
}

/**
 * Constraint element on a published interface of an occurrence (by id or name): null if it does not resolve to a
 * plane, an axis or a point. Used by the tree and the AI tools (add_mate with `iface`).
 */
export function ifaceMateRef(component: string, iface: string): MateRef | null {
  const r = occurrenceInterface(component, iface);
  if (!r || !r.res.ok || r.res.kind === "param" || r.res.kind === "body") return null;
  return { component, kind: r.res.kind, p: [...r.res.p], d: [...r.res.d], iface: r.iface.id };
}

/** Designates a published interface of an occurrence as an element of the constraint being created. */
export function pickIfaceForMate(component: string, iface: string): void {
  const ref = ifaceMateRef(component, iface);
  if (!ref) return setMessage(t("iface.cannotMate"));
  pickMateRef(ref);
}

/** Interface being dragged from the Interfaces folder of an occurrence in the tree (null: none). */
const [draggedIface, setDraggedIface] = createSignal<{ component: string; iface: string } | null>(null);
export { draggedIface, setDraggedIface };

/** True if the dragged interface can be dropped on this occurrence of the tree (another top-level occurrence). */
export function ifaceDropAccepts(target: string): boolean {
  const d = draggedIface();
  if (!d || selectableOf(target) === selectableOf(d.component) || componentAt(target)?.pattern) return false;
  return !!ifaceMateRef(d.component, d.iface);
}

/**
 * Interface dropped on the constraint panel (`target` null) or on an occurrence of the tree: element of the constraint
 * being created when it suits it; otherwise (dropped on an occurrence) a new constraint suited to its kind — concentric
 * for an axis, coincident otherwise — whose second element is then picked on that occurrence. False if nothing happened.
 */
export function dropIfaceForMate(component: string, iface: string, target: string | null): boolean {
  const ref = ifaceMateRef(component, iface);
  if (!ref) {
    setMessage(t("iface.cannotMate"));
    return false;
  }
  const d = ws.mateDraft;
  if (d && ifaceAcceptable(component, iface)) {
    pickIfaceForMate(component, iface);
    return true;
  }
  if (!target || d?.a) {
    setMessage(t("mate.incompatible"));
    return false;
  }
  startMate(ref.kind === "axis" ? "concentric" : "coincident");
  pickIfaceForMate(component, iface);
  if (ws.mateDraft?.a) setMessage(t("iface.dropPickOn").replace("{occ}", occurrenceLabel(target)));
  return !!ws.mateDraft?.a;
}

/** True if this interface of an occurrence can complete the constraint being created. */
export function ifaceAcceptable(component: string, iface: string): boolean {
  const ref = ws.mateDraft ? ifaceMateRef(component, iface) : null;
  return !!ref && mateAcceptsRef(component, ref.kind);
}

/** Pointer over an interface of an occurrence in the tree: its element highlighted in the view (null: cleared). */
export function hoverIface(component: string | null, iface?: string): void {
  const v = getViewer();
  const r = component && iface ? occurrenceInterface(component, iface) : undefined;
  if (!v) return;
  v.setAnalysisLayer(IFACE_HOVER_LAYER, null);
  if (!component || !r || !r.res.ok || r.res.kind === "param" || r.res.kind === "body") {
    // Parameter: the occurrence as a whole; interface not found: nothing to show.
    v.highlightMateRefs([]);
    hoverOccurrences(component && r?.res.ok ? [component] : []);
    return;
  }
  const res = r.res;
  if (!r.iface.ref.topo) {
    // Plane, sketch, axis or point of a sketch: drawn alone at the place of the occurrence.
    const leaf = asmLeaves().find((l) => l.key === component);
    const doc = leaf ? partDoc(leaf.partId) : undefined;
    const cached = leaf ? meshes.get(leaf.partId) : undefined;
    const overlay = leaf && doc ? ifaceOverlay(unwrap(doc), r.iface, res, cached?.sketches, cached?.mesh ?? null, leaf.matrix) : null;
    v.highlightMateRefs([]);
    v.setAnalysisLayer(IFACE_HOVER_LAYER, overlay);
    hoverOccurrences(overlay ? [] : [component]);
    return;
  }
  const ref = { kind: res.kind, p: [...res.p] as V3, d: [...res.d] as V3, ...(r.iface.ref.topo ? { topo: { ...r.iface.ref.topo } } : {}) };
  const missing = r.iface.ref.topo ? v.highlightMateRefs([{ key: component, ref }]) : [component];
  hoverOccurrences(missing);
}

/** Published interface of the part of `component` carrying this topological name, if any. */
function interfaceOfTopo(component: string, topo: MateTopo | null | undefined): PartInterface | undefined {
  if (!topo || !ws.asm) return undefined;
  const partId = asmLeaves().find((l) => l.key === component)?.partId;
  const list = partId ? partDoc(partId)?.interfaces : undefined;
  return list?.find((i) => i.ref.topo && i.ref.topo.element === topo.element && i.ref.topo.name === topo.name && (i.ref.topo.end ?? "") === (topo.end ?? ""));
}

/** Skeleton references and part planes: current position of the targeted line or plane. */
function refreshSketchRefs(a: AssemblyDocument): void {
  for (const m of a.mates) {
    for (const ref of [m.a, m.b]) {
      if (!ref.sketchRef) continue;
      const partId = asmLeaves(a).find((l) => l.key === ref.component)?.partId;
      const e = partId ? skeletonEntityOf(partId, ref.sketchRef) : undefined;
      if (e) {
        ref.p = e.p;
        ref.d = e.d;
        ref.kind = e.kind;
      }
    }
  }
}

/**
 * Skeleton elements (lines, planes) of all skeleton parts of the active assembly; a skeleton restricted to its
 * interfaces (`ifacesOnly`) only offers its published planes and lines.
 */
export function skeletonChoices(): { component: string; componentName: string; entity: SkeletonEntity }[] {
  const a = ws.asm;
  if (!a) return [];
  meshTick(); // dependency: refreshed when a part of the assembly is recomputed (`masses` alone does not track its keys)
  void ws.partRev;
  return a.components
    .filter((c) => c.skeleton)
    .flatMap((c) => {
      const doc = partDoc(c.partId);
      const solved = meshes.get(c.partId)?.sketches;
      if (!doc || !solved) return [];
      const entities = skeletonEntities(unwrap(doc), solved, lang());
      return (c.ifacesOnly ? publishedEntities(entities, doc.interfaces) : entities).map((entity) => ({ component: c.id, componentName: c.name, entity }));
    });
}

/** Planes of ordinary parts (base planes, reference planes, sketch planes), subassembly parts included. */
export function partPlaneChoices(): { component: string; entity: SkeletonEntity }[] {
  if (!ws.asm) return [];
  meshTick(); // dependency: refreshed when a part is recomputed
  void ws.partRev;
  return asmLeaves().flatMap((l) => {
    if (l.skeleton || l.hidden) return [];
    const doc = partDoc(l.partId);
    if (!doc) return [];
    return skeletonEntities(unwrap(doc), meshes.get(l.partId)?.sketches ?? {}, lang())
      .filter((e) => e.kind === "plane")
      .map((entity) => ({ component: l.key, entity }));
  });
}

function skeletonEntityOf(partId: string, ref: { sketch: string; entity: string }): SkeletonEntity | undefined {
  const doc = partDoc(partId);
  if (!doc) return undefined;
  return skeletonEntities(unwrap(doc), meshes.get(partId)?.sketches ?? {}, lang()).find((e) => e.sketch === ref.sketch && e.entity === ref.entity);
}

type V3 = [number, number, number];

/**
 * Concentric with rotation locked: coordinate directions perpendicular to the axis, taken at the current
 * position (axes already coincident) and brought back into each part's frame.
 */
function setLockVectors(a: AssemblyDocument, m: Mate): void {
  const wa = pathMatrix(a, m.a.component.split("/"), assemblyDoc);
  const wb = pathMatrix(a, m.b.component.split("/"), assemblyDoc);
  if (!wa || !wb) return;
  const dir = (M: number[], v: V3): V3 => [0, 1, 2].map((i) => M[i]! * v[0] + M[4 + i]! * v[1] + M[8 + i]! * v[2]) as V3;
  const [dx, dy, dz] = m.a.d;
  // Local vector perpendicular to the axis of A: cross product with the least aligned global axis.
  const k: V3 = Math.abs(dx) <= Math.abs(dy) && Math.abs(dx) <= Math.abs(dz) ? [1, 0, 0] : Math.abs(dy) <= Math.abs(dz) ? [0, 1, 0] : [0, 0, 1];
  const ua: V3 = [dy * k[2] - dz * k[1], dz * k[0] - dx * k[2], dx * k[1] - dy * k[0]];
  const n = Math.hypot(...ua) || 1;
  m.a.u = ua.map((v) => v / n) as V3;
  m.b.u = dir(invRigid(wb), dir(wa, m.a.u));
}

/** Locks or frees the rotation of a concentric constraint (at its current position). */
export function setMateLock(id: string, lock: boolean): void {
  commitAsm((a) => {
    const m = a.mates.find((x) => x.id === id);
    if (!m) return;
    m.lockRotation = lock;
    if (lock) setLockVectors(a, m);
    solveInto(a);
  });
}

/** Designates a skeleton element as an element of a constraint being created. */
export function pickSkeletonForMate(component: string, entity: SkeletonEntity): void {
  pickMateRef({ component, kind: entity.kind, p: entity.p, d: entity.d, sketchRef: { sketch: entity.sketch, entity: entity.entity } });
}

/** Designates an assembly reference plane (fixed reference) as an element of a constraint being created. */
export function pickDatumForMate(id: string, frame: { origin: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } }): void {
  const o = frame.origin;
  const n = frame.normal;
  pickMateRef({ component: "", kind: "plane", p: [o.x, o.y, o.z], d: [n.x, n.y, n.z], datum: id });
}

/** Designates a base plane of the assembly (XY, XZ, YZ: fixed, through the origin) as an element of a constraint being created. */
export function pickBasePlaneForMate(base: "XY" | "XZ" | "YZ"): void {
  pickDatumForMate(`@${base}`, planeFrame(base, 0));
}

/** Do both elements belong to the same moving element (same occurrence, or both reference planes)? */
function sameMateBody(a: MateRef, b: MateRef): boolean {
  if (a.datum || b.datum) return !!a.datum && !!b.datum;
  return selectableOf(a.component) === selectableOf(b.component);
}

/**
 * True if an element of this kind, on this occurrence, can complete the constraint being created. `topo` (picking in
 * the view, null for an element without a name): on a skeleton restricted to its interfaces, only a published one.
 */
export function mateAcceptsRef(component: string, kind: MateRefKind, topo?: MateTopo | null): boolean {
  const d = ws.mateDraft;
  if (!d) return false;
  if (d.a && !d.a.datum && component && selectableOf(d.a.component) === selectableOf(component)) return false;
  if (topo !== undefined && component && componentAt(component)?.ifacesOnly && !interfaceOfTopo(component, topo)) return false;
  return mateAccepts(d.type, d.a?.kind, kind);
}

/** Constraint types applicable to the first selected element (all of them while none is selected). */
export function mateTypeAllowed(type: MateType): boolean {
  const a = ws.mateDraft?.a;
  return !a || mateAccepts(type, null, a.kind);
}

/** Element selected in the view (vertex, edge, face) while a constraint is being created. */
export function pickMateEntity(p: MatePick): void {
  if (!ws.mateDraft || !componentAt(p.key)) return;
  // A published element: the constraint relies on the interface (it survives a rebuild of the part).
  const iface = interfaceOfTopo(p.key, p.topo);
  if (iface) return pickMateRef({ component: p.key, kind: p.geom.kind, p: [...p.geom.p], d: [...p.geom.d], iface: iface.id }, p);
  pickMateRef({ component: p.key, kind: p.geom.kind, p: [...p.geom.p], d: [...p.geom.d], ...(p.topo ? { topo: { ...p.topo } } : {}) }, p);
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Direction of a reference in the assembly frame. */
function worldDir(ref: MateRef): V3 {
  const m = ref.datum || !ws.asm ? null : pathMatrix(ws.asm, ref.component.split("/"), assemblyDoc);
  const d = ref.d;
  return m ? ([0, 1, 2].map((i) => m[i]! * d[0] + m[4 + i]! * d[1] + m[8 + i]! * d[2]) as V3) : d;
}

/** First element, then second: the constraint is created if it is compatible with the existing constraints. */
function pickMateRef(ref: MateRef, mark: MatePick | null = null): void {
  const draft = ws.mateDraft;
  if (!draft) return;
  if (!mateAccepts(draft.type, draft.a?.kind, ref.kind)) return setMessage(t("mate.incompatible"));
  if (!draft.a) {
    setWs("mateDraft", { a: ref, mark });
    setWs("selection", []);
    pushItems();
    return;
  }
  const r = createMate({ type: draft.type, a: clone(draft.a), b: ref, value: draft.value || undefined, flip: draft.flip, lockRotation: draft.lockRotation, replace: draft.replace });
  if (!r.ok) return setMessage(t(r.reason === "same" ? "mate.sameComponent" : r.reason === "conflict" ? "mate.conflict" : "mate.incompatible"));
  setWs({ mateDraft: null, selection: [], ...(draft.replace ? { mateEdit: r.id } : {}) });
  pushItems();
}

/**
 * Adds a constraint between two elements of the active assembly (one history entry), as a click in the view does:
 * refused if the pair of elements does not suit the type, if both belong to the same moving element, or if the
 * constraint cannot be satisfied together with the others. Parallel or offset planes: the side closest to the current
 * position is kept, `flip` picks the other one (as "Inverser l'orientation").
 */
export function createMate(input: { type: MateType; a: MateRef; b: MateRef; value?: string; flip?: boolean; lockRotation?: boolean; replace?: string }): { ok: true; id: string } | { ok: false; reason: "incompatible" | "same" | "conflict" } {
  const { type, a: ra, b: rb } = input;
  if (!ws.asm || !mateAccepts(type, ra.kind, rb.kind)) return { ok: false, reason: "incompatible" };
  if (sameMateBody(ra, rb)) return { ok: false, reason: "same" };
  const keepSide = (type === "parallel" || type === "distance") && ra.kind === "plane" && rb.kind === "plane" && dot(worldDir(ra), worldDir(rb)) > 0;
  const flip = keepSide ? !input.flip : !!input.flip;
  const mate: Mate = { id: newId(), type, a: ra, b: rb, value: input.value || undefined, flip };
  const lock = !!input.lockRotation && type === "concentric" && ra.kind === "axis" && rb.kind === "axis";
  // Trial on a copy: a constraint that cannot be satisfied together with the others is not added.
  // Redefinition of an existing constraint (`replace`): the new one takes its place in the list.
  const at = input.replace ? ws.asm.mates.findIndex((x) => x.id === input.replace) : -1;
  const place = (list: Mate[]) => (at >= 0 ? list.splice(at, 1, mate) : list.push(mate));
  const trial = clone(ws.asm);
  place(trial.mates);
  const before = new Set(ws.failing.filter((id) => id !== input.replace));
  const mover = mateMover(ra, rb, input.replace);
  const r = solveRaw(trial, undefined, mover);
  if (r.failing.some((id) => !before.has(id))) return { ok: false, reason: "conflict" };
  commitAsm((a) => {
    place(a.mates);
    solveInto(a, mover);
    // Rotation locked at the position reached once the axes coincide.
    const m = lock ? a.mates.find((x) => x.id === mate.id) : undefined;
    if (m) {
      m.lockRotation = true;
      setLockVectors(a, m);
      solveInto(a, mover);
    }
  });
  return { ok: true, id: mate.id };
}

/** Inserts a new skeleton part (sketches only), to be edited afterwards in context. Returns the created occurrence. */
export function insertSkeleton(): string | undefined {
  if (!ws.asm) return;
  let n = 1;
  while (ws.entries.some((e) => e.name === `${t("asm.skeleton")}${n}`)) n++;
  const doc = createPartDocument(`${t("asm.skeleton")}${n}`);
  doc.display = { planes: { XY: true } };
  registerPart(doc);
  const id = newId();
  commitAsm((a) => void a.components.push({ id, name: doc.name, partId: doc.id!, matrix: [...IDENTITY], fixed: true, skeleton: true }));
  setWs("insertOpen", false);
  return id;
}

/**
 * Mirrored version (opposite hand) of a part, for the mirror patterns: copy of the part followed, for each solid
 * body, by its mirror about a plane x = D beyond the part (disjoint copy), a split on that plane (the copy becomes
 * a body of its own), the deletion of the original body and a move of −2D: the YZ reflection of the original.
 * Created once per part and pattern; null if the part has not been computed yet (its bodies are unknown).
 */
export function mirroredPartOf(partId: string): string | null {
  const src = partDoc(partId);
  if (!src) return null;
  let name = `${src.name} ${t("asm.pattern.mirrorSuffix")}`;
  for (let n = 2; ws.entries.some((e) => e.name === name); n++) name = `${src.name} ${t("asm.pattern.mirrorSuffix")} ${n}`;
  const doc = mirroredDoc(partId, newId(), name);
  if (!doc) return null;
  registerPart(doc);
  return doc.id!;
}

/** Hash of a text (FNV-1a, 32 bits, with its length): change detection of a source part. */
function textHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(16)}-${s.length}`;
}

/** Document of the mirrored version of a part, with the given identifier and name; null while the part is not computed. */
function mirroredDoc(partId: string, id: string, name: string): PartDocument | null {
  const src = partDoc(partId);
  const cached = meshes.get(partId);
  const mesh = cached?.mesh;
  const bodies = (mesh?.bodies ?? []).filter((b) => !b.consumed && b.kind !== "surface").map((b) => b.id);
  if (!src || !mesh || cached?.stale || !bodies.length) return null;
  let xmax = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) xmax = Math.max(xmax, mesh.positions[i]!);
  if (!Number.isFinite(xmax)) return null;
  const D = String(Math.ceil(xmax) + 10);
  const doc = clone(unwrap(src));
  doc.id = id;
  doc.name = name;
  doc.mirrorSource = { partId, hash: textHash(meshJson(src)) };
  delete doc.frameSource;
  delete doc.publication;
  delete doc.family;
  delete doc.familyOrigin;
  delete doc.comments;
  delete doc.pmi;
  const label = t("asm.pattern.mirror");
  const added = bodies.flatMap((b): Feature[] => {
    const split = newId();
    if (doc.bodies?.[b]) doc.bodies[split] = clone(doc.bodies[b]);
    return [
      { id: newId(), type: "mirror", name: `${label} 1/4`, params: { feature: "", plane: "YZ", offset: D }, body: b },
      { id: split, type: "splitBody", name: `${label} 2/4`, params: { plane: "YZ", offset: D }, body: b },
      { id: newId(), type: "deleteBody", name: t("asm.pattern.deleteBody"), params: {}, body: b },
      { id: newId(), type: "moveBody", name: `${label} 4/4`, params: { dx: `-2 * ${D}`, dy: "0", dz: "0", axis: "Z", angle: "0", copy: "no" }, body: split },
    ];
  });
  doc.features = [...doc.features.slice(0, doc.rollback), ...added, ...doc.features.slice(doc.rollback)];
  doc.rollback = doc.rollback + added.length;
  return doc;
}

/**
 * Mirrored parts of the opposite-hand mirror patterns of `a` brought in line with their source part (edited since,
 * in context or in its tab): regenerated once the source is computed. `true` if one of them changed.
 */
function syncMirroredParts(a: AssemblyDocument): boolean {
  let changed = false;
  for (const p of a.patterns ?? []) {
    for (const [srcId, mid] of Object.entries(p.mirroredParts ?? {})) {
      const src = partDoc(srcId);
      const s = parts.get(mid);
      if (!src || !s) continue;
      const json = meshJson(src);
      const hash = textHash(json);
      if (s.doc.mirrorSource?.hash === hash) continue;
      // Source not computed yet in this version: done when its mesh arrives (refreshAssembly).
      if (meshes.get(srcId)?.json !== json) continue;
      const doc = mirroredDoc(srcId, mid, s.doc.name);
      if (!doc) continue;
      s.doc = doc;
      changed = true;
    }
  }
  if (changed) setWs("partRev", (n) => n + 1);
  return changed;
}

/**
 * "Rebuild" of the assembly: all its parts recomputed (the meshes shown until the new ones arrive), mirrored
 * parts regenerated, patterns placed again and constraints solved.
 */
export function rebuildAssembly(): void {
  if (!ws.asm || editBlocked()) return;
  for (const l of asmLeaves()) {
    const m = meshes.get(l.partId);
    if (m) m.json = "";
  }
  refreshAssembly();
  let errors: Record<string, string> | null = null;
  setWs("asm", produce((a) => {
    errors = updatePatterns(a!);
    if (a!.mates.length) solveInto(a!);
  }));
  setPatternErrors(errors);
  pushItems();
  setMessage(t("asm.rebuilt"));
}

/**
 * Modifies an archived part (skeleton edited from the assembly): an entry in its history,
 * then recomputation of the occurrences and constraints that rely on it.
 */
export function updatePartDoc(id: string, mutate: (doc: PartDocument) => void, record = true): void {
  const s = parts.get(id);
  if (!s) return;
  if (record) {
    unpackHistory(s);
    s.past.push(clone(s.doc));
    s.future = [];
  }
  mutate(s.doc);
  setWs("partRev", (n) => n + 1);
  refreshAssembly();
  if (ws.asm?.mates.some((m) => m.a.sketchRef || m.b.sketchRef)) setWs("asm", produce((a) => solveInto(a!)));
  pushItems();
}

/** Current mesh of a part of the assembly (3D sketch attachments). */
export function partMesh(partId: string): MeshPayload | null {
  return meshes.get(partId)?.mesh ?? null;
}

/**
 * Mesh and solved sketches of a loaded part (not the active one) for its current content, computed when needed (source
 * of a derive feature); null if the part is not loaded or not computed within `timeout` ms.
 */
export function partResultFor(id: string, timeout = 60_000): Promise<{ mesh: MeshPayload | null; sketches?: Record<string, SketchSolveInfo> } | null> {
  const doc = partDoc(id);
  if (!doc) return Promise.resolve(null);
  return new Promise((resolve) => {
    const t0 = performance.now();
    const json = meshJson(doc);
    const poll = () => {
      const e = meshes.get(id);
      if (e && !e.stale && e.json === json) return resolve({ mesh: e.mesh, sketches: e.sketches });
      if (performance.now() - t0 > timeout) return resolve(null);
      setTimeout(poll, 50);
    };
    ensurePartMesh(id, unwrap(doc) as PartDocument);
    poll();
  });
}

/** Sketches solved at the last recomputation of a part (CAM engraving). */
export function partSketchInfos(partId: string): Record<string, SketchSolveInfo> | undefined {
  return meshes.get(partId)?.sketches;
}

/** Plane or axis of a face selected in the view (part frame) and world matrix of the occurrence. */
export function faceOfLeaf(key: string, triangle: number): { ref: ReturnType<typeof mateRefOf>; matrix: number[] } | null {
  const leaf = asmLeaves().find((l) => l.key === key);
  const mesh = leaf ? meshes.get(leaf.partId)?.mesh : null;
  if (!leaf || !mesh) return null;
  return { ref: mateRefOf(mesh, faceOfTriangle(mesh, triangle)), matrix: [...leaf.matrix] };
}

/** Assembly view to refresh (start and end of a 3D sketch edit). */
export function redrawAssembly(): void {
  pushItems();
  updateGizmo();
}

export function startMate(type: MateType): void {
  // Type change while creating: the first element is kept if it suits the new type.
  const prev = ws.mateDraft;
  const keep = prev?.a && mateAccepts(type, null, prev.a.kind) ? prev : null;
  setWs({
    mateEdit: null,
    mateDraft: { type, value: type === "angle" ? "90" : type === "distance" ? "10" : type === "rackpinion" ? "10" : type === "gear" || type === "belt" ? "1" : "", flip: false, lockRotation: false, a: keep?.a ?? null, mark: keep?.mark ?? null },
    gizmo: "none",
  });
  updateGizmo();
}

export function cancelMate(): void {
  setWs("mateDraft", null);
}

/** Back to plain selection: leaves the Move / Rotate manipulator and the constraint in progress. */
export function returnToSelection(): void {
  if (ws.gizmo === "none" && !ws.mateDraft) return;
  setWs({ gizmo: "none", mateDraft: null });
  updateGizmo();
}

export function setMateDraft(patch: Partial<{ value: string; flip: boolean; lockRotation: boolean }>): void {
  if (ws.mateDraft) setWs("mateDraft", patch);
}

export function updateMate(id: string, patch: Partial<Mate>): void {
  commitAsm((a) => {
    const m = a.mates.find((x) => x.id === id);
    if (m) Object.assign(m, patch);
    solveInto(a);
  });
}

export function deleteMate(id: string): void {
  commitAsm((a) => {
    a.mates = a.mates.filter((m) => m.id !== id);
    solveInto(a);
  });
}

let camPickHandler: ((key: string, hit: { faceIndex: number; point?: [number, number, number] }) => void) | null = null;
/** Receives the faces clicked in the CAM view (selection of operations). */
export function onCamPick(fn: typeof camPickHandler): void {
  camPickHandler = fn;
}

export function pickComponent(key: string | null, additive: boolean, hit?: { faceIndex: number; point?: [number, number, number] } | null): void {
  if (activeKind() === "cam") {
    // No occurrence selection in the CAM view: clicks select the faces of the operations.
    if (key && hit) camPickHandler?.(key, hit);
    return;
  }
  if (ws.sketch3d || ws.frame) return; // clicks go to the 3D sketch or frame editor
  if (ws.machinePick) {
    if (key && hit) machinePickHandler?.(key, hit.faceIndex);
    return;
  }
  if (ws.mateDraft) {
    // The view selects the constraint elements (pickMateEntity); empty space or Escape ends the constraint.
    if (!key && !additive) returnToSelection();
    return;
  }
  // In the view, a part of a subassembly selects its occurrence (or the part, if the subassembly is flexible).
  if (key && hit !== undefined) key = selectableOf(key);
  setWs("selection", (sel) => (!key ? (additive ? sel : []) : additive ? (sel.includes(key) ? sel.filter((k) => k !== key) : [...sel, key]) : [key]));
  // Click in empty space (or Escape): back to plain selection.
  if (!key && !additive) returnToSelection();
  pushItems();
}

/** Assembly at the start of the manipulation (the move is always computed from it). */
let dragBefore: AssemblyDocument | null = null;

/**
 * Move with the manipulator. `leaf` is the part carrying the manipulator; the moved element is the
 * selected element (occurrence, or part of a flexible subassembly): it undergoes the same move as the part.
 * A constrained element only moves along its remaining degrees of freedom, during the drag: it is pulled
 * towards the manipulator pose, the constraints keeping priority, and the elements linked to it follow.
 */
export function moveComponent(leaf: string, matrix: number[], final: boolean): void {
  if (poseDrag && displayPose) return poseDrag(leaf, matrix, final);
  const a0 = ws.asm;
  if (!a0) return;
  if (!dragBefore) dragBefore = clone(a0);
  const start = dragBefore;
  const sel = ws.selection.length === 1 ? ws.selection[0]! : undefined;
  const target = sel && (leaf === sel || leaf.startsWith(`${sel}/`)) ? sel : selectableOf(leaf);
  const current = pathMatrix(start, leaf.split("/"), assemblyDoc);
  if (!current) return;
  const delta = mul4(matrix, invRigid([...current]));
  const [head, child] = target.split("/") as [string, string | undefined];
  /** Free move of the element in `a` (pose at the start of the drag). */
  const apply = (a: AssemblyDocument) => {
    const c = a.components.find((x) => x.id === head);
    if (!c) return;
    if (!child) {
      c.matrix = mul4(delta, [...c.matrix]);
      return;
    }
    const sub = c.assemblyId ? assemblyDoc(c.assemblyId) : undefined;
    const ch = sub?.components.find((x) => x.id === child);
    if (!ch) return;
    const world = mul4(delta, mul4([...c.matrix], [...localOf(c, ch)]));
    c.flex = { ...clone(c.flex ?? {}), [child]: mul4(invRigid([...c.matrix]), world) };
  };
  /** Target poses of the solver bodies of the moved element. */
  const pullOf = (a: AssemblyDocument): Map<string, number[]> => {
    const pull = new Map<string, number[]>();
    const c = a.components.find((x) => x.id === head);
    if (!c) return pull;
    const sub = c.flexible && c.assemblyId ? assemblyDoc(c.assemblyId) : undefined;
    if (!sub) {
      pull.set(head, mul4(delta, [...c.matrix]));
      return pull;
    }
    for (const ch of sub.components) {
      if (child && ch.id !== child) continue;
      pull.set(`${head}/${ch.id}`, mul4(delta, mul4([...c.matrix], [...localOf(c, ch)])));
    }
    return pull;
  };
  const touched = (ref: MateRef) => ref.component === head || ref.component.startsWith(`${head}/`);
  const c0 = start.components.find((x) => x.id === head);
  const constrained = start.mates.some((m) => !m.suppressed && (touched(m.a) || touched(m.b))) || !!(c0?.flexible && c0.assemblyId);
  /**
   * Pose of the assembly for this manipulator position; null if the constraints cannot follow it. The solve
   * starts from the last pose reached (small step at each movement: fast, and no jump to another branch of a
   * mechanism); the target is the manipulator pose, measured from the start of the drag.
   */
  const pose = (): AssemblyDocument | null => {
    if (!constrained) {
      const a = clone(start);
      apply(a);
      if (a.patterns?.length) syncPatterns(a, assemblyDoc);
      return a;
    }
    const a = clone(a0);
    const r = solveRaw(a, pullOf(start));
    // Refused if a constraint breaks (those already failing before the move do not block it).
    if (r.failing.some((id) => !ws.failing.includes(id))) return null;
    for (const u of r.updates) {
      const c = a.components.find((x) => x.id === u.id);
      if (!c) continue;
      c.matrix = u.matrix;
      if (u.flex) c.flex = u.flex;
    }
    return a;
  };
  /** Copies the positions of `src` into `a`. */
  const place = (a: AssemblyDocument, src: AssemblyDocument) => {
    for (const s of src.components) {
      const c = a.components.find((x) => x.id === s.id);
      if (!c) continue;
      if (c.matrix.some((v, i) => v !== s.matrix[i])) c.matrix = [...s.matrix];
      if (JSON.stringify(c.flex) !== JSON.stringify(s.flex)) c.flex = s.flex ? clone(s.flex) : undefined;
    }
  };
  const next = pose();
  if (final) {
    dragBefore = null;
    // Impossible last position: the last pose reached during the drag remains.
    const src = next ?? clone(a0);
    commitAsm((a) => {
      place(a, src);
      if (constrained) solveInto(a);
    }, start);
  } else if (next) {
    setWs("asm", produce((a) => place(a!, next)));
    pushItems();
  } else {
    // The manipulator goes back to the last valid pose.
    pushItems();
  }
}

// --- Operations on occurrences --------------------------------------------------------------

function occurrenceName(a: AssemblyDocument, partId: string): string {
  const base = partDoc(partId)?.name ?? "?";
  const n = a.components.filter((c) => c.partId === partId).length + 1;
  return `${base} <${n}>`;
}

/** Assemblies that can be inserted into the active assembly (without a loop). */
export function insertableAssemblies(): DocEntry[] {
  const self = ws.activeId;
  return ws.entries.filter((e) => e.kind === "assembly" && e.id !== self && !containsAssembly(e.id, self, assemblyDoc));
}

/** Inserts a subassembly (rigid by default). */
export function insertAssembly(id: string): void {
  if (!ws.asm) return;
  const sub = assemblyDoc(id);
  if (!sub) return;
  const refused = linkRefusal({ kind: "component", from: ws.activeId, to: id });
  if (refused) return void setMessage(refused);
  commitAsm((a) => {
    const base = isFirstBody(a);
    const m = [...IDENTITY];
    if (!base) m[12] = a.components.length * 120;
    const k = a.components.filter((c) => c.assemblyId === id).length + 1;
    a.components.push({ id: newId(), name: `${sub.name} <${k}>`, partId: "", assemblyId: id, matrix: m, fixed: base });
  });
  setWs("insertOpen", false);
}

/** Makes a subassembly flexible (its parts follow their internal constraints) or rigid. */
export function setFlexible(id: string, flexible: boolean): void {
  commitAsm((a) => {
    const c = a.components.find((x) => x.id === id);
    if (!c) return;
    c.flexible = flexible;
    if (!flexible) delete c.flex;
    solveInto(a);
  });
}

/**
 * True as long as the assembly has no base part (skeletons do not count): the next inserted element
 * is one, fixed, with its frame coincident with that of the assembly.
 */
function isFirstBody(a: AssemblyDocument): boolean {
  return !a.components.some((c) => !c.skeleton);
}

export function insertPart(partId: string): void {
  if (!ws.asm) return;
  const refused = linkRefusal({ kind: "component", from: ws.activeId, to: partId });
  if (refused) return void setMessage(refused);
  commitAsm((a) => {
    const base = isFirstBody(a);
    const m = [...IDENTITY];
    if (!base) m[12] = a.components.length * 120; // successive occurrences offset in X so they do not overlap
    a.components.push({ id: newId(), name: occurrenceName(a, partId), partId, matrix: m, fixed: base });
  });
  setWs("insertOpen", false);
}

// --- Drag and drop of a document (Documents panel) into an assembly --------------

/** Document being dragged: dataTransfer is not readable during dragover. */
export const [draggedDoc, setDraggedDoc] = createSignal<string | null>(null);

/** True if the document `docId` can be inserted into the assembly `target` (part, or subassembly without a loop). */
export function canDropInto(docId: string | null, target: string = ws.activeId): boolean {
  if (!docId) return false;
  const dst = ws.entries.find((e) => e.id === target);
  const src = ws.entries.find((e) => e.id === docId);
  if (dst?.kind !== "assembly" || !src) return false;
  if (src.kind === "part") return true;
  return src.kind === "assembly" && !containsAssembly(docId, target, assemblyDoc);
}

/** Inserts the dragged document into the assembly `target` (activated if needed). */
export function dropInto(docId: string, target: string = ws.activeId): void {
  if (!canDropInto(docId, target)) return;
  activate(target);
  if (ws.entries.find((e) => e.id === docId)?.kind === "part") insertPart(docId);
  else insertAssembly(docId);
}

export function copySelection(): void {
  const sel = ws.selection;
  if (!ws.asm || sel.length === 0) return;
  const created: string[] = [];
  commitAsm((a) => {
    for (const id of sel) {
      const c = a.components.find((x) => x.id === id);
      if (!c) continue;
      const m = [...c.matrix];
      m[12] = m[12]! + 20;
      m[13] = m[13]! + 20;
      const nid = newId();
      created.push(nid);
      const name = c.assemblyId ? `${assemblyDoc(c.assemblyId)?.name ?? "?"} <${a.components.filter((x) => x.assemblyId === c.assemblyId).length + 1}>` : occurrenceName(a, c.partId);
      const dup: AssemblyComponent = { ...clone(c), id: nid, name, matrix: m, fixed: false };
      delete dup.pattern;
      a.components.push(dup);
    }
  });
  setWs("selection", created);
  pushItems();
}

// --- Clipboard of occurrences (Ctrl+C / Ctrl+X / Ctrl+V, same assembly or another tab) -----

/**
 * Copied occurrences: top-level components and the constraints linking them to each other
 * (constraints to the rest of the assembly or to its reference planes are not carried over).
 * In memory only: the part and subassembly documents stay referenced by their identifier.
 */
interface AsmClipboard {
  from: string;
  components: AssemblyComponent[];
  mates: Mate[];
  /** Cut: the occurrences were removed from their assembly, the first paste keeps their position. */
  cut: boolean;
  /** Pastes already made per assembly (successive offsets). */
  pasted: Record<string, number>;
}

const [asmClip, setAsmClip] = createSignal<AsmClipboard | null>(null);

/** True if occurrences are waiting in the clipboard. */
export const canPasteComponents = (): boolean => !!asmClip()?.components.length;

/** Top-level occurrences of the selection (a part of a subassembly is taken with its occurrence). */
function selectedTop(a: AssemblyDocument): AssemblyComponent[] {
  const ids = new Set(ws.selection.map((k) => k.split("/")[0]!));
  return a.components.filter((c) => ids.has(c.id));
}

/** Copies the selected occurrences into the clipboard. */
export function copyToClipboard(): void {
  const a = ws.asm;
  if (!a) return;
  const comps = selectedTop(a);
  if (!comps.length) return;
  const ids = new Set(comps.map((c) => c.id));
  const inside = (r: MateRef) => ids.has(r.component.split("/")[0]!);
  const mates = a.mates.filter((m) => inside(m.a) && inside(m.b)).map((m) => {
    const { drive: _drive, ...rest } = clone(m);
    return rest as Mate;
  });
  setAsmClip({ from: ws.activeId, components: comps.map((c) => clone(c)), mates, cut: false, pasted: {} });
}

/** Cuts the selected occurrences: copied, then removed with their constraints. */
export function cutToClipboard(): void {
  if (!ws.asm || editBlocked()) return;
  copyToClipboard();
  const clip = asmClip();
  if (!clip) return;
  setAsmClip({ ...clip, cut: true });
  setWs("selection", clip.components.map((c) => c.id));
  deleteSelection();
}

/** Pastes the clipboard occurrences into the active assembly; returns the created identifiers. */
export function pasteFromClipboard(): string[] {
  const clip = asmClip();
  const target = ws.asm;
  if (!clip || !target || editBlocked()) return [];
  const self = ws.activeId;
  // Documents closed since the copy, and subassemblies that would contain the target assembly (loop).
  let loops = 0;
  let refused: string | null = null;
  const comps = clip.components.filter((c) => {
    if (c.assemblyId) {
      if (!assemblyDoc(c.assemblyId)) return false;
      if (containsAssembly(c.assemblyId, self, assemblyDoc)) {
        loops++;
        return false;
      }
    } else if (!partDoc(c.partId)) return false;
    // A cycle a module knows of (project graph: documents not open).
    const r = linkRefusal({ kind: "component", from: self, to: c.assemblyId || c.partId });
    if (r) refused = r;
    return !r;
  });
  if (loops) showDialog(t("asm.paste"), t("asm.pasteLoop"));
  else if (refused) setMessage(refused);
  if (!comps.length) return [];
  // Offset of 20 mm per paste, except the first paste after a cut or into another assembly.
  const done = clip.pasted[self] ?? 0;
  const n = done + (clip.cut || clip.from !== self ? 0 : 1);
  const map = new Map<string, string>();
  const created: string[] = [];
  commitAsm((a) => {
    const groups = new Set(a.groups.map((g) => g.id));
    let base = isFirstBody(a);
    for (const src of comps) {
      const c = clone(src);
      delete c.pattern; // a pasted copy is an ordinary occurrence
      const id = newId();
      map.set(src.id, id);
      created.push(id);
      c.id = id;
      c.matrix = [...c.matrix];
      c.matrix[12] = c.matrix[12]! + 20 * n;
      c.matrix[13] = c.matrix[13]! + 20 * n;
      // Name kept if free (cut, other assembly), otherwise renumbered like an insertion.
      if (a.components.some((x) => x.name === c.name)) {
        c.name = c.assemblyId ? `${assemblyDoc(c.assemblyId)?.name ?? "?"} <${a.components.filter((x) => x.assemblyId === c.assemblyId).length + 1}>` : occurrenceName(a, c.partId);
      }
      if (c.group && !groups.has(c.group)) delete c.group;
      // Empty assembly: the first pasted body becomes its fixed base, as with an insertion.
      if (c.skeleton) c.fixed = true;
      else if (base) {
        c.fixed = true;
        base = false;
      } else if (!clip.cut || clip.from !== self) c.fixed = false;
      a.components.push(c);
    }
    const remap = (r: MateRef): MateRef => {
      const [top, ...rest] = r.component.split("/");
      return { ...r, component: [map.get(top!)!, ...rest].join("/") };
    };
    for (const m of clip.mates) {
      if (!map.has(m.a.component.split("/")[0]!) || !map.has(m.b.component.split("/")[0]!)) continue;
      a.mates.push({ ...clone(m), id: newId(), a: remap(m.a), b: remap(m.b) });
    }
  });
  setAsmClip({ ...clip, pasted: { ...clip.pasted, [self]: done + 1 } });
  setWs("selection", created);
  pushItems();
  return created;
}

export function deleteSelection(): void {
  // Only top-level occurrences are deleted (a part of a subassembly belongs to it).
  const sel = new Set(ws.selection.filter((k) => !k.includes("/")));
  if (!ws.asm || sel.size === 0) return;
  const gone = (ref: MateRef) => sel.has(ref.component.split("/")[0]!);
  commitAsm((a) => {
    // Pattern copy: skipped by its pattern (it would be recreated otherwise); seed: removed from its patterns.
    for (const c of a.components) {
      if (!sel.has(c.id) || !c.pattern) continue;
      const p = a.patterns?.find((x) => x.id === c.pattern!.id);
      if (p && !(p.skip ?? []).includes(c.pattern.index)) p.skip = [...(p.skip ?? []), c.pattern.index];
    }
    if (a.patterns) {
      for (const p of a.patterns) p.seeds = p.seeds.filter((id) => !sel.has(id));
      a.patterns = a.patterns.filter((p) => p.seeds.length > 0);
      if (!a.patterns.length) delete a.patterns;
    }
    a.components = a.components.filter((c) => !sel.has(c.id));
    a.mates = a.mates.filter((m) => !gone(m.a) && !gone(m.b));
  });
  setWs("selection", []);
}

/** Some occurrence of the active assembly is hidden. */
export const hasHiddenComponents = (): boolean => !!ws.asm?.components.some((c) => c.hidden);

/** "Show all" (menu of the assembly root): every hidden occurrence shown again, in one undoable step. */
export function showAllComponents(): void {
  if (!hasHiddenComponents()) return;
  commitAsm((a) => {
    for (const c of a.components) if (c.hidden) delete c.hidden;
  });
}

// --- Assembly configurations (variants, build states) -------------------------------------------

/** Switches the active configuration of the assembly (the current one keeps what was changed), then solves. */
export function activateAsmConfiguration(id: string): void {
  if (!ws.asm || ws.asm.activeConfiguration === id) return;
  commitAsm((a) => {
    if (activateConfiguration(a, id)) solveInto(a);
  });
}

/**
 * New configuration, copy of the current state, made active. The first one also records the state of the assembly
 * as it was in a « Default » configuration, so that it can be found again.
 */
export function newAsmConfiguration(name?: string): string | null {
  if (!ws.asm) return null;
  const id = newId();
  commitAsm((a) => {
    const list = (a.configurations ??= []);
    if (!list.length) {
      const base = newId();
      list.push(captureConfiguration(a, { id: base, name: t("asm.cfg.default") }));
      a.activeConfiguration = base;
    }
    syncActiveConfiguration(a);
    list.push(captureConfiguration(a, { id, name: name?.trim() || `${t("asm.cfg.name")} ${list.length + 1}` }));
    a.activeConfiguration = id;
  });
  return id;
}

export function renameAsmConfiguration(id: string, name: string): void {
  const n = name.trim();
  if (!n) return;
  commitAsm((a) => {
    const c = a.configurations?.find((x) => x.id === id);
    if (c) c.name = n;
  });
}

/** Deletes a configuration; the active one deleted, the next one is applied (none left: the assembly stays as is). */
export function deleteAsmConfiguration(id: string): void {
  commitAsm((a) => {
    const list = a.configurations ?? [];
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return;
    list.splice(i, 1);
    if (a.activeConfiguration === id) {
      delete a.activeConfiguration;
      const next = list[Math.min(i, list.length - 1)];
      if (next) {
        applyConfiguration(a, next);
        solveInto(a);
      }
    }
    if (!list.length) delete a.configurations;
  });
}

/** Suppresses (or unsuppresses) top-level occurrences: out of the solve, the display, the BOM and the drawings. */
export function setComponentsSuppressed(ids: readonly string[], on: boolean): void {
  commitAsm((a) => {
    for (const c of a.components) {
      if (!ids.includes(c.id) || c.pattern) continue;
      if (on) c.suppressed = true;
      else delete c.suppressed;
    }
    copiesFollowSeeds(a);
    solveInto(a);
  });
}

export function updateComponent(id: string, patch: Partial<AssemblyComponent>): void {
  commitAsm((a) => {
    const c = a.components.find((x) => x.id === id);
    if (c) Object.assign(c, patch);
  });
}

/** Color of top-level occurrences (null: back to the part's color); one history entry. */
export function setOccurrenceColor(ids: readonly string[], color: string | null): void {
  if (!ws.asm?.components.some((c) => ids.includes(c.id) && (c.color ?? null) !== color)) return;
  commitAsm((a) => {
    for (const c of a.components) {
      if (!ids.includes(c.id)) continue;
      if (color) c.color = color;
      else delete c.color;
    }
  });
}

/**
 * Opacity of top-level occurrences (fraction, see `normOpacity`; null: back to the part's opacity); one history entry,
 * none if nothing changes (the slider sends the same value while it is dragged).
 */
export function setOccurrenceOpacity(ids: readonly string[], opacity: number | null): void {
  if (!ws.asm || !applyOccurrenceOpacity(ws.asm, ids, opacity, true)) return;
  commitAsm((a) => void applyOccurrenceOpacity(a, ids, opacity));
}

export function groupSelection(): void {
  const sel = ws.selection;
  if (!ws.asm || sel.length === 0) return;
  commitAsm((a) => {
    const gid = newId();
    a.groups.push({ id: gid, name: `${t("asm.group")} ${a.groups.length + 1}` });
    for (const c of a.components) if (sel.includes(c.id)) c.group = gid;
  });
}

export function renameGroup(id: string, name: string): void {
  commitAsm((a) => {
    const g = a.groups.find((x) => x.id === id);
    if (g && name.trim()) g.name = name.trim();
  });
}

export function ungroup(id: string): void {
  commitAsm((a) => {
    a.groups = a.groups.filter((g) => g.id !== id);
    for (const c of a.components) if (c.group === id) delete c.group;
  });
}

/** Reference planes of the assembly (display only: no history). */
export function toggleAssemblyPlane(p: "XY" | "XZ" | "YZ"): void {
  if (!ws.asm) return;
  setWs("asm", "display", (d) => ({ ...d, planes: { ...d?.planes, [p]: !d?.planes?.[p] } }));
}

export function renameAssembly(name: string): void {
  if (!name.trim() || !ws.asm) return;
  commitAsm((a) => void (a.name = name.trim()));
  setWs("entries", (e) => e.id === ws.activeId, "name", name.trim());
}

/** In-context editing: opens the part of an occurrence; a banner allows returning to the assembly. */
export function editPartInContext(componentId: string): void {
  const c = componentAt(componentId);
  if (!c) return;
  const back = ws.activeId;
  activate(c.assemblyId ?? c.partId);
  setWs("returnTo", back);
}

export function returnToAssembly(): void {
  const back = ws.returnTo;
  setWs({ returnTo: null, inPlace: null });
  if (back) activate(back);
}

/**
 * Edit in place: the part opens in its tab, the other parts of the assembly are shown there
 * as ghosts at their relative position; their faces and edges can serve as references (linked).
 */
export function editInPlace(path: string): void {
  const c = componentAt(path);
  if (!ws.asm || !c || c.assemblyId || !c.partId) return;
  const asmId = ws.activeId;
  editPartInContext(path);
  setWs("inPlace", { asmId, path, partId: c.partId });
}

/** Matrix of an occurrence (path) in the frame of an open assembly. */
export function occurrenceMatrix(asmId: string, path: string): number[] | null {
  const a = assemblyDoc(asmId);
  return a ? pathMatrix(a, path.split("/"), assemblyDoc) : null;
}

const [ghostRev, setGhostRev] = createSignal(0);

/** Mesh of an open part, computed when needed; `onReady` when a newly computed mesh arrives. */
export function meshOf(partId: string, onReady?: () => void): MeshPayload | null {
  const doc = partDoc(partId);
  const entry = meshes.get(partId);
  if (doc && (!entry || entry.stale)) ensurePartMesh(partId, doc, () => onReady?.());
  return meshes.get(partId)?.mesh ?? null;
}

/**
 * Ghosts of the edit in place: visible parts of the context assembly (except the edited occurrence),
 * placed in the frame of the edited part. Reactive (meshes computed on demand). The bodies of a skeleton are
 * there too, drawn as in the assembly (`display`: translucent or wireframe; hidden: left out), to sketch against them.
 */
export function inPlaceGhosts(): { key: string; partId: string; mesh: MeshPayload; matrix: number[]; display?: "ghost" | "wire" }[] {
  void ghostRev();
  const ctx = ws.inPlace;
  const a = ctx ? assemblyDoc(ctx.asmId) : undefined;
  const own = ctx ? occurrenceMatrix(ctx.asmId, ctx.path) : null;
  if (!ctx || !a || !own) return [];
  const inv = invRigid(own);
  return asmLeaves(a).flatMap((l) => {
    // Other occurrences of the same part are excluded: a sketch linked to its own part would be modified endlessly.
    if (l.key === ctx.path || l.partId === ctx.partId || l.hidden || l.skeletonDisplay === "hidden") return [];
    const mesh = meshOf(l.partId, () => setGhostRev((n) => n + 1));
    const display = l.skeletonDisplay === "wire" ? "wire" : l.skeleton ? "ghost" : undefined;
    return mesh ? [{ key: l.key, partId: l.partId, mesh, matrix: mul4(inv, l.matrix), ...(display ? { display } : {}) }] : [];
  });
}

// --- Replacing an occurrence ----------------------------------------------------------------

/** Replacements waiting for the mesh of the new part: constraints to re-attach. */
let pendingRemaps: { asmId: string; component: string; partId: string; oldMesh: MeshPayload | null }[] = [];

/** Marks one side of a constraint as not found; true if the constraint has just become so. */
function markLost(m: Mate, side: "a" | "b"): boolean {
  const was = !!m.unresolved;
  m.unresolved = m.unresolved && m.unresolved !== side ? "ab" : side;
  return !was;
}

/** The element on this side is found again: the constraint is no longer flagged on this side; true if something changed. */
function markFound(m: Mate, side: "a" | "b"): boolean {
  if (!m.unresolved || (m.unresolved !== side && m.unresolved !== "ab")) return false;
  if (m.unresolved === "ab") m.unresolved = side === "a" ? "b" : "a";
  else delete m.unresolved;
  return true;
}

/**
 * Replaces top-level occurrences with another part (or a subassembly), keeping their position,
 * fixed state and group. The constraints are kept, then re-attached to the matching elements
 * of the new part; those that cannot be found are flagged (to be selected again).
 */
export function replaceComponent(ids: string[], target: { partId: string } | { assemblyId: string }): void {
  const a0 = ws.asm;
  if (!a0) return;
  const comps = a0.components.filter((c) => ids.includes(c.id) && (c.partId !== ("partId" in target ? target.partId : "") || c.assemblyId !== ("assemblyId" in target ? target.assemblyId : undefined)));
  // Same document (missing file found under another name): nothing to replace, only to display.
  if (!comps.length) return refreshAssembly();
  const toPart = "partId" in target ? target.partId : null;
  const toAsm = "assemblyId" in target ? target.assemblyId : null;
  if (toAsm && containsAssembly(toAsm, ws.activeId, assemblyDoc)) return setMessage(t("asm.replaceLoop"));
  const old = new Map(comps.map((c) => [c.id, c.partId ? (meshes.get(c.partId)?.mesh ?? null) : null]));
  const order = [...old.keys()];
  let lost = 0;
  commitAsm((a) => {
    for (const c of a.components) {
      if (!old.has(c.id)) continue;
      const rank = order.indexOf(c.id) + 1;
      if (toPart) {
        c.name = `${partDoc(toPart)?.name ?? "?"} <${a.components.filter((x) => x.partId === toPart && !old.has(x.id)).length + rank}>`;
        c.partId = toPart;
        delete c.assemblyId;
        delete c.flexible;
        delete c.flex;
      } else if (toAsm) {
        c.name = `${assemblyDoc(toAsm)?.name ?? "?"} <${a.components.filter((x) => x.assemblyId === toAsm && !old.has(x.id)).length + rank}>`;
        c.partId = "";
        c.assemblyId = toAsm;
        delete c.flex;
      }
      delete c.skeleton;
    }
    // References that cannot be re-attached: part of a subassembly, or replacement by a subassembly.
    for (const m of a.mates) {
      for (const side of ["a", "b"] as const) {
        const ref = m[side];
        if (ref.datum || !old.has(ref.component.split("/")[0]!)) continue;
        if ((ref.component.includes("/") || toAsm) && markLost(m, side)) lost++;
      }
    }
    if (lost) solveInto(a);
  });
  if (toPart) pendingRemaps.push(...comps.map((c) => ({ asmId: ws.activeId, component: c.id, partId: toPart, oldMesh: old.get(c.id) ?? null })));
  if (lost) setMessage(t("asm.matesLost").replace("{n}", String(lost)));
  applyRemaps();
}

/** Re-attaches the constraints of the replaced occurrences whose new part mesh is ready. */
function applyRemaps(): void {
  const ready = pendingRemaps.filter((r) => r.asmId === ws.activeId && meshes.get(r.partId)?.mesh && !meshes.get(r.partId)?.stale);
  if (!ready.length || !ws.asm) return;
  pendingRemaps = pendingRemaps.filter((r) => !ready.includes(r));
  let lost = 0;
  setWs(
    "asm",
    produce((a) => {
      for (const r of ready) {
        const mesh = meshes.get(r.partId)!.mesh!;
        if (!a!.components.some((c) => c.id === r.component && c.partId === r.partId)) continue;
        for (const m of a!.mates) {
          for (const side of ["a", "b"] as const) {
            const ref = m[side];
            // Sketch reference (skeleton, part plane): recomputed at solve time.
            if (ref.component !== r.component || ref.datum || ref.sketchRef) continue;
            const hit = remapMateRef({ kind: ref.kind, p: [...ref.p], d: [...ref.d], topo: ref.topo }, r.oldMesh, mesh);
            if (hit) {
              ref.p = hit.p;
              ref.d = hit.d;
              if (hit.topo) ref.topo = hit.topo;
              else delete ref.topo;
              markFound(m, side);
            } else if (markLost(m, side)) lost++;
          }
        }
      }
      solveInto(a!);
    }),
  );
  pushItems();
  if (lost) setMessage(t("asm.matesLost").replace("{n}", String(lost)));
}

/**
 * Constraints whose elements are named (cad-core kernel) on a recomputed part: their geometry follows the element,
 * or they are flagged if it has disappeared. No history entry (consequence of the part), like the sketch references.
 */
function followNamedMates(partId: string, mesh: MeshPayload): void {
  const a = ws.asm;
  if (!a) return;
  const keys = new Set(asmLeaves(a).filter((l) => l.partId === partId).map((l) => l.key));
  const moved = (ref: MateRef, hit: { p: number[]; d: number[] }) => [...ref.p, ...ref.d].some((v, i) => Math.abs(v - [...hit.p, ...hit.d][i]!) > 1e-9);
  const touched = a.mates.some((m) => [m.a, m.b].some((ref) => ref.topo && keys.has(ref.component) && !ref.datum && !ref.sketchRef));
  if (!touched) return;
  let changed = false;
  let lost = 0;
  const next = clone(a);
  for (const m of next.mates) {
    for (const side of ["a", "b"] as const) {
      const ref = m[side];
      if (!ref.topo || !keys.has(ref.component) || ref.datum || ref.sketchRef) continue;
      const hit = resolveNamed({ kind: ref.kind, p: [...ref.p], d: [...ref.d], topo: ref.topo }, mesh);
      if (hit === undefined) continue;
      if (hit === null) {
        if (markLost(m, side)) {
          lost++;
          changed = true;
        }
        continue;
      }
      if (markFound(m, side)) changed = true;
      if (moved(ref, hit)) {
        ref.p = hit.p;
        ref.d = hit.d;
        changed = true;
      }
    }
  }
  if (!changed) return;
  setWs("asm", reconcile(next));
  setWs("asm", produce((x) => solveInto(x!)));
  pushItems();
  if (lost) setMessage(t("asm.matesLost").replace("{n}", String(lost)));
}

/**
 * Constraint flagged after a replacement: it is removed and its creation resumes, the element that remains valid
 * already selected; the user selects the new element.
 */
/** Opens the edit panel of a constraint (null: closes it); a constraint being created is abandoned. */
export function editMate(id: string | null): void {
  setWs({ mateEdit: id, ...(id ? { mateDraft: null, insertOpen: false } : {}) });
}

/**
 * Edit panel: element `side` of the constraint is designated again. The constraint stays in place until the new
 * element is picked (it is then replaced, at the same place in the list); cancelling leaves it unchanged.
 */
export function redesignMateSide(id: string, side: "a" | "b"): void {
  const m = ws.asm?.mates.find((x) => x.id === id);
  if (!m) return;
  const keep = side === "a" ? m.b : m.a;
  setWs({
    mateEdit: null,
    mateDraft: { type: m.type, value: m.value ?? "", flip: !!m.flip, lockRotation: !!m.lockRotation, a: clone(keep), mark: null, replace: id },
    gizmo: "none",
    selection: [],
  });
  updateGizmo();
  setMessage(t("mate.redesignSideHint"));
}

export function redesignMate(id: string): void {
  const m = ws.asm?.mates.find((x) => x.id === id);
  if (!m) return;
  const keep = m.unresolved === "a" ? m.b : m.unresolved === "b" ? m.a : null;
  const draft = { type: m.type, value: m.value ?? "", flip: !!m.flip, lockRotation: !!m.lockRotation };
  commitAsm((a) => {
    a.mates = a.mates.filter((x) => x.id !== id);
    solveInto(a);
  });
  setWs({ mateDraft: { ...draft, a: keep ? clone(keep) : null, mark: null }, gizmo: "none", selection: [] });
  updateGizmo();
  setMessage(t("asm.redesignHint"));
}

/** Configuration `index` of a part's family: document opened (or created) with this configuration active. */
export async function familyMember(partId: string, index: number): Promise<string | null> {
  const doc = partDoc(partId);
  const row = doc?.family?.rows[index];
  if (!doc?.family || !row) return null;
  if (doc.family.active === index) return partId;
  const source = (doc as PartDocument & { source?: { version?: string } }).source;
  const origin = doc.familyOrigin ?? source?.version ?? doc.id ?? partId;
  // The original part, if it is open with this configuration active.
  const base = partDoc(origin);
  if (base?.family?.active === index) return origin;
  const id = await stableId(origin, row.name);
  if (ws.entries.some((e) => e.id === id)) return id;
  const member = clone(doc);
  member.id = id;
  member.family!.active = index;
  member.familyOrigin = origin;
  const baseName = base?.name ?? (doc.familyOrigin ? doc.name.replace(/ - [^-]*$/, "") : doc.name);
  member.name = `${baseName} - ${row.name}`;
  registerPart(member);
  return id;
}

// --- Interferences ---------------------------------------------------------------------------------

/** Interferences between the visible parts of an assembly (by default the active one; or a pose of the Motion workbench). */
export function interferencesOf(a: AssemblyDocument): ReturnType<typeof computeInterferences> {
  const placed = asmLeaves(a)
    .filter((l) => !l.hidden && !l.skeleton)
    .flatMap((l) => {
      const d = partDoc(l.partId);
      return d ? [{ key: l.key, doc: JSON.parse(JSON.stringify(unwrap(d))) as PartDocument, matrix: [...l.matrix] }] : [];
    });
  return computeInterferences(placed);
}

export async function checkInterferences(): Promise<void> {
  const a = ws.asm;
  if (!a) return;
  setMessage(t("interf.running"));
  try {
    const r = await interferencesOf(a);
    setWs("interferences", r);
    setMessage(r.length === 0 ? t("interf.none") : `${r.length} ${t("interf.found")}`);
  } catch (e) {
    setMessage((e as Error).message);
  }
}

// --- Bill of materials ---------------------------------------------------------------------------------

export interface BomRow {
  item: number;
  partId: string;
  reference: string;
  designation: string;
  material: string;
  quantity: number;
  /** Unit mass (kg), if the material is known. */
  mass: number | null;
}

/** Configuration whose bill of materials is shown (BOM dialog); null: the active state of the assembly. */
let bomConfiguration: string | null = null;
export function setBomConfiguration(id: string | null): void {
  bomConfiguration = id;
}

export function bom(cfg: string | null = bomConfiguration): BomRow[] {
  const a = ws.asm;
  // Another configuration: BOM of a copy of the assembly in that configuration, without switching.
  if (a && cfg && cfg !== a.activeConfiguration && a.configurations?.some((c) => c.id === cfg)) return bomOf(documentInConfiguration(unwrap(a), cfg));
  return bomOf(a);
}

/** Bill of materials of an assembly (subassemblies expanded, skeletons excluded). */
export function bomOf(a: AssemblyDocument | null | undefined): BomRow[] {
  if (!a) return [];
  const counts = new Map<string, number>();
  for (const l of asmLeaves(a)) if (!l.skeleton) counts.set(l.partId, (counts.get(l.partId) ?? 0) + 1);
  return [...counts].map(([partId, quantity], i) => {
    const d = partDoc(partId);
    const vol = ws.masses[partId]?.volume;
    const density = d?.material?.density;
    return {
      item: i + 1,
      partId,
      reference: d?.properties?.reference || d?.name || "?",
      designation: d?.properties?.designation ?? "",
      material: d?.material?.name ?? "",
      quantity,
      mass: vol !== undefined && density ? (vol / 1000) * density / 1000 : null,
    };
  });
}

export function bomTable(cfg: string | null = bomConfiguration): string[][] {
  return [
    [t("bom.item"), t("doc.reference"), t("doc.designation"), t("doc.material"), t("bom.qty"), t("bom.mass")],
    ...bom(cfg).map((r) => [String(r.item), r.reference, r.designation, r.material, String(r.quantity), r.mass === null ? "" : String(Math.round(r.mass * 1000) / 1000)]),
  ];
}

export async function exportBomCsv(): Promise<void> {
  const csv = bomTable()
    .map((row) => row.map((c) => (/[;"\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(";"))
    .join("\r\n");
  try {
    // UTF-8 BOM: Excel displays accented characters correctly.
    await saveBlob(strToU8("﻿" + csv), `${ws.asm?.name ?? "assemblage"}-nomenclature.csv`, "text/csv", ".csv");
  } catch {
    /* cancelled */
  }
}

// --- Assembly files (.vasm: the assembly and all its parts) ------------------------------

/** Saves the active assembly with its parts; false if the user cancelled. */
export function saveAssembly(): Promise<boolean> {
  return ws.asm ? saveDoc(ws.activeId) : Promise.resolve(false);
}

/**
 * A document referenced by an assembly has been found under another identifier (file replaced, copy):
 * the occurrences that designated it now designate the new one.
 */
export function remapAssemblyRef(asmId: string, from: string, to: string): void {
  const fix = (a: AssemblyDocument) => {
    for (const c of a.components) {
      if (c.assemblyId === from) c.assemblyId = to;
      else if (!c.assemblyId && c.partId === from) c.partId = to;
    }
  };
  if (activeKind() === "assembly" && ws.activeId === asmId && ws.asm) setWs("asm", produce((a) => fix(a!)));
  else {
    const a = assemblies.get(asmId);
    if (a) fix(a);
  }
}

/** Subassemblies used (at all levels). */
function subAssemblies(a: AssemblyDocument, out = new Set<string>(), depth = 0): Set<string> {
  for (const c of a.components) {
    if (!c.assemblyId || out.has(c.assemblyId) || depth > 16) continue;
    out.add(c.assemblyId);
    const sub = assemblyDoc(c.assemblyId);
    if (sub) subAssemblies(sub, out, depth + 1);
  }
  return out;
}

/**
 * Opens an assembly and its documents (.vasm archive, catalog machine): the parts and subassemblies
 * not yet open are added, without a tab. `fresh`: the assembly is opened as a new document even if
 * an assembly with the same identifier is already open (two variants of the same catalog machine).
 * `activate: false`: the assembly is only added to the documents (machine of a CAM program).
 */
export function openAssemblyBundle(b: AssemblyBundle, opts: { fresh?: boolean; activate?: boolean } = {}): string {
  for (const doc of b.parts) {
    if (!doc.id || ws.entries.some((e) => e.id === doc.id)) continue;
    parts.set(doc.id, { doc, past: [], future: [] });
    addEntry({ id: doc.id, kind: "part", name: doc.name, background: true });
  }
  for (const sub of b.assemblies) {
    if (!sub.id || ws.entries.some((e) => e.id === sub.id)) continue;
    assemblies.set(sub.id, sub);
    addEntry({ id: sub.id, kind: "assembly", name: sub.name, background: true });
  }
  const open = ws.entries.some((e) => e.id === b.assembly.id);
  const asm = open && opts.fresh ? { ...b.assembly, id: newId() } : b.assembly;
  if (!ws.entries.some((e) => e.id === asm.id)) {
    assemblies.set(asm.id, asm);
    addEntry({ id: asm.id, kind: "assembly", name: asm.name });
  }
  if (opts.activate !== false) activate(asm.id);
  return asm.id;
}

/** Assembly (active by default) with its parts and subassemblies, as plain copies (saving, publishing). */
export function assemblyBundle(a: AssemblyDocument | null = ws.asm): AssemblyBundle {
  if (!a) throw new Error("Aucun assemblage actif");
  const parts = [...new Set(asmLeaves(a).map((l) => l.partId))].map((id) => partDoc(id)).filter((d): d is PartDocument => !!d);
  const subs = [...subAssemblies(a)].map((id) => assemblyDoc(id)).filter((d): d is AssemblyDocument => !!d);
  return { assembly: clone(a), parts: parts.map(clone), assemblies: subs.map(clone) };
}

/**
 * What "Publier le projet" publishes: the active assembly, or, if the active document is a part, the part alone
 * in an assembly wrapper (`partWrapper`) that opening unwraps.
 */
export function projectBundle(): AssemblyBundle {
  if (activeKind() !== "part") return assemblyBundle();
  const part = { ...clone(state.doc), id: ws.activeId };
  const wrapper: AssemblyDocument = {
    ...createAssemblyDocument(part.name),
    partWrapper: true,
    components: [{ id: newId(), name: part.name, partId: part.id, matrix: [...IDENTITY], fixed: true }],
  };
  return { assembly: wrapper, parts: [part], assemblies: [] };
}

/** Adds a part to the open documents without activating it (parts embedded in an assembly or a drawing). */
export function registerPart(doc: PartDocument): void {
  if (!doc.id || ws.entries.some((e) => e.id === doc.id)) return;
  parts.set(doc.id, { doc, past: [], future: [] });
  addEntry({ id: doc.id, kind: "part", name: doc.name });
}

/** Adds an assembly to the open documents without a tab (sub-assembly created from the active assembly). */
export function registerAssembly(a: AssemblyDocument): void {
  if (ws.entries.some((e) => e.id === a.id)) return;
  assemblies.set(a.id, a);
  addEntry({ id: a.id, kind: "assembly", name: a.name, background: true });
}

/** Assembly document by identifier (active or archived). */
export function assemblyDoc(id: string): AssemblyDocument | undefined {
  if (activeKind() === "assembly" && ws.activeId === id && ws.asm) return ws.asm;
  return assemblies.get(id);
}

/**
 * Part occurrences of an assembly, subassemblies expanded (composed matrices).
 * `key`: path of the occurrences ("subassembly/occurrence").
 */
export function flattenAssembly(id: string): { key: string; partId: string; matrix: number[]; name: string }[] | null {
  const a = assemblyDoc(id);
  if (!a) return null;
  return a.components
    .flatMap((c) => leavesOf(c, assemblyDoc))
    .filter((l) => !l.hidden && !l.skeleton)
    .map((l) => ({ key: l.key, partId: l.partId, matrix: l.matrix, name: l.name }));
}

/** Product of 4×4 column-major matrices (a × b). */
export function mul4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/** Opens a part in a new document tab (or activates the one already open). */
export function openPartDocument(doc: PartDocument): void {
  activate(addPartDocument(doc));
}

/** Registers a part among the open documents without activating it; returns its identifier. */
export function addPartDocument(doc: PartDocument): string {
  if (!doc.id) doc.id = newId();
  if (!ws.entries.some((e) => e.id === doc.id)) {
    parts.set(doc.id, { doc, past: [], future: [] });
    addEntry({ id: doc.id, kind: "part", name: doc.name });
  }
  return doc.id;
}

/** Is the document referenced by an assembly, a drawing or a module document? */
function isUsed(id: string): boolean {
  const all = [...assemblies.values(), ...(ws.asm ? [ws.asm] : [])];
  // An assembly that does not load the document (partial loading) does not hold it.
  return all.some((a) => !isUnloadedIn(a.id ?? "", id) && a.components.some((c) => c.partId === id || c.assemblyId === id)) || docKinds().some((k) => k.usesDoc(id));
}

/** Releases the documents opened for an assembly that nothing loads any more (after Unload). */
export function releaseUnusedDocuments(): void {
  releaseBackground();
}

/** Closes a document; if it has been modified, first offers to save it. */
export async function closeDocument(id: string): Promise<void> {
  const e = ws.entries.find((x) => x.id === id);
  if (!e) return;
  // Used by an open assembly (or drawing…): only its tab closes, the document stays loaded for it. Its changes
  // are kept and saved with the assembly; it gets its tab back if nothing uses it any more while still modified.
  if (isUsed(id)) return hideUsedTab(id);
  if (isDirty(id)) {
    activate(id); // the user sees the document in question
    const choice = await ask(
      t("ws.unsavedTitle"),
      t("ws.unsavedText").replace("{name}", e.name),
      [
        { id: "save", label: t("ws.save"), primary: true },
        { id: "discard", label: t("ws.discard") },
        { id: "cancel", label: t("ws.cancel") },
      ],
      "cancel",
    );
    if (choice === "cancel") return;
    if (choice === "save" && (ws.activeId !== id || !(await saveActive()))) return;
    if (!ws.entries.some((x) => x.id === id)) return;
  }
  // Last document: a blank part replaces it (the workspace is never empty).
  const others = ws.entries.filter((x) => x.id !== id && !x.background);
  if (!others.length) newPart();
  else if (ws.activeId === id) activate(others[0]!.id);
  dropDocument(e);
  releaseBackground();
}

/** Closes the tab of a document an open assembly uses: it stays loaded without a tab. */
function hideUsedTab(id: string): void {
  const others = ws.entries.filter((x) => x.id !== id && !x.background);
  if (!others.length) newPart();
  // Back to an open assembly first (the one that uses it, most often).
  else if (ws.activeId === id) activate((others.find((x) => x.kind === "assembly") ?? others[0]!).id);
  hideTab(id);
}

/**
 * Closes a document without any question (AI tools: the caller saved it first or chose to drop its changes). Refused
 * ("used") while an open assembly, drawing or module document uses it.
 */
export function closeDocumentNow(id: string): "closed" | "used" | "unknown" {
  const e = ws.entries.find((x) => x.id === id);
  if (!e) return "unknown";
  if (isUsed(id)) return "used";
  const others = ws.entries.filter((x) => x.id !== id && !x.background);
  if (!others.length) newPart();
  else if (ws.activeId === id) activate(others[0]!.id);
  dropDocument(e);
  releaseBackground();
  return "closed";
}

/**
 * Before the window closes: each modified document gets the same question as when its tab is closed (save,
 * don't save, cancel). Assemblies come first: saving one also saves its modified parts. False = stay open.
 */
export async function confirmCloseAll(): Promise<boolean> {
  const skipped = new Set<string>();
  const next = () => {
    const dirty = ws.entries.filter((e) => !skipped.has(e.id) && isDirty(e.id));
    return dirty.find((e) => e.kind === "assembly") ?? dirty.find((e) => e.kind !== "part") ?? dirty[0];
  };
  for (let e = next(); e; e = next()) {
    activate(e.id);
    const choice = await ask(
      t("ws.unsavedTitle"),
      t("ws.unsavedText").replace("{name}", e.name),
      [
        { id: "save", label: t("ws.save"), primary: true },
        { id: "discard", label: t("ws.discard") },
        { id: "cancel", label: t("ws.cancel") },
      ],
      "cancel",
    );
    if (choice === "cancel") return false;
    if (choice === "discard") skipped.add(e.id);
    else if (ws.activeId !== e.id || !(await saveActive())) return false;
  }
  return true;
}

/** Forgets a closed document. */
function dropDocument({ id, kind }: DocEntry): void {
  parts.delete(id);
  assemblies.delete(id);
  asmHistory.delete(id);
  for (const k of docKinds()) k.forget(id);
  meshes.delete(id);
  savedJson.delete(id);
  forgetCheckpoints(id);
  forgetDocFile(id);
  clearMissing(id);
  removeUnloaded(id);
  if (ws.previews[id]) setWs("previews", produce((x) => void delete x[id]));
  if (kind === "part") {
    forgetKernelDoc(id);
    forgetMeshCache(id);
    unmarkLight(id);
  }
  setWs("entries", (list) => list.filter((x) => x.id !== id));
}

/**
 * Closes, without a question, documents opened only to be read (new template from a file): unmodified ones lose
 * their tab, then are released with the parts they alone used. A modified one keeps its tab.
 */
export function discardDocuments(ids: string[]): void {
  for (const id of ids) if (!isDirty(id)) setWs("entries", (e) => e.id === id, "background", true);
  const active = ws.entries.find((e) => e.id === ws.activeId);
  if (active?.background) {
    const other = ws.entries.find((e) => !e.background);
    if (other) activate(other.id);
    else newPart();
  }
  releaseBackground();
}

/** Closes the documents without a tab that nothing uses anymore; a modified one gets its tab back. */
function releaseBackground(): void {
  for (let again = true; again; ) {
    again = false;
    for (const e of ws.entries.filter((x) => x.background && !isUsed(x.id))) {
      if (isDirty(e.id)) setWs("entries", (x) => x.id === e.id, "background", false);
      else {
        dropDocument(e);
        again = true; // a closed subassembly releases its parts
      }
    }
  }
}

// --- Checkpoints (numbered and commented versions, see checkpoints.ts) ---------------------------

/** Document of a checkpoint: the part, or the assembly and each of its documents. */
export interface CheckpointItem {
  id: string;
  kind: "part" | "assembly";
  name: string;
  /** Differs from the current version (always true for a document that is no longer open). */
  changed: boolean;
  /** Open in the workspace (otherwise it will be reopened from the checkpoint). */
  open: boolean;
  /** The versioned document itself (first of the list). */
  root: boolean;
}

const isOpen = (id: string) => ws.entries.some((e) => e.id === id);

/** Replaces the whole content of an object (store or archived document) with that of another. */
function replaceContent<T extends object>(target: T, src: T): void {
  for (const k of Object.keys(target)) delete (target as Record<string, unknown>)[k];
  Object.assign(target, clone(src));
}

/**
 * The file of an open part or assembly has been rewritten elsewhere (another window): its content is replaced
 * in place (undoable, identifier kept) and recorded as saved. The assemblies that use it are refreshed.
 */
export function replaceFromFile(id: string, doc: PartDocument | AssemblyDocument): void {
  const kind = ws.entries.find((e) => e.id === id)?.kind;
  if (kind === "part") {
    const d = { ...(doc as PartDocument), id };
    if (activeKind() === "part" && state.doc.id === id) restoreDoc(d);
    else updatePartDoc(id, (x) => replaceContent(x, d));
  } else if (kind === "assembly") {
    const a = { ...(doc as AssemblyDocument), id };
    if (activeKind() === "assembly" && ws.activeId === id && ws.asm) commitAsm((x) => replaceContent(x, a));
    else {
      replaceAssemblyDoc(id, a);
      setWs("partRev", (r) => r + 1);
      refreshAssembly();
    }
  } else return;
  setWs("entries", (e) => e.id === id, "name", doc.name);
  markSaved([id]);
}

/** Creates a checkpoint of the document (part, or assembly with its documents). */
export function createCheckpoint(id: string, comment: string): Checkpoint | undefined {
  const kind = kindOf(id);
  const doc = kind === "part" ? partDoc(id) : kind === "assembly" ? assemblyDoc(id) : undefined;
  if (!doc) return;
  const snap = kind === "part" ? clone(doc as PartDocument) : assemblyBundle(doc as AssemblyDocument);
  const c = addCheckpoint(id, snap, comment.trim(), doc.properties?.author || undefined);
  setMessage(t("ckpt.created").replace("{n}", String(c.number)));
  return c;
}

/** Documents of a checkpoint, compared with their current state. */
export function checkpointItems(id: string, n: number): CheckpointItem[] {
  const snap = snapshotOf(id, n);
  if (!snap) return [];
  const item = (doc: PartDocument | AssemblyDocument, kind: "part" | "assembly", root = false): CheckpointItem => {
    const cur = kind === "part" ? partDoc(doc.id!) : assemblyDoc(doc.id!);
    return { id: doc.id!, kind, name: doc.name, changed: !cur || canonical(cur) !== canonical(doc), open: !!cur, root };
  };
  if ("format" in snap) return [item(snap, "part", true)];
  return [item(snap.assembly, "assembly", true), ...snap.parts.filter((p) => p.id).map((p) => item(p, "part")), ...snap.assemblies.map((a) => item(a, "assembly"))];
}

/** Has the document been modified since its current version (or does it have no version yet)? */
export function hasUnversionedChanges(id: string): boolean {
  const head = checkpointsOf(id).head;
  return head === null || checkpointItems(id, head).some((i) => i.changed);
}

/** Replaces an archived subassembly (one entry in its history). */
function replaceAssemblyDoc(id: string, doc: AssemblyDocument): void {
  const old = assemblies.get(id);
  const h = unpackHistory(asmHistory.get(id) ?? { past: [], future: [] });
  if (old) h.past.push(clone(old));
  h.future = [];
  asmHistory.set(id, h);
  assemblies.set(id, clone(doc));
}

/**
 * Reverts to a version: the document is replaced in place (undoable), the later versions are kept
 * and the next checkpoint will start from this one. Assembly: only the documents of `selected` revert
 * (those that are no longer open are reopened from the checkpoint).
 */
export function restoreCheckpoint(id: string, n: number, selected: Iterable<string> = [id]): void {
  const snap = snapshotOf(id, n);
  if (!snap) return;
  if (ws.activeId !== id) activate(id);
  const rename = (docId: string, name: string) => setWs("entries", (e) => e.id === docId, "name", name);
  if ("format" in snap) restoreDoc(snap);
  else {
    const sel = new Set(selected);
    for (const p of snap.parts) {
      if (!p.id || !sel.has(p.id)) continue;
      if (!isOpen(p.id)) registerPart(p);
      else {
        updatePartDoc(p.id, (d) => replaceContent(d, p));
        rename(p.id, p.name);
      }
    }
    for (const sub of snap.assemblies) {
      if (!sel.has(sub.id)) continue;
      if (!isOpen(sub.id)) {
        assemblies.set(sub.id, sub);
        addEntry({ id: sub.id, kind: "assembly", name: sub.name });
      } else {
        replaceAssemblyDoc(sub.id, sub);
        rename(sub.id, sub.name);
      }
    }
    if (sel.has(id)) {
      commitAsm((a) => replaceContent(a, { ...snap.assembly, id }));
      rename(id, snap.assembly.name);
    } else {
      setWs("partRev", (r) => r + 1);
      refreshAssembly();
    }
  }
  setHead(id, n);
  setMessage(t("ckpt.restored").replace("{n}", String(n)));
  // The previews of this document are no longer needed: the restored state is in its own tab.
  for (const [root, p] of Object.entries(ws.previews)) if (p.source === id) void closePreview(root);
}

/**
 * Opens a version in new tabs (new identifiers), without touching the current document.
 * Returns the opened documents, the versioned document first.
 */
export function openCheckpointCopy(id: string, n: number): string[] {
  const snap = snapshotOf(id, n);
  if (!snap) return [];
  const suffix = ` (v${n})`;
  if ("format" in snap) {
    const doc = { ...snap, id: newId(), name: snap.name + suffix };
    openPartDocument(doc);
    return [doc.id];
  }
  // All documents of the checkpoint get new identifiers (references included).
  let json = JSON.stringify(snap);
  for (const old of [snap.assembly.id, ...snap.parts.map((p) => p.id!), ...snap.assemblies.map((a) => a.id)]) if (old) json = json.split(old).join(newId());
  const b = JSON.parse(json) as AssemblyBundle;
  for (const d of [b.assembly, ...b.parts, ...b.assemblies]) d.name += suffix;
  openAssemblyBundle(b);
  return [b.assembly.id, ...b.assemblies.map((a) => a.id), ...b.parts.map((p) => p.id!)];
}

/** Closes the tabs of a preview; those that have been modified stay open as ordinary documents. */
async function closePreview(rootId: string): Promise<void> {
  const p = ws.previews[rootId];
  if (!p) return;
  setWs("previews", produce((x) => void delete x[rootId]));
  // The assembly first: its parts are no longer used and can then be closed.
  for (const doc of p.docs) if (isOpen(doc) && !isDirty(doc)) await closeDocument(doc);
}

/**
 * Preview of a version: opened in a preview tab, which replaces the previous preview of the same document.
 * Once modified, the preview becomes an ordinary document (it is no longer replaced).
 */
export async function previewCheckpoint(id: string, n: number): Promise<void> {
  const old = Object.entries(ws.previews).find(([root, p]) => p.source === id && isOpen(root))?.[0];
  if (old && ws.previews[old]!.number === n) return activate(old);
  const docs = openCheckpointCopy(id, n);
  if (!docs.length) return;
  setWs("previews", docs[0]!, { source: id, number: n, docs });
  if (old) {
    if (isDirty(old)) setWs("previews", produce((x) => void delete x[old]));
    else await closePreview(old);
  }
}

/** Preview tab of a version (null otherwise, or if it has been modified). Reactive. */
export function previewOf(docId: string): { source: string; number: number } | null {
  const p = ws.previews[docId];
  return p && !isDirty(docId) ? p : null;
}

/**
 * Version preview a document belongs to (the preview's root or one of its parts / subassemblies),
 * as long as it has not been modified: its versions are those of the source document. Reactive.
 */
export function previewSource(docId: string): { source: string; number: number } | null {
  for (const [root, p] of Object.entries(ws.previews)) {
    if ((root === docId || p.docs.includes(docId)) && !isDirty(docId) && isOpen(p.source)) return { source: p.source, number: p.number };
  }
  return null;
}
