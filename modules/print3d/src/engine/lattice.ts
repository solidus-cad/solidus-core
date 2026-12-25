import { Bvh } from "./bvh.ts";
import type { V3 } from "./geom.ts";
import { bounds, type PrintMesh } from "./mesh.ts";

/**
 * Simple lattice infill: the inside of the part, apart from a shell kept along its skin, is replaced by a periodic
 * lattice (cubic struts, octet truss or approximate gyroid sheet) of a given pitch and thickness. The result is a mesh
 * (iso-surface of a sampled field, marching tetrahedra), to be exported for printing: it is not a B-rep.
 *
 * Field (negative = material): max(part, min(shell, lattice)), with
 *  - part: signed distance to the skin (inside: negative), from the crossings of a ray per grid column;
 *  - shell: distance to the skin minus the shell thickness;
 *  - lattice: distance to the struts minus half the thickness, or |gyroid| scaled to a distance.
 */

export type LatticeKind = "cubic" | "octet" | "gyroid";

export interface LatticeOptions {
  kind: LatticeKind;
  /** Cell size (mm). */
  pitch: number;
  /** Strut diameter or sheet thickness (mm). */
  thickness: number;
  /** Thickness of the skin kept solid (mm, 0: open lattice). */
  shell: number;
  /** Largest number of grid steps along an axis (resolution / time trade-off). */
  maxCells?: number;
}

export interface LatticeMesh {
  positions: Float32Array;
  indices: Uint32Array;
  /** Grid step used (mm). */
  step: number;
}

const frac = (x: number) => x - Math.floor(x);
/** Distance to the nearest multiple of `a`. */
const toGrid = (x: number, a: number) => {
  const f = frac(x / a);
  return a * Math.min(f, 1 - f);
};

/** Struts of the octet truss in a unit cell: face diagonals and edges of the inner octahedron. */
const OCTET: [V3, V3][] = (() => {
  const segs: [V3, V3][] = [];
  for (const axis of [0, 1, 2])
    for (const side of [0, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      const p = (a: number, b: number): V3 => {
        const q: V3 = [0, 0, 0];
        q[axis] = side;
        q[u] = a;
        q[v] = b;
        return q;
      };
      segs.push([p(0, 0), p(1, 1)], [p(1, 0), p(0, 1)]);
    }
  const centers: V3[] = [
    [0.5, 0.5, 0],
    [0.5, 0.5, 1],
    [0.5, 0, 0.5],
    [0.5, 1, 0.5],
    [0, 0.5, 0.5],
    [1, 0.5, 0.5],
  ];
  for (let i = 0; i < centers.length; i++)
    for (let j = i + 1; j < centers.length; j++) {
      const a = centers[i]!, b = centers[j]!;
      // Opposite face centers are not neighbors.
      if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.9) segs.push([a, b]);
    }
  return segs;
})();

function segDist(p: V3, a: V3, b: V3): number {
  const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)));
  return Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t, p[2] - a[2] - ab[2] * t);
}

/** Lattice field at a point (mm; negative inside the struts or the sheet). */
export function latticeField(kind: LatticeKind, p: V3, pitch: number, thickness: number): number {
  const r = thickness / 2;
  if (kind === "cubic") {
    const dx = toGrid(p[0], pitch), dy = toGrid(p[1], pitch), dz = toGrid(p[2], pitch);
    return Math.min(Math.hypot(dy, dz), Math.hypot(dx, dz), Math.hypot(dx, dy)) - r;
  }
  if (kind === "octet") {
    const q: V3 = [frac(p[0] / pitch), frac(p[1] / pitch), frac(p[2] / pitch)];
    let d = Infinity;
    for (const [a, b] of OCTET) d = Math.min(d, segDist(q, a, b));
    return d * pitch - r;
  }
  // Gyroid: |g| over its mean gradient (≈ 1.1 × 2π / pitch) approximates the distance to the mid-surface.
  const k = (2 * Math.PI) / pitch;
  const x = p[0] * k, y = p[1] * k, z = p[2] * k;
  const g = Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x);
  return Math.abs(g) / (1.1 * k) - r;
}

/** Cube corners (i, j, k offsets) and its split into six tetrahedra around the diagonal 0–6. */
const CORNERS: V3[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];
const TETS = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
];

export function latticeMesh(m: PrintMesh, o: LatticeOptions, bvh: Bvh = new Bvh(m)): LatticeMesh {
  const { min, max } = bounds(m);
  const ext = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const cells = o.maxCells ?? 96;
  const step = Math.max(Math.min(o.thickness / 2.5, o.pitch / 6), ext / cells);
  const lo: V3 = [min[0] - step, min[1] - step, min[2] - step];
  const n = [0, 1, 2].map((a) => Math.ceil((max[a]! - min[a]! + 2 * step) / step) + 1) as V3;
  const [nx, ny, nz] = n;
  const id = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  const field = new Float32Array(nx * ny * nz);
  const cap = Math.max(o.shell, 0) + 2 * step;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      // Column ray, slightly off the grid lines so that it does not run along the edges of the mesh.
      const x = lo[0] + i * step + step * 1.37e-4, y = lo[1] + j * step + step * 2.71e-4;
      const hits = bvh.crossings([x, y, lo[2] - step], [0, 0, 1]).map((t) => lo[2] - step + t);
      let h = 0;
      for (let k = 0; k < nz; k++) {
        const p: V3 = [lo[0] + i * step, lo[1] + j * step, lo[2] + k * step];
        while (h < hits.length && hits[h]! <= p[2]) h++;
        const inside = h % 2 === 1;
        const d = bvh.distance(p, cap);
        const part = inside ? -d : d;
        const lat = latticeField(o.kind, p, o.pitch, o.thickness);
        field[id(i, j, k)] = Math.max(part, o.shell > 0 ? Math.min(d - o.shell, lat) : lat);
      }
    }
  return { ...isoSurface(field, n, lo, step), step };
}

/** Iso-surface 0 of a sampled field, by marching tetrahedra (welded vertices, outward winding). */
export function isoSurface(field: Float32Array, [nx, ny, nz]: V3, lo: V3, step: number): { positions: Float32Array; indices: Uint32Array } {
  const pos: number[] = [];
  const idx: number[] = [];
  const edges = new Map<number, number>();
  const total = nx * ny * nz;
  const point = (g: number): V3 => {
    const i = g % nx, j = Math.floor(g / nx) % ny, k = Math.floor(g / (nx * ny));
    return [lo[0] + i * step, lo[1] + j * step, lo[2] + k * step];
  };
  const cut = (a: number, b: number): number => {
    const key = a < b ? a * total + b : b * total + a;
    const known = edges.get(key);
    if (known !== undefined) return known;
    const fa = field[a]!, fb = field[b]!;
    const t = fa / (fa - fb);
    const pa = point(a), pb = point(b);
    const v = pos.length / 3;
    pos.push(pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t);
    edges.set(key, v);
    return v;
  };
  /**
   * Triangle oriented with its normal towards the positive side (outside of the material). The winding is decided on the
   * edge midpoints (`mids`, never degenerate), then applied to the cut vertices: it does not depend on where they fall.
   */
  const tri = (v: [number, number, number], mids: [V3, V3, V3], towards: V3) => {
    const [A, B, C] = mids;
    const nrm = [(B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])];
    if (nrm[0]! * towards[0] + nrm[1]! * towards[1] + nrm[2]! * towards[2] < 0) idx.push(v[0], v[2], v[1]);
    else idx.push(v[0], v[1], v[2]);
  };
  const mid = (a: number, b: number): V3 => {
    const pa = point(a), pb = point(b);
    return [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
  };
  for (let k = 0; k + 1 < nz; k++)
    for (let j = 0; j + 1 < ny; j++)
      for (let i = 0; i + 1 < nx; i++) {
        const g = CORNERS.map(([a, b, c]) => ((k + c) * ny + (j + b)) * nx + (i + a));
        let neg = 0;
        for (const v of g) if (field[v]! < 0) neg++;
        if (neg === 0 || neg === 8) continue;
        for (const tet of TETS) {
          const v = tet.map((c) => g[c]!);
          const inside = v.filter((x) => field[x]! < 0);
          const outside = v.filter((x) => field[x]! >= 0);
          if (!inside.length || !outside.length) continue;
          const mean = (list: number[]): V3 => {
            const s: V3 = [0, 0, 0];
            for (const x of list) {
              const q = point(x);
              s[0] += q[0] / list.length;
              s[1] += q[1] / list.length;
              s[2] += q[2] / list.length;
            }
            return s;
          };
          const a = mean(inside), b = mean(outside);
          const towards: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          if (inside.length === 1 || outside.length === 1) {
            const [one, rest] = inside.length === 1 ? [inside[0]!, outside] : [outside[0]!, inside];
            tri([cut(one, rest[0]!), cut(one, rest[1]!), cut(one, rest[2]!)], [mid(one, rest[0]!), mid(one, rest[1]!), mid(one, rest[2]!)], towards);
          } else {
            const [a0, a1] = inside as [number, number];
            const [b0, b1] = outside as [number, number];
            const q = [cut(a0, b0), cut(a0, b1), cut(a1, b1), cut(a1, b0)] as const;
            const c = [mid(a0, b0), mid(a0, b1), mid(a1, b1), mid(a1, b0)] as const;
            tri([q[0], q[1], q[2]], [c[0], c[1], c[2]], towards);
            tri([q[0], q[2], q[3]], [c[0], c[2], c[3]], towards);
          }
        }
      }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** Enclosed volume of a closed triangle mesh (mm³). */
export function meshVolume(positions: Float32Array, indices: Uint32Array): number {
  let v = 0;
  const P = (i: number): V3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  for (let t = 0; t < indices.length; t += 3) {
    const a = P(indices[t]!), b = P(indices[t + 1]!), c = P(indices[t + 2]!);
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v / 6;
}
