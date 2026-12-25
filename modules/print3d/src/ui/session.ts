import { batch, createMemo, createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { MeshPayload } from "@solidus-cad/sdk";
import type { Slots } from "@app/host.ts";
import { editingSketch, lastPartResult, onPartRecomputed, state as app } from "@app/store.ts";
import { measure, setTool } from "@app/measure.ts";
import { activeKind } from "@app/workspace.ts";
import {
  Bvh,
  candidates,
  flatFaces,
  latticeMesh,
  layDown,
  layout,
  meshVolume,
  mul,
  overhangs,
  printMesh,
  rotZ,
  smallHoles,
  triCount,
  volume,
  wallThickness,
  type Criterion,
  type Cylinder,
  type LatticeKind,
  type LatticeMesh,
  type Plate,
  type V3,
  DEFAULT_PLATE,
} from "../engine/index.ts";

/**
 * Session of the 3D printing tool (Tools tab, in a part): settings, the part mesh followed through the recomputes and
 * the analyses derived from them. Nothing is saved in the document: the tool only reads the part.
 */

export type PrintView = "overhang" | "walls" | "lattice";

export interface PrintState {
  view: PrintView;
  criterion: Criterion;
  /** Critical overhang angle, from the vertical (°). */
  angle: number;
  /** Part direction laid on the plate; null: the first candidate (orientation proposed). */
  down: V3 | null;
  /** Turn about the vertical axis of the plate (°). */
  turn: number;
  picking: boolean;
  minWall: number;
  minHole: number;
  plate: Plate;
  lattice: { kind: LatticeKind; pitch: number; thickness: number; shell: number };
  useLattice: boolean;
  busy: boolean;
}

export const [print, setPrint] = createStore<PrintState>({
  view: "overhang",
  criterion: "support",
  angle: 45,
  down: null,
  turn: 0,
  picking: false,
  minWall: 0.8,
  minHole: 2,
  plate: { ...DEFAULT_PLATE },
  lattice: { kind: "gyroid", pitch: 8, thickness: 1, shell: 1.2 },
  useLattice: false,
  busy: false,
});

/** 3D view of the application (set by the viewer binder). */
export type View = Parameters<Slots["viewerBinders"]["bind"]>[0];
const [viewer, setViewer] = createSignal<View | null>(null);
export { viewer, setViewer };

const [shown, setShown] = createSignal<MeshPayload | null>(null, { equals: false });
/** Lattice computed for the current mesh (cleared when the part changes). */
const [lattice, setLattice] = createSignal<{ mesh: LatticeMesh; volume: number } | null>(null);
export { lattice };

/** Keeps the last displayed mesh of the part. */
export function followPart(): () => void {
  return onPartRecomputed((r) => {
    setShown(r.mesh ?? null);
    setLattice(null);
  });
}

/** Identifier of the tool in the Tools workbench (`measure.tool`). */
export const TOOL_ID = "print3d";

/** Button of the Tools tab: the tool becomes the current one, with the orientation proposed. */
export function openPrint(): void {
  setShown(lastPartResult()?.mesh ?? null);
  setPrint({ down: null, turn: 0, picking: false });
  setTool(TOOL_ID);
}

/** Leaving the tool: the picking and the lattice are dropped. */
export function resetPrint(): void {
  batch(() => {
    setPrint({ picking: false, useLattice: false, view: print.view === "lattice" ? "overhang" : print.view });
    setLattice(null);
  });
}

export const printOn = (): boolean => measure.on && measure.tool === TOOL_ID && activeKind() === "part" && !editingSketch();

const hiddenBodies = () => new Set(Object.entries(app.doc.bodies ?? {}).flatMap(([id, b]) => (b.hidden ? [id] : [])));

export const analysis = createRoot(() => {
  const source = createMemo(() => (printOn() ? shown() : null));
  const mesh = createMemo(() => {
    const s = source();
    const m = s ? printMesh(s, hiddenBodies()) : null;
    return m && triCount(m) ? m : null;
  });
  const bvh = createMemo(() => {
    const m = mesh();
    return m ? new Bvh(m) : null;
  });
  const list = createMemo(() => {
    const m = mesh(), b = bvh();
    return m && b ? candidates(m, print.angle, print.criterion, b) : [];
  });
  const down = createMemo((): V3 | null => print.down ?? list()[0]?.down ?? null);
  const rotation = createMemo(() => {
    const d = down();
    return d ? mul(rotZ(print.turn), layDown(d)) : null;
  });
  const overhang = createMemo(() => {
    const m = mesh(), b = bvh(), d = down();
    return m && b && d ? overhangs(m, d, print.angle, b) : null;
  });
  const walls = createMemo(() => {
    const m = mesh(), b = bvh();
    return m && b && print.view === "walls" ? wallThickness(m, print.minWall, b) : null;
  });
  const holes = createMemo(() => {
    const m = mesh(), v = viewer();
    if (!m || !v || print.view !== "walls") return [];
    const flat = new Set(flatFaces(m).map((f) => f.face));
    const cylinders: Cylinder[] = [];
    for (const f of new Set(m.face)) {
      if (flat.has(f)) continue;
      const c = v.cylinderOfFace(f);
      if (c) cylinders.push({ face: f, ...c });
    }
    return smallHoles(m, cylinders, print.minHole);
  });
  const plate = createMemo(() => {
    const m = mesh(), r = rotation();
    return m && r ? layout(m, r, { ...print.plate }) : null;
  });
  const solidVolume = createMemo(() => {
    const m = mesh();
    return m ? volume(m) : 0;
  });
  return { source, mesh, bvh, list, down, rotation, overhang, walls, holes, plate, solidVolume };
});

/** Computes the lattice (heavy: after a frame, so that the panel shows "Computing…"). */
export function generateLattice(): void {
  const m = analysis.mesh(), b = analysis.bvh();
  if (!m || !b || print.busy) return;
  setPrint("busy", true);
  setTimeout(() => {
    try {
      const mesh = latticeMesh(m, { ...print.lattice, maxCells: 110 }, b);
      batch(() => {
        setLattice({ mesh, volume: meshVolume(mesh.positions, mesh.indices) });
        setPrint({ view: "lattice", useLattice: true });
      });
    } finally {
      setPrint("busy", false);
    }
  }, 30);
}

export function clearLattice(): void {
  batch(() => {
    setLattice(null);
    setPrint({ useLattice: false, view: print.view === "lattice" ? "overhang" : print.view });
  });
}

/** Lays the face of triangle `tri` (part mesh) on the plate: flat face normal, or the triangle normal on a curved face. */
export function layFaceOf(tri: number): void {
  const m = analysis.mesh();
  if (!m) return;
  const face = m.face[tri]!;
  const flat = flatFaces(m).find((f) => f.face === face);
  let n: V3;
  if (flat) n = flat.normal;
  else {
    const i = m.indices, p = m.positions;
    const a = i[tri * 3]! * 3, b = i[tri * 3 + 1]! * 3, c = i[tri * 3 + 2]! * 3;
    const u: V3 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const w: V3 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const x: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...x) || 1;
    n = [x[0] / l, x[1] / l, x[2] / l];
  }
  setPrint({ down: n, turn: 0, picking: false });
}
