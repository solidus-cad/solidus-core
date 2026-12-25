import { apply, matrix4, type M3, type V3 } from "./geom.ts";
import { triCount, type PrintMesh } from "./mesh.ts";

/**
 * Build plate: the part, turned by its orientation, laid at height 0 and centered; copies side by side in rows,
 * a gap apart, the whole group centered on the plate. Coordinates of the plate: origin at its center, Z up.
 */

export interface Plate {
  /** Plate size (mm). */
  width: number;
  depth: number;
  copies: number;
  /** Gap between two copies (mm). */
  gap: number;
}

export const DEFAULT_PLATE: Plate = { width: 250, depth: 210, copies: 1, gap: 5 };

export interface Layout {
  /** 4×4 column-major matrices (part → plate), one per copy. */
  matrices: number[][];
  /** Size of the oriented part (mm). */
  size: V3;
  /** The group goes beyond the plate. */
  overflow: boolean;
}

/** Bounds of the part turned by `r`. */
export function orientedBounds(m: PrintMesh, r: M3): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.indices.length; i++) {
    const v = m.indices[i]! * 3;
    const p = apply(r, [m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!]);
    for (let c = 0; c < 3; c++) {
      if (p[c]! < min[c]!) min[c] = p[c]!;
      if (p[c]! > max[c]!) max[c] = p[c]!;
    }
  }
  return { min, max };
}

export function layout(m: PrintMesh, r: M3, plate: Plate): Layout {
  const { min, max } = orientedBounds(m, r);
  const size: V3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const n = Math.max(1, Math.floor(plate.copies));
  // As many per row as the plate width allows (at least one), rows towards the back.
  const perRow = Math.max(1, Math.min(n, Math.floor((plate.width + plate.gap) / (size[0] + plate.gap))));
  const rows = Math.ceil(n / perRow);
  const totalX = perRow * size[0] + (perRow - 1) * plate.gap;
  const totalY = rows * size[1] + (rows - 1) * plate.gap;
  const matrices: number[][] = [];
  for (let c = 0; c < n; c++) {
    const col = c % perRow, row = Math.floor(c / perRow);
    const x = -totalX / 2 + col * (size[0] + plate.gap) - min[0];
    const y = -totalY / 2 + row * (size[1] + plate.gap) - min[1];
    matrices.push(matrix4(r, [x, y, -min[2]]));
  }
  const overflow = totalX > plate.width + 1e-6 || totalY > plate.depth + 1e-6;
  return { matrices, size, overflow };
}

/** Positions of the mesh placed by a column-major 4×4 matrix. */
export function placed(m: { positions: Float32Array }, t: number[]): Float32Array {
  const p = m.positions, out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    out[i] = t[0]! * x + t[4]! * y + t[8]! * z + t[12]!;
    out[i + 1] = t[1]! * x + t[5]! * y + t[9]! * z + t[13]!;
    out[i + 2] = t[2]! * x + t[6]! * y + t[10]! * z + t[14]!;
  }
  return out;
}

type Tri = [number, number, number, number, number, number, number, number, number];

/** Triangles of each body (part coordinates), for the 3MF objects. */
export function bodyTriangles(m: PrintMesh): Tri[][] {
  const out: Tri[][] = m.bodyIds.map(() => []);
  for (let k = 0; k < triCount(m); k++) {
    const t = [] as unknown as Tri;
    for (let c = 0; c < 3; c++) {
      const v = m.indices[k * 3 + c]! * 3;
      t.push(m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!);
    }
    out[m.body[k]!]!.push(t);
  }
  return out;
}

/** Triangles of an indexed mesh (lattice). */
export function indexedTriangles(positions: Float32Array, indices: Uint32Array): Tri[] {
  const out: Tri[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const t = [] as unknown as Tri;
    for (let c = 0; c < 3; c++) {
      const v = indices[i + c]! * 3;
      t.push(positions[v]!, positions[v + 1]!, positions[v + 2]!);
    }
    out.push(t);
  }
  return out;
}

/** Plate outline and a 10 mm grid (pairs of points), at height 0. */
export function plateLines(plate: Plate, cell = 10): Float32Array {
  const w = plate.width / 2, d = plate.depth / 2;
  const out: number[] = [];
  for (let x = -w; x <= w + 1e-6; x += cell) out.push(x, -d, 0, x, d, 0);
  for (let y = -d; y <= d + 1e-6; y += cell) out.push(-w, y, 0, w, y, 0);
  out.push(-w, -d, 0, w, -d, 0, w, -d, 0, w, d, 0, w, d, 0, -w, d, 0, -w, d, 0, -w, -d, 0);
  return Float32Array.from(out);
}
