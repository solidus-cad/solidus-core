import type { MeshSource } from "../src/engine/index.ts";

/**
 * Closed prism of a star-shaped polygon (counter-clockwise, seen from +Z), extruded from z = 0 to `h`: one face per
 * side, plus bottom and top, as the kernel gives them (vertices duplicated per face, outward winding).
 */
export function prism(poly: [number, number][], h: number): MeshSource {
  const pos: number[] = [];
  const idx: number[] = [];
  const groups: number[] = [];
  const face = (verts: [number, number, number][], tris: [number, number, number][]) => {
    const base = pos.length / 3;
    const start = idx.length;
    for (const v of verts) pos.push(...v);
    for (const t of tris) idx.push(base + t[0], base + t[1], base + t[2]);
    groups.push(start, idx.length - start, groups.length / 3);
  };
  const n = poly.length;
  const fan = (rev: boolean) => Array.from({ length: n - 2 }, (_, i): [number, number, number] => (rev ? [0, i + 2, i + 1] : [0, i + 1, i + 2]));
  face(poly.map(([x, y]) => [x, y, 0]), fan(true));
  face(poly.map(([x, y]) => [x, y, h]), fan(false));
  for (let i = 0; i < n; i++) {
    const [ax, ay] = poly[i]!, [bx, by] = poly[(i + 1) % n]!;
    face([[ax, ay, 0], [bx, by, 0], [bx, by, h], [ax, ay, h]], [[0, 1, 2], [0, 2, 3]]);
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), faceGroups: Int32Array.from(groups) };
}

/** L profile: a 40 × 10 foot and a 10 × 30 leg, 20 thick (faces: 0 bottom z = 0, 1 top, 2… sides from (0, 0)). */
export const L_PROFILE: [number, number][] = [
  [0, 0],
  [40, 0],
  [40, 10],
  [10, 10],
  [10, 30],
  [0, 30],
];

export const box = (x: number, y: number, z: number): MeshSource => prism([[0, 0], [x, 0], [x, y], [0, y]], z);
