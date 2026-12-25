import { Bvh } from "./bvh.ts";
import { add, cross, dot, len, sub, type V3 } from "./geom.ts";
import { corners, triArea, triCount, type PrintMesh } from "./mesh.ts";
import { splitSamples, triNormal } from "./overhang.ts";

/**
 * Minimum wall thickness: from points spread over each triangle, a ray goes into the material, against the outward
 * normal; the distance to the opposite surface is the local thickness (the smallest of the triangle is kept).
 * Holes: cylindrical faces whose material is outside (bores), with a diameter under the limit.
 */

export interface WallResult {
  /** Thickness per triangle (mm, Infinity: the ray left the part without a hit, open mesh). */
  thickness: Float32Array;
  /** Area of the triangles thinner than the limit (mm²). */
  thinArea: number;
  /** Thinnest wall found (mm). */
  min: number;
}

export function wallThickness(m: PrintMesh, limit: number, bvh: Bvh = new Bvh(m)): WallResult {
  const n = triCount(m);
  const thickness = new Float32Array(n).fill(Infinity);
  let thinArea = 0, min = Infinity;
  // Samples about the size of the limit, so that a thin rib narrower than a triangle is still seen.
  const step = Math.max(0.5, limit);
  for (let k = 0; k < n; k++) {
    const nrm = triNormal(m, k);
    if (!nrm[0] && !nrm[1] && !nrm[2]) continue;
    const inward: V3 = [-nrm[0], -nrm[1], -nrm[2]];
    let best = Infinity;
    for (const p of splitSamples(corners(m, k), step)) {
      const hit = bvh.raycast(add(p, inward, 1e-4), inward, 1e-5, best, k);
      if (hit && hit.t + 1e-4 < best) best = hit.t + 1e-4;
    }
    thickness[k] = best;
    if (best < min) min = best;
    if (best < limit) thinArea += triArea(m, k);
  }
  return { thickness, thinArea, min };
}

export interface Cylinder {
  face: number;
  /** Point of the axis, unit direction, radius (mm). */
  p: V3;
  d: V3;
  r: number;
}

/** A cylindrical face is a bore when its outward normal points towards the axis. */
export function isBore(c: Cylinder, point: V3, normal: V3): boolean {
  const rel = sub(point, c.p);
  const radial = sub(rel, [c.d[0] * dot(rel, c.d), c.d[1] * dot(rel, c.d), c.d[2] * dot(rel, c.d)]);
  return dot(radial, normal) < 0;
}

/** One point and the outward normal of a face of the mesh (its largest triangle), null if it has none. */
export function faceSample(m: PrintMesh, face: number): { point: V3; normal: V3 } | null {
  let best = -1, area = 0;
  for (let k = 0; k < triCount(m); k++)
    if (m.face[k] === face) {
      const a = triArea(m, k);
      if (a > area) [best, area] = [k, a];
    }
  if (best < 0) return null;
  const [a, b, c] = corners(m, best);
  const nrm = cross(sub(b, a), sub(c, a));
  const l = len(nrm) || 1;
  return { point: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3], normal: [nrm[0] / l, nrm[1] / l, nrm[2] / l] };
}

/** Bores of a diameter under `minDiameter`, smallest first. */
export function smallHoles(m: PrintMesh, cylinders: readonly Cylinder[], minDiameter: number): { face: number; diameter: number }[] {
  const out: { face: number; diameter: number }[] = [];
  for (const c of cylinders) {
    if (2 * c.r >= minDiameter) continue;
    const s = faceSample(m, c.face);
    if (s && isBore(c, s.point, s.normal)) out.push({ face: c.face, diameter: 2 * c.r });
  }
  return out.sort((a, b) => a.diameter - b.diameter);
}
