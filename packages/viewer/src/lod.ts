import type { MeshPayload } from "@solidus-cad/sdk";

/**
 * Levels of detail of a part mesh, for the display of large assemblies (assembly-layer.ts): the fine level is the
 * mesh itself; the medium and coarse ones are made here by vertex clustering on a grid (cell = a fraction of the
 * diagonal of the part). Vertices that fall into the same cell are merged; the triangles that collapse are dropped.
 * A cell takes one position for all the faces (no crack between neighbouring faces) and one normal per face (sharp
 * edges stay sharp). Display only: picking, snapping and sections keep the fine mesh.
 */
export interface LodMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

/** Cells across the diagonal of the part, per level (1: medium, 2: coarse). */
export const LOD_CELLS = [0, 24, 8] as const;
/** Below this many triangles a part keeps its mesh at every level: too small to gain anything. */
export const LOD_MIN_TRIANGLES = 400;

/**
 * Projected diameter (pixels) under which a part goes to the medium, then the coarse level; `HYSTERESIS`: a part
 * goes back to a finer level only 20 % above the threshold, so that a zoom near a threshold does not flicker.
 */
export const LOD_PIXELS = [0, 180, 60] as const;
export const LOD_HYSTERESIS = 1.2;

/** Level (0 fine, 1 medium, 2 coarse) for a part `px` pixels across, coming from level `prev`. */
export function lodLevel(px: number, prev: number): number {
  let level = 0;
  for (let l = 1; l < LOD_PIXELS.length; l++) {
    // Leaving a coarser level needs the threshold plus the hysteresis margin.
    const limit = prev >= l ? LOD_PIXELS[l]! * LOD_HYSTERESIS : LOD_PIXELS[l]!;
    if (px < limit) level = l;
  }
  return level;
}

/** Simplified mesh, `cells` across the diagonal; null if it would not save at least a quarter of the triangles. */
export function simplifyMesh(m: Pick<MeshPayload, "positions" | "normals" | "indices" | "faceGroups">, cells: number): LodMesh | null {
  const pos = m.positions;
  const nv = pos.length / 3;
  const nt = m.indices.length / 3;
  if (nt < LOD_MIN_TRIANGLES || nv === 0) return null;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++)
    for (let k = 0; k < 3; k++) {
      const v = pos[3 * i + k]!;
      if (v < lo[k]!) lo[k] = v;
      if (v > hi[k]!) hi[k] = v;
    }
  const diag = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  if (!(diag > 0)) return null;
  const size = diag / cells;
  const dims = [0, 1, 2].map((k) => Math.max(1, Math.floor((hi[k]! - lo[k]!) / size) + 1));
  // Cell of each vertex, and the mean position of every cell (all faces together).
  const cellOf = new Int32Array(nv);
  const cellIndex = new Map<number, number>();
  const sums: number[] = [];
  for (let i = 0; i < nv; i++) {
    const c = [0, 1, 2].map((k) => Math.min(dims[k]! - 1, Math.floor((pos[3 * i + k]! - lo[k]!) / size)));
    const key = (c[2]! * dims[1]! + c[1]!) * dims[0]! + c[0]!;
    let ci = cellIndex.get(key);
    if (ci === undefined) {
      ci = cellIndex.size;
      cellIndex.set(key, ci);
      sums.push(0, 0, 0, 0);
    }
    cellOf[i] = ci;
    sums[4 * ci]! += pos[3 * i]!;
    sums[4 * ci + 1]! += pos[3 * i + 1]!;
    sums[4 * ci + 2]! += pos[3 * i + 2]!;
    sums[4 * ci + 3]! += 1;
  }
  // Face of each triangle (faceGroups: start, count in `indices`, identifier), -1 outside any group.
  const faceOf = new Int32Array(nt).fill(-1);
  const g = m.faceGroups;
  for (let k = 0; k + 2 < g.length; k += 3) {
    const start = g[k]! / 3;
    const end = (g[k]! + g[k + 1]!) / 3;
    for (let t = start; t < end && t < nt; t++) faceOf[t] = k / 3;
  }
  // Output vertex: one per (cell, face), the normal averaged over the face's vertices in the cell.
  const outIndex = new Map<string, number>();
  const outPos: number[] = [];
  const outNor: number[] = [];
  const vertex = (i: number, face: number): number => {
    const ci = cellOf[i]!;
    const key = `${ci}:${face}`;
    let o = outIndex.get(key);
    if (o === undefined) {
      o = outIndex.size;
      outIndex.set(key, o);
      const n = sums[4 * ci + 3]!;
      outPos.push(sums[4 * ci]! / n, sums[4 * ci + 1]! / n, sums[4 * ci + 2]! / n);
      outNor.push(0, 0, 0);
    }
    outNor[3 * o]! += m.normals[3 * i]!;
    outNor[3 * o + 1]! += m.normals[3 * i + 1]!;
    outNor[3 * o + 2]! += m.normals[3 * i + 2]!;
    return o;
  };
  const idx: number[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < nt; t++) {
    const a = m.indices[3 * t]!;
    const b = m.indices[3 * t + 1]!;
    const c = m.indices[3 * t + 2]!;
    if (cellOf[a] === cellOf[b] || cellOf[b] === cellOf[c] || cellOf[a] === cellOf[c]) continue; // collapsed
    const f = faceOf[t]!;
    const va = vertex(a, f);
    const vb = vertex(b, f);
    const vc = vertex(c, f);
    // Two triangles of a face merged into the same one: drawn once.
    const sorted = [va, vb, vc].sort((x, y) => x - y).join(",");
    if (seen.has(sorted)) continue;
    seen.add(sorted);
    idx.push(va, vb, vc);
  }
  if (idx.length / 3 > nt * 0.75) return null;
  for (let o = 0; o < outNor.length; o += 3) {
    const l = Math.hypot(outNor[o]!, outNor[o + 1]!, outNor[o + 2]!) || 1;
    outNor[o]! /= l;
    outNor[o + 1]! /= l;
    outNor[o + 2]! /= l;
  }
  return { positions: new Float32Array(outPos), normals: new Float32Array(outNor), indices: new Uint32Array(idx) };
}
