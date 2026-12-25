import { createSignal } from "solid-js";
import { newId, type MeshPayload, type PmiAnchor, type PmiAngleElement, type PmiNote } from "@solidus-cad/sdk";
import { cylinderOfFace, faceRef, matchRef, type CirclePick, type DirectionPick, type SnapPoint, type Viewer } from "@solidus-cad/viewer";
import { angleBetween, anglePolyline, type AngleElement as AngleInput, type AngleResult } from "./measure-angle.ts";
import { invRigid } from "./assembly/flex.ts";
import { commitAnnotation, state } from "./store.ts";
import { activeKind, commitAsm, leafMatrix, ws } from "./workspace.ts";
import { fmtLen } from "./units.ts";

/**
 * PMI annotations (Tools tab): 3D dimensions kept in the part or the assembly and shown in the view. They are created
 * from a measurement (distance, diameter / radius, angle); their anchors follow the faces of the part (same rule as the
 * comment pins) or the occurrences of the assembly, and their value is measured again from them at each display.
 */

type V3 = [number, number, number];

const KEY = "cad.pmiShown";
const [pmiShown, setShown] = createSignal(localStorage.getItem(KEY) !== "0");
export { pmiShown };
export function togglePmiShown(): void {
  const on = !pmiShown();
  setShown(on);
  localStorage.setItem(KEY, on ? "1" : "0");
}

/** Distance dimensions horizontal / vertical (placed with the cursor) rather than point to point. */
const HV_KEY = "cad.pmiHV";
const [pmiHV, setHV] = createSignal(localStorage.getItem(HV_KEY) !== "0");
export { pmiHV };
export function setPmiHV(on: boolean): void {
  setHV(on);
  localStorage.setItem(HV_KEY, on ? "1" : "0");
}

/** Horizontal / vertical distance being placed: follows the cursor until a click adds it. */
export const [pmiPending, setPmiPending] = createSignal<PmiNote | null>(null);

/** PMI annotation highlighted (hovered in the list). */
export const [pmiHover, setPmiHover] = createSignal<string | null>(null);

/** Annotations of the active document (part or assembly). */
export function pmiNotes(): PmiNote[] {
  return (activeKind() === "assembly" ? ws.asm?.pmi : activeKind() === "part" ? state.doc.pmi : undefined) ?? [];
}

/** Modifies the annotations of the active document (undoable, without recompute). */
export function editPmi(mutate: (list: PmiNote[]) => void): void {
  const apply = (o: { pmi?: PmiNote[] }) => {
    o.pmi ??= [];
    mutate(o.pmi);
    if (!o.pmi.length) delete o.pmi;
  };
  if (activeKind() === "assembly") commitAsm(apply);
  else if (activeKind() === "part") commitAnnotation(apply);
}

export function addPmi(note: PmiNote): void {
  editPmi((l) => l.push(note));
}

// --- Vectors -------------------------------------------------------------------------------------------------

const add = (a: V3, b: V3, k = 1): V3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(...a);
const unit = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
/** Any unit vector perpendicular to `a`. */
const perp = (a: V3): V3 => unit(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
/** Point × 4×4 matrix (column-major) and direction × its rotation. */
const applyP = (m: readonly number[], p: V3): V3 => [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as V3;
const applyD = (m: readonly number[], d: V3): V3 => [0, 1, 2].map((i) => m[i]! * d[0] + m[4 + i]! * d[1] + m[8 + i]! * d[2]) as V3;

// --- Creation from a measurement --------------------------------------------------------------------------------

/** Anchor of a point: in the coordinates of its occurrence (assembly), or with the closest face of the part. */
function anchorOf(v: Viewer, p: V3, key: string | null): PmiAnchor {
  if (activeKind() === "assembly" && key) {
    const m = leafMatrix(key);
    if (m) return { occ: key, p: applyP(invRigid(m), p) };
  }
  const f = v.faceNear(p);
  const ref = f >= 0 ? v.faceRefOf(f) : null;
  return { p: [...p], ...(ref ? { ref: JSON.parse(JSON.stringify(ref)) } : {}) };
}

/** Direction in the coordinates of the anchor (occurrence of an assembly). */
function dirOf(d: V3, key: string | null): V3 {
  const m = activeKind() === "assembly" && key ? leafMatrix(key) : null;
  return m ? unit(applyD(invRigid(m), d)) : [...d];
}

export function pmiFromDistance(v: Viewer, a: SnapPoint, b: SnapPoint): PmiNote {
  const ab = sub(b.point, a.point);
  const L = len(ab);
  // Dimension line beside the measured points, in the plane of the screen.
  let o = unit(cross(ab, v.viewBack()));
  if (len(o) < 0.5) o = perp(unit(ab));
  return { id: newId(), kind: "distance", at: [anchorOf(v, a.point, a.key), anchorOf(v, b.point, b.key)], offset: add([0, 0, 0], o, Math.max(5, 0.2 * L)) };
}

export function pmiFromCircle(v: Viewer, c: CirclePick): PmiNote {
  // Dimension line in the plane of the screen at creation (kept in `offset`, coordinates of the anchor). The anchor is
  // the point of the circle at its end: on a part, its face is the cylinder, whose radius is read again at display.
  let e = unit(cross(c.normal, v.viewBack()));
  if (len(e) < 0.5) e = perp(unit(c.normal));
  return { id: newId(), kind: c.closed ? "diameter" : "radius", at: [anchorOf(v, add(c.center, e, c.radius), c.key)], normal: dirOf(c.normal, c.key), offset: dirOf(e, c.key), radius: c.radius };
}

export function pmiFromAngle(v: Viewer, a: DirectionPick, b: DirectionPick): PmiNote {
  const el = (d: DirectionPick): PmiAngleElement => {
    const m = activeKind() === "assembly" && d.key ? leafMatrix(d.key) : null;
    const local = (p: V3): V3 => (m ? applyP(invRigid(m), p) : [...p]);
    return { kind: d.kind, dir: dirOf(d.dir, d.key), ...(d.ends && d.kind === "edge" ? { ends: [local(d.ends[0]), local(d.ends[1])] as [V3, V3] } : {}) };
  };
  return { id: newId(), kind: "angle", at: [anchorOf(v, a.origin, a.key), anchorOf(v, b.origin, b.key)], elements: [el(a), el(b)] };
}

/** Axes of the document a horizontal / vertical dimension measures along. */
const AXES: V3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/**
 * Horizontal / vertical dimension between `a` and `b` (world) placed at the cursor (CSS px of the view). Of the axes
 * along which the points differ, the one seen the most horizontally gives the horizontal dimension, another seen the
 * most vertically the vertical one. As for a sketch dimension, the cursor above or below the two points chooses the
 * horizontal one, left or right of them the vertical one; elsewhere `prev` is kept. The dimension line passes
 * through the cursor.
 */
export function hvPlacement(v: Viewer, a: V3, b: V3, x: number, y: number, prev: V3 | null): { dir: V3; offset: V3 } | null {
  const ab = sub(b, a);
  const L = len(ab);
  if (L < 1e-9) return null;
  const S = (p: V3): [number, number] => {
    const q = v.worldToScreen({ x: p[0], y: p[1], z: p[2] });
    return [q.x, q.y];
  };
  const A = S(a);
  const cands = AXES.flatMap((ax) => {
    const k = dot(ab, ax);
    if (Math.abs(k) < 1e-6 * L) return [];
    const d = Math.sign(k);
    const q = S(add(a, ax, d * L));
    const sx = q[0] - A[0];
    const sy = q[1] - A[1];
    const l = Math.hypot(sx, sy);
    // Seen end-on: this dimension would not be readable.
    return l > 1e-3 ? [{ dir: [ax[0] * d, ax[1] * d, ax[2] * d] as V3, s: [sx / l, sy / l] as [number, number] }] : [];
  });
  let choice: V3;
  if (!cands.length) choice = unit(ab);
  else if (cands.length === 1) choice = cands[0]!.dir;
  else {
    const h = cands.reduce((m, c) => (Math.abs(c.s[0]) > Math.abs(m.s[0]) ? c : m));
    const rest = cands.filter((c) => c !== h);
    const vt = rest.reduce((m, c) => (Math.abs(c.s[1]) > Math.abs(m.s[1]) ? c : m));
    const B = S(b);
    const det = h.s[0] * vt.s[1] - h.s[1] * vt.s[0];
    const same = (d: V3) => !!prev && dot(prev, d) > 0.999;
    let pick = same(vt.dir) ? vt : h;
    if (Math.abs(det) > 0.15) {
      // Coordinates in the screen basis (h, v) from A: is the cursor along the points in each direction?
      const coords = (p: [number, number]): [number, number] => {
        const dx = p[0] - A[0];
        const dy = p[1] - A[1];
        return [(dx * vt.s[1] - dy * vt.s[0]) / det, (h.s[0] * dy - h.s[1] * dx) / det];
      };
      const [bh, bv] = coords(B);
      const [ch, cv] = coords([x, y]);
      const within = (c: number, e: number) => c >= Math.min(0, e) && c <= Math.max(0, e);
      const inH = within(ch, bh);
      const inV = within(cv, bv);
      if (inH && !inV) pick = h;
      else if (inV && !inH) pick = vt;
    } else {
      // Directions almost parallel on the screen: the one most across the cursor offset.
      const mx = x - (A[0] + B[0]) / 2;
      const my = y - (A[1] + B[1]) / 2;
      const across = (c: (typeof cands)[number]) => Math.abs(c.s[0] * my - c.s[1] * mx);
      pick = across(h) >= across(vt) ? h : vt;
    }
    choice = pick.dir;
  }
  // Cursor on the plane of the screen through `a`, then the offset across the measured direction.
  const r = v.rayAt(x, y);
  const n = v.viewBack();
  const den = dot(r.dir, n);
  const t = Math.abs(den) > 1e-9 ? dot(sub(a, r.origin), n) / den : 0;
  const q = add(r.origin, r.dir, t);
  const aq = sub(q, a);
  return { dir: choice, offset: add(aq, choice, -dot(aq, choice)) };
}

// --- Geometry -------------------------------------------------------------------------------------------------

/** Current place of an anchor; `lost` when its face is not found any more, `face` its current index (part). */
export interface PmiPlace {
  p: V3;
  lost: boolean;
  face?: number;
}

/** Where the anchors of the annotations are now: in the 3D view, or in the mesh of a part (drawings). */
export interface PmiContext {
  /** Null: the anchor does not belong to this document. */
  place(a: PmiAnchor): PmiPlace | null;
  /** Cylinder of a face of the part (axis point, direction, radius). */
  cylinder(face: number): { p: V3; d: V3; r: number } | null;
  /** World matrix of an occurrence (assembly). */
  matrix(occ: string): readonly number[] | null;
}

/** Part anchor shifted like the representative point of its face. */
function placeOnFace(a: PmiAnchor, match: (ref: NonNullable<PmiAnchor["ref"]>) => { index: number; p: V3 } | null): PmiPlace {
  if (!a.ref) return { p: a.p, lost: false };
  const hit = match(a.ref);
  if (!hit) return { p: a.p, lost: true };
  return { p: add(a.p, sub(hit.p, a.ref.p)), lost: false, face: hit.index };
}

/** Context of the 3D view (active part or assembly). */
function viewerContext(v: Viewer): PmiContext {
  return {
    place(a) {
      if (a.occ !== undefined) {
        if (activeKind() !== "assembly") return null;
        const m = leafMatrix(a.occ);
        return m ? { p: applyP(m, a.p), lost: false } : null;
      }
      if (activeKind() !== "part") return null;
      return placeOnFace(a, (ref) => v.matchFace(ref));
    },
    cylinder: (f) => v.cylinderOfFace(f),
    matrix: (occ) => (activeKind() === "assembly" ? leafMatrix(occ) : null),
  };
}

/** Context of a part mesh (part frame). */
export function meshContext(mesh: MeshPayload): PmiContext {
  const pos = mesh.positions;
  let r = 0;
  if (pos.length) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, pos[i + k]!);
        hi[k] = Math.max(hi[k]!, pos[i + k]!);
      }
    r = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2;
  }
  const tol = Math.max(r * 4e-3, 1e-3);
  return {
    place: (a) =>
      a.occ !== undefined
        ? null
        : placeOnFace(a, (ref) => {
            const index = matchRef(mesh, ref, tol);
            return index >= 0 ? { index, p: faceRef(mesh, index).p as V3 } : null;
          }),
    cylinder: (f) => (f >= 0 ? cylinderOfFace(mesh, f) : null),
    matrix: () => null,
  };
}

/** Context of an assembly whose occurrences have the given world matrices (by occurrence key). */
export function assemblyContext(matrixOf: (occ: string) => readonly number[] | null): PmiContext {
  return {
    place(a) {
      if (a.occ === undefined) return null;
      const m = matrixOf(a.occ);
      return m ? { p: applyP(m, a.p), lost: false } : null;
    },
    cylinder: () => null,
    matrix: matrixOf,
  };
}

/** Annotation measured again in world coordinates (`value` in mm or degrees). */
export type PmiGeometry = { lost: boolean; value: number } & (
  | { kind: "distance"; a: V3; b: V3; offset: V3; dir?: V3 | null }
  | { kind: "diameter" | "radius"; c: V3; n: V3; e: V3; r: number }
  | { kind: "angle"; a: V3; b: V3; elements: [AngleInput, AngleInput]; result: AngleResult }
);

export function pmiGeometry(n: PmiNote, ctx: PmiContext): PmiGeometry | null {
  const places = n.at.map((a) => ctx.place(a));
  if (!places.length || places.some((p) => !p)) return null;
  const pts = places.map((p) => p!.p);
  const lost = places.some((p) => p!.lost);
  // Directions follow the occurrence of the anchor.
  const dirAt = (i: number, d: V3): V3 => {
    const occ = n.at[i]?.occ;
    const m = occ !== undefined ? ctx.matrix(occ) : null;
    return m ? unit(applyD(m, d)) : d;
  };
  const pointAt = (i: number, p: V3): V3 => {
    const a = n.at[i]!;
    if (a.occ !== undefined) {
      const m = ctx.matrix(a.occ);
      return m ? applyP(m, p) : p;
    }
    // Part: same shift as the anchor (its face moved).
    return add(p, sub(pts[i]!, a.p));
  };
  if (n.kind === "distance") {
    const [a, b] = pts as [V3, V3];
    if (!b) return null;
    const dir = n.dir ? unit(n.dir) : null;
    return { kind: "distance", a, b, offset: n.offset ?? [0, 0, 0], dir, value: dir ? Math.abs(dot(sub(b, a), dir)) : len(sub(b, a)), lost };
  }
  if (n.kind === "diameter" || n.kind === "radius") {
    const s0 = pts[0]!;
    let nrm = dirAt(0, n.normal ?? [0, 0, 1]);
    let r = n.radius ?? 0;
    let e = n.offset ? dirAt(0, n.offset) : perp(nrm);
    if (len(e) < 0.5) e = perp(nrm);
    let c = add(s0, e, -r);
    // Part: cylinder of the anchor face as it is now (the diameter follows a change of the model).
    const face = places[0]!.face;
    const cyl = face !== undefined ? ctx.cylinder(face) : null;
    if (cyl) {
      nrm = unit(cyl.d);
      r = cyl.r;
      c = add(cyl.p, nrm, dot(sub(s0, cyl.p), nrm));
      const toS = unit(sub(s0, c));
      if (len(toS) > 0.5) e = toS;
    }
    return { kind: n.kind, c, n: nrm, e, r, value: n.kind === "radius" ? r : 2 * r, lost };
  }
  const [ea, eb] = n.elements ?? [];
  if (!ea || !eb || pts.length < 2) return null;
  const elem = (i: number, e: PmiAngleElement): AngleInput => ({ kind: e.kind, origin: pts[i]!, dir: dirAt(i, e.dir), ...(e.ends ? { ends: [pointAt(i, e.ends[0]), pointAt(i, e.ends[1])] as [V3, V3] } : {}) });
  const elements: [AngleInput, AngleInput] = [elem(0, ea), elem(1, eb)];
  const result = angleBetween(...elements);
  return { kind: "angle", a: pts[0]!, b: pts[1]!, elements, result, value: result.angle, lost };
}

// --- Display ----------------------------------------------------------------------------------------------------

export interface PmiView {
  id: string;
  /** Label position (world) and text. */
  label: V3;
  text: string;
  /** Measured value (mm or degrees). */
  value: number;
  /** A reference of the annotation is lost (it stays at its last known place). */
  lost: boolean;
  segments: [V3, V3][];
  polylines: V3[][];
}

/** Value text with the tolerance. */
const withTol = (s: string, tol?: string) => (tol?.trim() ? `${s} ${tol.trim()}` : s);

/** Arrow head at `tip`, pointing along `dir`, in the plane containing `side`. */
function arrow(tip: V3, dir: V3, side: V3, size: number): [V3, V3][] {
  const back = add(tip, dir, -size);
  return [
    [tip, add(back, side, 0.35 * size)],
    [tip, add(back, side, -0.35 * size)],
  ];
}

/** Current geometry of an annotation in the 3D view; null when it does not belong to the displayed document. */
export function pmiView(v: Viewer, n: PmiNote): PmiView | null {
  const g = pmiGeometry(n, viewerContext(v));
  return g ? pmiDrawing(n, g) : null;
}

/**
 * Lines and label of an annotation from its geometry (the 3D view, and the graphic presentation of the STEP AP242
 * export, where `locale` is false: a decimal point whatever the language).
 */
export function pmiDrawing(n: PmiNote, g: PmiGeometry, locale = true): PmiView {
  const { lost } = g;
  const num = (x: number) => (locale ? x.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(Math.round(x * 100) / 100));
  if (g.kind === "distance") {
    const { a, b, offset: o, dir } = g;
    const L = g.value;
    // Horizontal / vertical: the dimension line runs along `dir`, its ends are the points projected on it.
    const a2 = add(a, o);
    const b2 = dir ? add(a2, dir, dot(sub(b, a), dir)) : add(b, o);
    const u = unit(sub(b2, a2));
    let od = unit(o);
    if (len(od) < 0.5) od = perp(len(u) > 0.5 ? u : [0, 0, 1]);
    const s = Math.min(Math.max(L * 0.08, 0.8), 6);
    const ext = (p: V3, p2: V3): [V3, V3] => {
      const e = unit(sub(p2, p));
      return [p, add(p2, len(e) > 0.5 ? e : od, s * 0.5)];
    };
    return {
      id: n.id,
      label: add(a2, sub(b2, a2), 0.5),
      text: withTol(fmtLen(L, { locale }), n.tol),
      value: L,
      lost,
      segments: [ext(a, a2), ext(b, b2), [a2, b2], ...arrow(a2, [-u[0], -u[1], -u[2]], od, s), ...arrow(b2, u, od, s)],
      polylines: [],
    };
  }
  if (g.kind !== "angle") {
    const { c, e, r } = g;
    const side = unit(cross(g.n, e));
    const s = Math.min(Math.max(r * 0.25, 0.8), 6);
    const p1 = add(c, e, r);
    if (g.kind === "radius")
      return { id: n.id, label: add(c, e, r * 0.5), text: withTol(`R ${fmtLen(r, { locale })}`, n.tol), value: r, lost, segments: [[c, p1], ...arrow(p1, e, side, s)], polylines: [] };
    const p0 = add(c, e, -r);
    return {
      id: n.id,
      label: c,
      text: withTol(`⌀ ${fmtLen(2 * r, { locale })}`, n.tol),
      value: 2 * r,
      lost,
      segments: [[p0, p1], ...arrow(p1, e, side, s), ...arrow(p0, [-e[0], -e[1], -e[2]], side, s)],
      polylines: [],
    };
  }
  const r = g.result;
  const text = withTol(`${num(r.angle)}°`, n.tol);
  if (r.vertex) {
    const mid = unit(add(r.vertex.u, r.vertex.v));
    return { id: n.id, label: add(r.vertex.at, len(mid) > 0.5 ? mid : r.vertex.u, r.vertex.r * 1.25), text, value: r.angle, lost, segments: [], polylines: [anglePolyline(r.vertex)] };
  }
  const { a, b } = g;
  return { id: n.id, label: add(a, sub(b, a), 0.5), text, value: r.angle, lost, segments: [[a, b]], polylines: [] };
}
