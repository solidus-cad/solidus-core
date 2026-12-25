import type { V3 } from "./geom.ts";
import { triCount, type PrintMesh } from "./mesh.ts";

/**
 * Bounding volume hierarchy of the triangles of a mesh: nearest hit of a ray, distance to the surface (bounded).
 * Median split along the longest axis, leaves of a few triangles.
 */
export class Bvh {
  /** 9 coordinates per triangle. */
  private readonly tri: Float64Array;
  /** Triangle order of the leaves. */
  private readonly order: Uint32Array;
  /** Per node: min xyz, max xyz. */
  private readonly box: number[] = [];
  /** Per node: [left child, right child] or, for a leaf, [-1 - first, count]. */
  private readonly link: number[] = [];

  constructor(m: PrintMesh) {
    const n = triCount(m);
    this.tri = new Float64Array(n * 9);
    for (let k = 0; k < n; k++)
      for (let c = 0; c < 3; c++) {
        const v = m.indices[k * 3 + c]! * 3;
        this.tri[k * 9 + c * 3] = m.positions[v]!;
        this.tri[k * 9 + c * 3 + 1] = m.positions[v + 1]!;
        this.tri[k * 9 + c * 3 + 2] = m.positions[v + 2]!;
      }
    this.order = Uint32Array.from({ length: n }, (_, i) => i);
    if (n) this.build(0, n);
  }

  private centroid(k: number, axis: number): number {
    const t = this.tri;
    return t[k * 9 + axis]! + t[k * 9 + 3 + axis]! + t[k * 9 + 6 + axis]!;
  }

  private build(first: number, count: number): number {
    const node = this.link.length / 2;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = first; i < first + count; i++) {
      const k = this.order[i]!;
      for (let v = 0; v < 3; v++)
        for (let a = 0; a < 3; a++) {
          const x = this.tri[k * 9 + v * 3 + a]!;
          if (x < lo[a]!) lo[a] = x;
          if (x > hi[a]!) hi[a] = x;
        }
    }
    this.box.push(...lo, ...hi);
    this.link.push(0, 0);
    if (count <= 4) {
      this.link[node * 2] = -1 - first;
      this.link[node * 2 + 1] = count;
      return node;
    }
    const axis = hi[0]! - lo[0]! >= hi[1]! - lo[1]! && hi[0]! - lo[0]! >= hi[2]! - lo[2]! ? 0 : hi[1]! - lo[1]! >= hi[2]! - lo[2]! ? 1 : 2;
    const part = Array.from(this.order.subarray(first, first + count)).sort((a, b) => this.centroid(a, axis) - this.centroid(b, axis));
    this.order.set(part, first);
    const half = count >> 1;
    const left = this.build(first, half);
    const right = this.build(first + half, count - half);
    this.link[node * 2] = left;
    this.link[node * 2 + 1] = right;
    return node;
  }

  /** Entry distance of a ray into the box of a node (Infinity: missed). */
  private boxHit(node: number, o: V3, inv: V3, tmax: number): number {
    let t0 = 0, t1 = tmax;
    for (let a = 0; a < 3; a++) {
      let n = (this.box[node * 6 + a]! - o[a]!) * inv[a]!;
      let f = (this.box[node * 6 + 3 + a]! - o[a]!) * inv[a]!;
      if (n > f) [n, f] = [f, n];
      if (n > t0) t0 = n;
      if (f < t1) t1 = f;
      if (t0 > t1) return Infinity;
    }
    return t0;
  }

  /** Möller–Trumbore: distance along the ray, or Infinity. */
  private triHit(k: number, o: V3, d: V3): number {
    const t = this.tri, b = k * 9;
    const e1x = t[b + 3]! - t[b]!, e1y = t[b + 4]! - t[b + 1]!, e1z = t[b + 5]! - t[b + 2]!;
    const e2x = t[b + 6]! - t[b]!, e2y = t[b + 7]! - t[b + 1]!, e2z = t[b + 8]! - t[b + 2]!;
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-14) return Infinity;
    const inv = 1 / det;
    const sx = o[0] - t[b]!, sy = o[1] - t[b + 1]!, sz = o[2] - t[b + 2]!;
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < -1e-9 || u > 1 + 1e-9) return Infinity;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < -1e-9 || u + v > 1 + 1e-9) return Infinity;
    return (e2x * qx + e2y * qy + e2z * qz) * inv;
  }

  /** Nearest hit beyond `tmin` (unit or not direction: distances in units of `d`); `skip`: triangle ignored. */
  raycast(o: V3, d: V3, tmin = 1e-6, tmax = Infinity, skip = -1): { t: number; tri: number } | null {
    if (!this.link.length) return null;
    const inv: V3 = [1 / d[0], 1 / d[1], 1 / d[2]];
    let best = tmax, hit = -1;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (this.boxHit(node, o, inv, best) === Infinity) continue;
      const l = this.link[node * 2]!;
      if (l < 0) {
        const first = -1 - l, count = this.link[node * 2 + 1]!;
        for (let i = first; i < first + count; i++) {
          const k = this.order[i]!;
          if (k === skip) continue;
          const t = this.triHit(k, o, d);
          if (t > tmin && t < best) {
            best = t;
            hit = k;
          }
        }
      } else stack.push(l, this.link[node * 2 + 1]!);
    }
    return hit < 0 ? null : { t: best, tri: hit };
  }

  /** Every crossing of the ray (distances, sorted), for inside / outside tests along a line. */
  crossings(o: V3, d: V3): number[] {
    const out: number[] = [];
    if (!this.link.length) return out;
    const inv: V3 = [1 / d[0], 1 / d[1], 1 / d[2]];
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (this.boxHit(node, o, inv, Infinity) === Infinity && !this.inside(node, o)) continue;
      const l = this.link[node * 2]!;
      if (l < 0) {
        const first = -1 - l, count = this.link[node * 2 + 1]!;
        for (let i = first; i < first + count; i++) {
          const t = this.triHit(this.order[i]!, o, d);
          if (Number.isFinite(t)) out.push(t);
        }
      } else stack.push(l, this.link[node * 2 + 1]!);
    }
    out.sort((a, b) => a - b);
    // Hits on a shared edge are counted once.
    return out.filter((t, i) => i === 0 || t - out[i - 1]! > 1e-7);
  }

  private inside(node: number, p: V3): boolean {
    for (let a = 0; a < 3; a++) if (p[a]! < this.box[node * 6 + a]! || p[a]! > this.box[node * 6 + 3 + a]!) return false;
    return true;
  }

  private boxDist2(node: number, p: V3): number {
    let s = 0;
    for (let a = 0; a < 3; a++) {
      const lo = this.box[node * 6 + a]!, hi = this.box[node * 6 + 3 + a]!;
      const e = p[a]! < lo ? lo - p[a]! : p[a]! > hi ? p[a]! - hi : 0;
      s += e * e;
    }
    return s;
  }

  /** Distance from a point to the surface, capped at `max` (returns `max` when farther). */
  distance(p: V3, max: number): number {
    if (!this.link.length) return max;
    let best = max * max;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (this.boxDist2(node, p) >= best) continue;
      const l = this.link[node * 2]!;
      if (l < 0) {
        const first = -1 - l, count = this.link[node * 2 + 1]!;
        for (let i = first; i < first + count; i++) {
          const d2 = pointTri2(p, this.tri, this.order[i]! * 9);
          if (d2 < best) best = d2;
        }
      } else stack.push(l, this.link[node * 2 + 1]!);
    }
    return Math.sqrt(best);
  }
}

/** Squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5). */
function pointTri2(p: V3, t: Float64Array, b: number): number {
  const ax = t[b]!, ay = t[b + 1]!, az = t[b + 2]!;
  const abx = t[b + 3]! - ax, aby = t[b + 4]! - ay, abz = t[b + 5]! - az;
  const acx = t[b + 6]! - ax, acy = t[b + 7]! - ay, acz = t[b + 8]! - az;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (u: number, v: number) => {
    const x = ax + abx * u + acx * v - p[0], y = ay + aby * u + acy * v - p[1], z = az + abz * u + acz * v - p[2];
    return x * x + y * y + z * z;
  };
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = p[0] - t[b + 3]!, bpy = p[1] - t[b + 4]!, bpz = p[2] - t[b + 5]!;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cpx = p[0] - t[b + 6]!, cpy = p[1] - t[b + 7]!, cpz = p[2] - t[b + 8]!;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const denom = 1 / (va + vb + vc);
  return at(vb * denom, vc * denom);
}
