import { Bvh } from "./bvh.ts";
import { dot, layDown, norm, type V3 } from "./geom.ts";
import { areaVector, triCount, type PrintMesh } from "./mesh.ts";
import { overhangs } from "./overhang.ts";

/**
 * Orientations offered on the plate: a short, fixed list of candidates (the six axis directions and the largest flat
 * faces laid on the plate), each measured with the same plain rules (overhang area, support volume, height, area on
 * the plate) and sorted by the criterion the user picks. No search and no optimization: every candidate and every
 * figure is shown, the user decides.
 */

export type Criterion = "support" | "height" | "contact";

export interface Candidate {
  /** Part direction laid on the plate (outward normal of the face that touches it). */
  down: V3;
  /** Face of the mesh laid on the plate (-1: axis direction). */
  face: number;
  overhangArea: number;
  supportVolume: number;
  height: number;
  bedArea: number;
}

/** Flat faces of the mesh: face index, outward normal, area (mm²), largest first. */
export function flatFaces(m: PrintMesh): { face: number; normal: V3; area: number }[] {
  const acc = new Map<number, { sum: V3; area: number; flat: boolean; first: V3 | null }>();
  for (let k = 0; k < triCount(m); k++) {
    const f = m.face[k]!;
    const av = areaVector(m, k);
    const a2 = Math.hypot(...av);
    if (a2 < 1e-12) continue;
    const n: V3 = [av[0] / a2, av[1] / a2, av[2] / a2];
    const e = acc.get(f) ?? { sum: [0, 0, 0] as V3, area: 0, flat: true, first: null };
    if (e.first && dot(e.first, n) < 0.9999) e.flat = false;
    e.first ??= n;
    e.sum = [e.sum[0] + av[0], e.sum[1] + av[1], e.sum[2] + av[2]];
    e.area += a2 / 2;
    acc.set(f, e);
  }
  return [...acc.entries()]
    .filter(([, e]) => e.flat)
    .map(([face, e]) => ({ face, normal: norm(e.sum), area: e.area }))
    .sort((a, b) => b.area - a.area);
}

const AXES: V3[] = [
  [0, 0, -1],
  [0, 0, 1],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
];

/** Number of flat faces tried, largest first. */
const MAX_FACES = 24;

/** Same order for the same figures: the criterion, then the others as tie-breakers (1 % or 0.1 mm apart). */
export function compare(a: Candidate, b: Candidate, by: Criterion): number {
  const near = (x: number, y: number, abs: number) => Math.abs(x - y) <= Math.max(abs, 0.01 * Math.max(Math.abs(x), Math.abs(y)));
  const keys: [number, number, number][] =
    by === "height"
      ? [[a.height, b.height, 0.1], [a.supportVolume, b.supportVolume, 1], [-a.bedArea, -b.bedArea, 1]]
      : by === "contact"
        ? [[-a.bedArea, -b.bedArea, 1], [a.supportVolume, b.supportVolume, 1], [a.height, b.height, 0.1]]
        : [[a.supportVolume, b.supportVolume, 1], [a.overhangArea, b.overhangArea, 1], [a.height, b.height, 0.1]];
  for (const [x, y, abs] of keys) if (!near(x, y, abs)) return x - y;
  return 0;
}

/** Candidates measured with the critical angle and sorted by the criterion (first: the orientation proposed). */
export function candidates(m: PrintMesh, angleDeg = 45, by: Criterion = "support", bvh: Bvh = new Bvh(m)): Candidate[] {
  const dirs: { down: V3; face: number }[] = [];
  const known = (d: V3) => dirs.some((x) => dot(x.down, d) > Math.cos((0.5 * Math.PI) / 180));
  for (const f of flatFaces(m).slice(0, MAX_FACES)) if (!known(f.normal)) dirs.push({ down: f.normal, face: f.face });
  for (const a of AXES) if (!known(a)) dirs.push({ down: a, face: -1 });
  const out = dirs.map(({ down, face }) => {
    const r = overhangs(m, down, angleDeg, bvh);
    return { down, face, overhangArea: r.overhangArea, supportVolume: r.supportVolume, height: r.height, bedArea: r.bedArea };
  });
  return out.sort((a, b) => compare(a, b, by));
}

export { layDown };
