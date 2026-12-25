import { createMemo, createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { newId, type AssemblyComponent, type FastenerData, type Mate, type MateRef, type MeshPayload } from "@solidus-cad/sdk";
import { nameOf } from "@solidus-cad/viewer";
import { getViewer, setMessage } from "@app/store.ts";
import { activeKind, addPartDocument, asmLeaves, commitAsmSolved, meshOf, partDoc, ws } from "@app/workspace.ts";
import {
  analyzeJoint,
  applyDir,
  applyPoint,
  chooseLength,
  coaxialBores,
  holeFace,
  invertRigid,
  JointError,
  referenceOf,
  seatFace,
  similarHoles,
  tightening,
  washerThickness,
  worldAxis,
  type FastenerSpec,
  type Grade,
  type Joint,
  type LengthChoice,
  type Placed,
  type ScrewStandard,
  type Size,
  type V3,
} from "../engine/index.ts";
import { fastenerPart } from "./feature.ts";
import { bt } from "./texts.ts";

/**
 * Bolting wizard of an assembly: a hole picked in the 3D view, the joint analysed along its axis (all occurrences),
 * the fasteners sized, then inserted with their constraints (concentric + coincident) in one history entry.
 */

export interface Options {
  standard: ScrewStandard;
  grade: Grade;
  /** Forced size (0: from the hole). */
  size: number;
  washerHead: boolean;
  washerNut: boolean;
  engagement: number;
  mu: number;
  allSimilar: boolean;
  flip: boolean;
}

const [state, setState] = createStore({
  open: false,
  pick: null as { key: string; face: number } | null,
  options: { standard: "ISO 4762", grade: "8.8", size: 0, washerHead: true, washerNut: true, engagement: 1.5, mu: 0.12, allSimilar: true, flip: false } as Options,
});
export { state as bolting };

/** Recompute trigger (mesh that was not ready yet). */
const [rev, setRev] = createSignal(0);

export const setOption = <K extends keyof Options>(k: K, v: Options[K]): void => void setState("options", k, v);

export function openBolting(): void {
  if (activeKind() !== "assembly" || !ws.asm) return;
  setState({ open: true, pick: null });
}

export function closeBolting(): void {
  setState({ open: false, pick: null });
}

export const boltingOpen = (): boolean => state.open && activeKind() === "assembly" && !!ws.asm;

/** Top-level occurrence of a part path. */
const topOf = (key: string): AssemblyComponent | undefined => ws.asm?.components.find((c) => c.id === key.split("/")[0]);

/** Is this occurrence a fastener placed by the wizard (excluded from the joints)? */
export const isFastener = (key: string): boolean => !!topOf(key)?.fastener;

/** A hole picked in the 3D view (occurrence path, face index of its part's mesh). */
export function pickHole(key: string, face: number): void {
  setState("pick", { key, face });
  setState("options", { flip: false, size: 0 });
}

export interface HolePlan {
  key: string;
  face: number;
  axis: { p: V3; d: V3 };
  joint: Joint;
  length: LengthChoice;
}

export type Plan = { status: "idle" } | { status: "wait" } | { status: "error"; message: string } | { status: "ok"; holes: HolePlan[] };

/** Visible part occurrences except the fasteners, with their meshes (null if one is not computed yet). */
function placedParts(): Placed[] | null {
  const out: Placed[] = [];
  let missing = false;
  for (const l of asmLeaves()) {
    if (l.skeleton || isFastener(l.key) || topOf(l.key)?.suppressed) continue;
    const mesh = meshOf(l.partId, () => setRev((n) => n + 1));
    if (!mesh) {
      missing = true;
      continue;
    }
    out.push({ key: l.key, mesh, matrix: l.matrix });
  }
  return missing ? null : out;
}

/** Side of the head facing the viewer, for a hole axis (through bolts). */
function headSide(d: V3, flip: boolean): "min" | "max" {
  let v: [number, number, number] = [0, 0, 1];
  try {
    v = getViewer()?.viewDirection() ?? v;
  } catch {
    /* no viewer (tests) */
  }
  const toward = d[0] * v[0] + d[1] * v[1] + d[2] * v[2] >= 0 ? "max" : "min";
  return flip ? (toward === "max" ? "min" : "max") : toward;
}

export const plan = createRoot(() => createMemo<Plan>(() => {
  void rev();
  const pick = state.pick;
  if (!pick || !ws.asm) return { status: "idle" };
  const o = state.options;
  void ws.asm.components.length;
  const placed = placedParts();
  if (!placed) return { status: "wait" };
  const target = placed.find((p) => p.key === pick.key);
  const picked = target && holeFace(target.mesh, pick.face);
  if (!target || !picked) return { status: "error", message: bt("noHole") };
  const faces = o.allSimilar ? similarHoles(target.mesh, picked) : [picked];
  const holes: HolePlan[] = [];
  for (const h of faces) {
    const axis = worldAxis(h, target.matrix);
    const bores = coaxialBores(placed, axis);
    const own = bores.find((b) => b.occ === target.key && b.face === h.face);
    if (!own) continue;
    try {
      const joint = analyzeJoint(bores, own, headSide(axis.d, o.flip), o.size ? (o.size as Size) : undefined);
      holes.push({ key: target.key, face: h.face, axis, joint, length: chooseLength(joint, { standard: o.standard, washerHead: o.washerHead, washerNut: o.washerNut, engagement: o.engagement }) });
    } catch (e) {
      if (h === picked) return { status: "error", message: `${bt("noHole")} ${e instanceof JointError ? e.message : (e as Error).message}` };
    }
  }
  return holes.length ? { status: "ok", holes } : { status: "error", message: bt("noHole") };
}));

// --- Insertion ------------------------------------------------------------------------------

/** Part of a fastener: the one already open with the same reference, or a new one. */
function partFor(f: FastenerSpec): string {
  const ref = referenceOf(f);
  const found = ws.entries.find((e) => e.kind === "part" && partDoc(e.id)?.properties?.reference === ref && partDoc(e.id)?.features[0]?.type.startsWith("pro.solidus.bolts/"));
  return found ? found.id : addPartDocument(fastenerPart(f));
}

/** Rigid frame: origin and Z axis (column-major 4×4). */
function frame(o: V3, w: V3): number[] {
  const ref: V3 = Math.abs(w[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = norm(cross(ref, w));
  const y = cross(w, x);
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, w[0], w[1], w[2], 0, o[0], o[1], o[2], 1];
}
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const along = (p: V3, d: V3, t: number): V3 => [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];
const neg = (a: V3): V3 => [-a[0], -a[1], -a[2]];

/** Constraint reference of an occurrence's element, from world geometry (part frame through its matrix). */
function localRef(o: Placed, kind: "plane" | "axis", p: V3, d: V3, face?: number): MateRef {
  const inv = invertRigid(o.matrix);
  const name = face !== undefined && face >= 0 ? nameOf(o.mesh as MeshPayload, "face", face) : undefined;
  return { component: o.key, kind, p: applyPoint(inv, p), d: applyDir(inv, d), ...(name ? { topo: { element: "face", name } } : {}) };
}

const AXIS = (id: string): MateRef => ({ component: id, kind: "axis", p: [0, 0, 0], d: [0, 0, 1] });
const BOTTOM = (id: string): MateRef => ({ component: id, kind: "plane", p: [0, 0, 0], d: [0, 0, -1] });
const TOP = (id: string, h: number): MateRef => ({ component: id, kind: "plane", p: [0, 0, h], d: [0, 0, 1] });

/** Inserts the fasteners of the current plan; returns the number of joints. */
export function insertBolts(): number {
  const p = plan();
  if (p.status !== "ok" || !ws.asm) return 0;
  const placed = placedParts();
  if (!placed) return 0;
  const o = { ...state.options };
  const comps: AssemblyComponent[] = [];
  const mates: Mate[] = [];
  const counts = new Map<string, number>();
  for (const c of ws.asm.components) counts.set(c.partId, (counts.get(c.partId) ?? 0) + 1);
  const add = (spec: FastenerSpec, matrix: number[], joint: string): string => {
    const partId = partFor(spec);
    const n = (counts.get(partId) ?? 0) + 1;
    counts.set(partId, n);
    const t = spec.kind === "washer" ? null : tightening({ d: spec.d, grade: spec.grade, mu: o.mu, head: o.standard });
    const fastener: FastenerData = {
      kind: spec.kind,
      standard: spec.standard,
      d: spec.d,
      ...(spec.length ? { length: spec.length } : {}),
      grade: spec.grade,
      mu: o.mu,
      torque: t ? Math.round(t.torque * 10) / 10 : 0,
      preload: t ? Math.round(t.preload) : 0,
      joint,
    };
    const id = newId();
    comps.push({ id, name: `${partDoc(partId)?.name ?? "?"} <${n}>`, partId, matrix, fastener });
    return id;
  };
  const mate = (type: "concentric" | "coincident", a: MateRef, b: MateRef) => mates.push({ id: newId(), type, a, b, flip: false });

  for (const h of p.holes) {
    const j = h.joint;
    const u: V3 = j.dir > 0 ? h.axis.d : neg(h.axis.d); // insertion direction
    const S = along(h.axis.p, h.axis.d, j.seat);
    const E = along(h.axis.p, h.axis.d, j.end);
    const head = placed.find((x) => x.key === j.headBore.occ)!;
    const far = placed.find((x) => x.key === j.farBore.occ)!;
    const holeRef = (x: Placed, face: number) => localRef(x, "axis", h.axis.p, h.axis.d, face);
    const seatRef = (x: Placed, t: number, point: V3, out: V3) => localRef(x, "plane", point, out, seatFace(x, h.axis, t, out));
    const jointId = newId();
    const d = j.d;
    const wh = washerThickness(d);
    const headSeat = seatRef(head, j.seat, S, neg(u));
    let under = headSeat;
    let at = S;
    if (o.washerHead) {
      const w = add({ kind: "washer", standard: "ISO 7089", d, grade: o.grade }, frame(S, neg(u)), jointId);
      mate("concentric", holeRef(head, j.headBore.face), AXIS(w));
      mate("coincident", headSeat, BOTTOM(w));
      under = TOP(w, wh);
      at = along(S, neg(u), wh);
    }
    const screw = add({ kind: "screw", standard: o.standard, d, length: h.length.length, grade: o.grade }, frame(at, neg(u)), jointId);
    mate("concentric", holeRef(head, j.headBore.face), AXIS(screw));
    mate("coincident", under, BOTTOM(screw));
    if (j.kind === "through") {
      const farSeat = seatRef(far, j.end, E, u);
      let nutAt = E;
      let below = farSeat;
      if (o.washerNut) {
        const w = add({ kind: "washer", standard: "ISO 7089", d, grade: o.grade }, frame(E, u), jointId);
        mate("concentric", holeRef(far, j.farBore.face), AXIS(w));
        mate("coincident", farSeat, BOTTOM(w));
        below = TOP(w, wh);
        nutAt = along(E, u, wh);
      }
      const nutSpec: FastenerSpec = { kind: "nut", standard: "ISO 4032", d, grade: o.grade };
      const nut = add(nutSpec, frame(nutAt, u), jointId);
      mate("concentric", holeRef(far, j.farBore.face), AXIS(nut));
      mate("coincident", below, BOTTOM(nut));
    }
  }
  const ids = new Set(comps.map((c) => c.id));
  const groupName = bt("group");
  commitAsmSolved((a) => {
    let g = a.groups.find((x) => x.name === groupName);
    if (!g) a.groups.push((g = { id: newId(), name: groupName }));
    for (const c of comps) a.components.push({ ...c, group: g.id });
    a.mates.push(...mates);
  }, ids);
  const failing = mates.filter((m) => ws.failing.includes(m.id)).length;
  const summary = summarize(comps);
  setMessage(failing ? `${bt("failed")} ${failing}` : `${bt("inserted")} ${summary}`);
  setState("pick", null);
  return p.holes.length;
}

/** "4 × Vis CHC ISO 4762 M8×35 - 8.8, 8 × Rondelle…". */
function summarize(comps: AssemblyComponent[]): string {
  const n = new Map<string, number>();
  for (const c of comps) n.set(c.partId, (n.get(c.partId) ?? 0) + 1);
  return [...n].map(([id, k]) => `${k} × ${partDoc(id)?.properties?.designation ?? "?"}`).join(", ");
}

/** Fasteners of the active assembly placed by the wizard, grouped by part (torque of the screws). */
export function assemblyFasteners(): { partId: string; designation: string; count: number; data: FastenerData }[] {
  const out = new Map<string, { partId: string; designation: string; count: number; data: FastenerData }>();
  for (const c of ws.asm?.components ?? []) {
    if (!c.fastener || c.suppressed) continue;
    const e = out.get(c.partId);
    if (e) e.count++;
    else out.set(c.partId, { partId: c.partId, designation: partDoc(c.partId)?.properties?.designation ?? c.name, count: 1, data: c.fastener });
  }
  return [...out.values()];
}
