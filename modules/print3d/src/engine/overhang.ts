import { Bvh } from "./bvh.ts";
import { add, dot, len, norm, type V3 } from "./geom.ts";
import { areaVector, corners, triCount, type PrintMesh } from "./mesh.ts";

/**
 * Overhangs for a build direction, with plain rules (no optimization):
 *  - a triangle lies on the plate when it faces straight down at the lowest height;
 *  - it overhangs when its outward normal points down more steeply than the critical angle allows: with the angle α
 *    measured from the vertical (45° by default), when n·up < −sin α (a ceiling is the worst case, a wall is never);
 *  - the support under it goes straight down to the plate or to the part below; its volume is estimated as the
 *    projected area × that height, sample by sample (no lattice, no gap, no contact pattern: an upper estimate).
 * Everything is computed in the part coordinates: `down` is the part direction that faces the plate.
 */

/** Class of a triangle. */
export const Side = { Ok: 0, Overhang: 1, Bed: 2 } as const;

export interface OverhangResult {
  /** One class per triangle (`Side`). */
  side: Uint8Array;
  /** Projected area of the overhanging triangles (mm²). */
  overhangArea: number;
  /** Estimated support volume (mm³). */
  supportVolume: number;
  /** Area in contact with the plate (mm²). */
  bedArea: number;
  /** Height of the part on the plate (mm). */
  height: number;
}

/** Below this distance from the lowest height, a downward triangle rests on the plate (mm). */
const BED_TOL = 0.02;

/** Largest edge of a support sample (mm): big triangles are split for the height estimate. */
const SAMPLE = 2;

export function overhangs(m: PrintMesh, down: V3, angleDeg = 45, bvh: Bvh = new Bvh(m)): OverhangResult {
  const up = norm([-down[0], -down[1], -down[2]]);
  const n = triCount(m);
  let zmin = Infinity, zmax = -Infinity;
  for (let i = 0; i < m.indices.length; i++) {
    const v = m.indices[i]! * 3;
    const z = m.positions[v]! * up[0] + m.positions[v + 1]! * up[1] + m.positions[v + 2]! * up[2];
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  }
  const limit = -Math.sin((Math.min(89.9, Math.max(0, angleDeg)) * Math.PI) / 180);
  const side = new Uint8Array(n);
  let overhangArea = 0, supportVolume = 0, bedArea = 0;
  const downDir: V3 = [-up[0], -up[1], -up[2]];
  for (let k = 0; k < n; k++) {
    const av = areaVector(m, k);
    const a2 = len(av);
    if (a2 < 1e-12) continue;
    const nz = dot(av, up) / a2;
    const area = a2 / 2;
    if (nz >= limit) continue;
    const pts = corners(m, k);
    const zs = pts.map((p) => dot(p, up) - zmin);
    if (nz < -0.999 && Math.max(...zs) < BED_TOL) {
      side[k] = Side.Bed;
      bedArea += area;
      continue;
    }
    side[k] = Side.Overhang;
    const projected = area * -nz;
    overhangArea += projected;
    // Height under each sample: down to the part below, or to the plate.
    const samples = splitSamples(pts);
    for (const p of samples) {
      const z = dot(p, up) - zmin;
      const hit = bvh.raycast(add(p, downDir, 1e-4), downDir, 1e-4, z + 1, k);
      const h = hit && hit.t < z ? hit.t : z;
      supportVolume += (projected / samples.length) * Math.max(0, h);
    }
  }
  return { side, overhangArea, supportVolume, bedArea, height: zmax - zmin };
}

/** Points spread over a triangle: its centroid, or the centroids of a regular split into s² sub-triangles. */
export function splitSamples([a, b, c]: [V3, V3, V3], size = SAMPLE): V3[] {
  const edge = Math.max(len([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), len([c[0] - b[0], c[1] - b[1], c[2] - b[2]]), len([a[0] - c[0], a[1] - c[1], a[2] - c[2]]));
  const s = Math.min(16, Math.max(1, Math.ceil(edge / size)));
  const out: V3[] = [];
  const at = (u: number, v: number): V3 => [a[0] + (b[0] - a[0]) * u + (c[0] - a[0]) * v, a[1] + (b[1] - a[1]) * u + (c[1] - a[1]) * v, a[2] + (b[2] - a[2]) * u + (c[2] - a[2]) * v];
  for (let i = 0; i < s; i++)
    for (let j = 0; j < s - i; j++) {
      out.push(at((i + 1 / 3) / s, (j + 1 / 3) / s));
      if (i + j < s - 1) out.push(at((i + 2 / 3) / s, (j + 2 / 3) / s));
    }
  return out;
}

/** Unit normal of a triangle (zero vector for a degenerate one). */
export function triNormal(m: PrintMesh, k: number): V3 {
  const av = areaVector(m, k);
  const l = len(av);
  return l > 1e-12 ? [av[0] / l, av[1] / l, av[2] / l] : [0, 0, 0];
}
