import { apply, cross, len, type M3, type V3 } from "./geom.ts";

/**
 * Triangles of the printed part (part coordinates): those of the displayed mesh of the kernel, solid bodies only.
 * `face[k]`: face of triangle k (index into the `faceGroups` of the mesh, -1 without), `body[k]`: index of its body.
 */
export interface PrintMesh {
  positions: Float32Array;
  indices: Uint32Array;
  face: Int32Array;
  body: Int32Array;
  /** Identifiers of the bodies (`body[k]` indexes this list). */
  bodyIds: string[];
}

/** Subset of the kernel `MeshPayload` read here. */
export interface MeshSource {
  positions: Float32Array;
  indices: Uint32Array;
  faceGroups: Int32Array;
  bodies?: { id: string; faces: [number, number]; kind?: "solid" | "surface" | "mesh"; consumed?: boolean }[];
}

/**
 * Printable triangles of a kernel mesh: the faces of the solid bodies (closed volumes) and of the imported meshes, not
 * the surfaces nor the bodies used by a feature. `hidden`: identifiers of bodies hidden by the user, left out too.
 */
export function printMesh(m: MeshSource, hidden: ReadonlySet<string> = new Set()): PrintMesh {
  const groups = m.faceGroups.length / 3;
  const bodies = m.bodies?.length ? m.bodies : [{ id: "", faces: [0, groups] as [number, number] }];
  const idx: number[] = [];
  const face: number[] = [];
  const body: number[] = [];
  const bodyIds: string[] = [];
  for (const b of bodies) {
    if (("kind" in b && b.kind === "surface") || ("consumed" in b && b.consumed) || hidden.has(b.id)) continue;
    const bi = bodyIds.push(b.id) - 1;
    for (let f = b.faces[0]; f < b.faces[0] + b.faces[1] && f < groups; f++) {
      const start = m.faceGroups[f * 3]!, count = m.faceGroups[f * 3 + 1]!;
      for (let i = start; i + 2 < start + count; i += 3) {
        idx.push(m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!);
        face.push(f);
        body.push(bi);
      }
    }
  }
  return { positions: m.positions, indices: Uint32Array.from(idx), face: Int32Array.from(face), body: Int32Array.from(body), bodyIds };
}

export const triCount = (m: PrintMesh): number => m.indices.length / 3;

export const vertex = (m: { positions: Float32Array }, i: number): V3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];

/** Corners of triangle k. */
export function corners(m: PrintMesh, k: number): [V3, V3, V3] {
  return [vertex(m, m.indices[k * 3]!), vertex(m, m.indices[k * 3 + 1]!), vertex(m, m.indices[k * 3 + 2]!)];
}

/** Twice the area vector of triangle k (normal × 2·area, from the winding of the kernel: outward). */
export function areaVector(m: PrintMesh, k: number): V3 {
  const [a, b, c] = corners(m, k);
  return cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
}

export function triArea(m: PrintMesh, k: number): number {
  return len(areaVector(m, k)) / 2;
}

/** Same triangles, vertices rotated (build orientation, before the translation onto the plate). */
export function rotated(m: PrintMesh, r: M3): PrintMesh {
  const p = new Float32Array(m.positions.length);
  for (let i = 0; i < p.length; i += 3) {
    const v = apply(r, [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]);
    p[i] = v[0];
    p[i + 1] = v[1];
    p[i + 2] = v[2];
  }
  return { ...m, positions: p };
}

/** Bounds of the vertices used by the triangles. */
export function bounds(m: PrintMesh): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.indices.length; i++) {
    const v = m.indices[i]! * 3;
    for (let c = 0; c < 3; c++) {
      const x = m.positions[v + c]!;
      if (x < min[c]!) min[c] = x;
      if (x > max[c]!) max[c] = x;
    }
  }
  return { min, max };
}

/** Enclosed volume (divergence theorem; mm³), meaningful for closed solids. */
export function volume(m: PrintMesh): number {
  let v = 0;
  for (let k = 0; k < triCount(m); k++) {
    const [a, b, c] = corners(m, k);
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v / 6;
}
