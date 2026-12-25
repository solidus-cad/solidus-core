import type { MeshPayload } from "@solidus-cad/sdk";
import { cylinderOfFace, planarFace } from "@solidus-cad/viewer";
import type { Bore } from "./joint.ts";

/**
 * Holes of the meshed parts: inner cylindrical faces (normals toward the axis), coaxial bores of an assembly
 * along a hole axis, bearing faces at the ends of a joint. Coordinates: part frame for the meshes, assembly frame
 * (matrix of the occurrence, column-major 4×4) for the results.
 */

export type V3 = [number, number, number];

export interface HoleFace {
  face: number;
  /** Point on the axis, unit direction, radius (part frame). */
  p: V3;
  d: V3;
  r: number;
  /** Extent along d from p. */
  a0: number;
  a1: number;
}

export interface Placed {
  key: string;
  mesh: MeshPayload;
  matrix: readonly number[];
}

const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const len = (a: readonly number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
export const applyPoint = (m: readonly number[], p: readonly number[]): V3 => [0, 1, 2].map((i) => m[i]! * p[0]! + m[4 + i]! * p[1]! + m[8 + i]! * p[2]! + m[12 + i]!) as V3;
export const applyDir = (m: readonly number[], d: readonly number[]): V3 => [0, 1, 2].map((i) => m[i]! * d[0]! + m[4 + i]! * d[1]! + m[8 + i]! * d[2]!) as V3;
/** Inverse of a rigid transform (rotation + translation). */
export function invertRigid(m: readonly number[]): number[] {
  const r = [m[0]!, m[4]!, m[8]!, 0, m[1]!, m[5]!, m[9]!, 0, m[2]!, m[6]!, m[10]!, 0, 0, 0, 0, 1];
  const t = applyDir(r, [m[12]!, m[13]!, m[14]!]);
  r[12] = -t[0];
  r[13] = -t[1];
  r[14] = -t[2];
  return r;
}

const holeCache = new WeakMap<MeshPayload, Map<number, HoleFace | null>>();

/** Inner cylindrical face (hole) of the mesh, or null (planar, other surface, outer cylinder: shaft, boss). */
export function holeFace(m: MeshPayload, face: number): HoleFace | null {
  let c = holeCache.get(m);
  if (!c) holeCache.set(m, (c = new Map()));
  if (c.has(face)) return c.get(face)!;
  let out: HoleFace | null = null;
  const cyl = face >= 0 && face < m.faceGroups.length / 3 ? cylinderOfFace(m, face) : null;
  if (cyl && cyl.r > 0.2) {
    const start = m.faceGroups[face * 3]!;
    const count = m.faceGroups[face * 3 + 1]!;
    let a0 = Infinity;
    let a1 = -Infinity;
    let inward = 0;
    for (const v of new Set(m.indices.subarray(start, start + count))) {
      const q: V3 = [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
      const n: V3 = [m.normals[v * 3]!, m.normals[v * 3 + 1]!, m.normals[v * 3 + 2]!];
      const a = dot(sub(q, cyl.p), cyl.d);
      a0 = Math.min(a0, a);
      a1 = Math.max(a1, a);
      // Radial vector from the axis to the vertex: a hole's normal points back toward the axis.
      const rad = sub(sub(q, cyl.p), cyl.d.map((x) => x * a));
      inward += dot(n, rad) < 0 ? 1 : -1;
    }
    if (inward > 0 && a1 - a0 > 1e-3) out = { face, p: cyl.p, d: cyl.d, r: cyl.r, a0, a1 };
  }
  c.set(face, out);
  return out;
}

/** All the holes of a mesh. */
export function holeFaces(m: MeshPayload): HoleFace[] {
  const out: HoleFace[] = [];
  for (let f = 0; f < m.faceGroups.length / 3; f++) {
    const h = holeFace(m, f);
    if (h) out.push(h);
  }
  return out;
}

/** Hole axis in the assembly frame. */
export function worldAxis(h: HoleFace, matrix: readonly number[]): { p: V3; d: V3 } {
  const d = applyDir(matrix, h.d);
  const l = len(d);
  return { p: applyPoint(matrix, h.p), d: [d[0] / l, d[1] / l, d[2] / l] };
}

/** Is the world line (p, d) on the axis? */
export function onAxis(axis: { p: V3; d: V3 }, p: V3, d: V3, tol = 0.01): boolean {
  if (len(cross(axis.d, d)) > 1e-4) return false;
  const w = sub(p, axis.p);
  return len(cross(w, axis.d)) <= tol;
}

/** Bores of all the occurrences on the axis, as intervals of t = (x − axis.p)·axis.d. */
export function coaxialBores(placed: Placed[], axis: { p: V3; d: V3 }): Bore[] {
  const out: Bore[] = [];
  for (const o of placed) {
    for (const h of holeFaces(o.mesh)) {
      const w = worldAxis(h, o.matrix);
      if (!onAxis(axis, w.p, w.d)) continue;
      const e0 = applyPoint(o.matrix, h.p.map((x, i) => x + h.d[i]! * h.a0));
      const e1 = applyPoint(o.matrix, h.p.map((x, i) => x + h.d[i]! * h.a1));
      const t0 = dot(sub(e0, axis.p), axis.d);
      const t1 = dot(sub(e1, axis.p), axis.d);
      out.push({ occ: o.key, face: h.face, r: h.r, t0: Math.min(t0, t1), t1: Math.max(t0, t1) });
    }
  }
  return out;
}

/**
 * Planar face of an occurrence lying in the plane t of the axis, with its outer normal along `outward` (world):
 * bearing face of a head, a washer or a nut. -1 if none.
 */
export function seatFace(o: Placed, axis: { p: V3; d: V3 }, t: number, outward: V3): number {
  let best = -1;
  for (let f = 0; f < o.mesh.faceGroups.length / 3; f++) {
    const pl = planarFace(o.mesh, f);
    if (!pl) continue;
    const n = applyDir(o.matrix, pl.n);
    if (dot(n, outward) < 0.999 * len(n)) continue;
    const at = dot(sub(applyPoint(o.matrix, pl.p), axis.p), axis.d);
    if (Math.abs(at - t) <= 0.01) {
      best = f;
      break;
    }
  }
  return best;
}

/**
 * Other holes like the picked one on the same part: same radius, parallel axis, same entry plane (same face of a
 * hole pattern). Returns the hole faces, the picked one first.
 */
export function similarHoles(m: MeshPayload, picked: HoleFace): HoleFace[] {
  const same = holeFaces(m).filter((h) => {
    if (Math.abs(h.r - picked.r) > 0.01 || len(cross(h.d, picked.d)) > 1e-4) return false;
    // Same extent along the axis (same entry and exit planes): projected on the picked axis.
    const s = Math.sign(dot(h.d, picked.d));
    const base = dot(sub(h.p, picked.p), picked.d);
    const lo = base + Math.min(s * h.a0, s * h.a1);
    const hi = base + Math.max(s * h.a0, s * h.a1);
    return Math.abs(lo - picked.a0) <= 0.01 && Math.abs(hi - picked.a1) <= 0.01;
  });
  // One entry per axis (a hole split into several faces counts once).
  const out: HoleFace[] = [picked];
  for (const h of same) if (!out.some((o) => len(cross(sub(h.p, o.p), o.d)) <= 0.01)) out.push(h);
  return out;
}
