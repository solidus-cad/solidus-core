import { describe, expect, it } from "vitest";
import {
  Bvh,
  candidates,
  flatFaces,
  isBore,
  latticeField,
  latticeMesh,
  layDown,
  layout,
  meshVolume,
  overhangs,
  printMesh,
  rotated,
  bounds,
  Side,
  smallHoles,
  volume,
  wallThickness,
  apply,
  type V3,
} from "../src/engine/index.ts";
import { box, L_PROFILE, prism } from "./shapes.ts";

const L = () => printMesh(prism(L_PROFILE, 20));
const close = (a: V3, b: V3) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));

describe("orientation", () => {
  it("lays a face on the plate: its normal goes to −Z, exact on the axes", () => {
    close(apply(layDown([1, 0, 0]), [1, 0, 0]), [0, 0, -1]);
    close(apply(layDown([0, 0, 1]), [0, 0, 1]), [0, 0, -1]);
    const n: V3 = [0.6, 0, 0.8];
    close(apply(layDown(n), n), [0, 0, -1]);
    expect(layDown([0, 1, 0]).every((v) => Number.isInteger(v))).toBe(true);
  });

  it("L part: the flat faces, largest first", () => {
    const faces = flatFaces(L());
    expect(faces).toHaveLength(8);
    // The long side (40 × 20), then the profile (40 × 10 + 10 × 20, twice).
    expect(faces[0]!.area).toBeCloseTo(800, 6);
    expect(faces[1]!.area).toBeCloseTo(600, 6);
  });

  it("L part: proposes it lying flat (no support, lowest), every candidate measured", () => {
    const list = candidates(L(), 45, "support");
    expect(list.length).toBeGreaterThanOrEqual(6);
    const best = list[0]!;
    expect(Math.abs(best.down[2])).toBeCloseTo(1, 9);
    expect(best.supportVolume).toBe(0);
    expect(best.height).toBeCloseTo(20, 6);
    expect(best.bedArea).toBeCloseTo(600, 6);
    // Standing on the end of the leg: the top of the foot is a 30 × 20 ceiling, 20 above the plate.
    const upside = list.find((c) => c.down[1] > 0.999)!;
    expect(upside.overhangArea).toBeCloseTo(600, 3);
    expect(upside.supportVolume).toBeCloseTo(12000, 0);
    // By height: the same (20 mm); by contact: the long side on the plate.
    expect(candidates(L(), 45, "height")[0]!.height).toBeCloseTo(20, 6);
    expect(candidates(L(), 45, "contact")[0]!.bedArea).toBeCloseTo(800, 6);
  });
});

describe("overhangs", () => {
  it("classes the triangles with the critical angle, the lowest face on the plate", () => {
    const m = L();
    const r = overhangs(m, [0, 1, 0], 45);
    expect(r.height).toBeCloseTo(30, 6);
    expect(r.bedArea).toBeCloseTo(200, 6);
    // Face 5 (side from (40,10) to (10,10)): top of the foot, a ceiling in this orientation.
    for (let k = 0; k < m.face.length; k++) {
      if (m.face[k] === 4) expect(r.side[k]).toBe(Side.Overhang);
      if (m.face[k] === 0) expect(r.side[k]).toBe(Side.Ok);
    }
  });

  it("a face 30° under the horizontal is printable at 45°, an overhang at 20°", () => {
    // Profile with a slope whose outward normal is (cos 30°, −sin 30°): with Y up, n·up = −0.5.
    const t = Math.tan((60 * Math.PI) / 180);
    const m = printMesh(prism([[0, 0], [10, 0], [10 + 10 / t, 10], [0, 10]], 5));
    expect(overhangs(m, [0, -1, 0], 45).overhangArea).toBe(0);
    const r = overhangs(m, [0, -1, 0], 20);
    expect(r.overhangArea).toBeCloseTo(0.5 * 5 * Math.hypot(10, 10 / t), 4);
    expect(r.bedArea).toBeCloseTo(50, 4);
  });
});

describe("walls and holes", () => {
  it("L part: walls of 10 mm, none under 5", () => {
    const m = L();
    const thin = wallThickness(m, 12);
    expect(thin.min).toBeCloseTo(10, 3);
    expect(thin.thinArea).toBeGreaterThan(0);
    expect(wallThickness(m, 5).thinArea).toBe(0);
  });

  it("a 0.6 mm rib is thinner than 0.8", () => {
    const m = printMesh(box(20, 0.6, 10));
    const r = wallThickness(m, 0.8);
    expect(r.min).toBeCloseTo(0.6, 4);
    expect(r.thinArea).toBeGreaterThan(2 * 20 * 10 - 1);
  });

  it("a bore has its normal towards the axis, a boss away from it", () => {
    const c = { face: 0, p: [0, 0, 0] as V3, d: [0, 0, 1] as V3, r: 1 };
    expect(isBore(c, [1, 0, 3], [-1, 0, 0])).toBe(true);
    expect(isBore(c, [1, 0, 3], [1, 0, 0])).toBe(false);
    // Faces of a box are not cylinders: the list of small holes stays empty without cylinders.
    expect(smallHoles(L(), [], 2)).toEqual([]);
  });
});

describe("plate", () => {
  it("L part laid on its side: on the plate at height 0, copies in rows, centered", () => {
    const m = L();
    const r = layDown([0, -1, 0]);
    const lay = layout(m, r, { width: 100, depth: 100, copies: 3, gap: 5 });
    expect(lay.size.map((x) => +x.toFixed(6))).toEqual([40, 20, 30]);
    expect(lay.matrices).toHaveLength(3);
    // Two per row (40 + 5 + 40 ≤ 100), two rows.
    const at = (i: number) => {
      const t = lay.matrices[i]!;
      const pts = Array.from({ length: m.positions.length / 3 }, (_, v): V3 => {
        const x = m.positions[v * 3]!, y = m.positions[v * 3 + 1]!, z = m.positions[v * 3 + 2]!;
        return [t[0]! * x + t[4]! * y + t[8]! * z + t[12]!, t[1]! * x + t[5]! * y + t[9]! * z + t[13]!, t[2]! * x + t[6]! * y + t[10]! * z + t[14]!];
      });
      return { zmin: Math.min(...pts.map((p) => p[2])), xmin: Math.min(...pts.map((p) => p[0])), ymin: Math.min(...pts.map((p) => p[1])) };
    };
    expect(at(0).zmin).toBeCloseTo(0, 6);
    expect(at(0).xmin).toBeCloseTo(-42.5, 6);
    expect(at(1).xmin).toBeCloseTo(2.5, 6);
    expect(at(2).ymin).toBeCloseTo(-22.5 + 25, 6);
    expect(lay.overflow).toBe(false);
    expect(layout(m, r, { width: 30, depth: 30, copies: 1, gap: 5 }).overflow).toBe(true);
  });

  it("rotated mesh keeps its volume", () => {
    const m = L();
    expect(volume(m)).toBeCloseTo(40 * 10 * 20 + 10 * 20 * 20, 3);
    expect(volume(rotated(m, layDown([0.6, 0, 0.8])))).toBeCloseTo(volume(m), 1);
  });
});

describe("lattice", () => {
  it("fields: zero on the strut skin, the gyroid sheet through the origin", () => {
    expect(latticeField("cubic", [0, 0, 0], 5, 1)).toBeCloseTo(-0.5, 9);
    expect(latticeField("cubic", [2.5, 2.5, 0], 5, 1)).toBeCloseTo(2.5 - 0.5, 9);
    expect(latticeField("octet", [1, 1, 0], 4, 1)).toBeCloseTo(-0.5, 9);
    expect(latticeField("gyroid", [0, 0, 0], 5, 1)).toBeCloseTo(-0.5, 9);
  });

  it("cube with a shell and a cubic lattice: closed mesh, lighter than the solid, heavier than the shell", () => {
    const m = printMesh(box(20, 20, 20));
    const bvh = new Bvh(m);
    const lat = latticeMesh(m, { kind: "cubic", pitch: 5, thickness: 1.5, shell: 1, maxCells: 48 }, bvh);
    // Closed: every edge shared by exactly two triangles, in opposite directions.
    const edges = new Map<string, number>();
    for (let i = 0; i < lat.indices.length; i += 3)
      for (let c = 0; c < 3; c++) {
        const a = lat.indices[i + c]!, b = lat.indices[i + ((c + 1) % 3)]!;
        edges.set(`${a},${b}`, (edges.get(`${a},${b}`) ?? 0) + 1);
      }
    let bad = 0;
    for (const [k, n] of edges) {
      const [a, b] = k.split(",");
      if (n !== 1 || edges.get(`${b},${a}`) !== 1) bad++;
    }
    expect(edges.size).toBeGreaterThan(1000);
    expect(bad).toBe(0);
    const v = meshVolume(lat.positions, lat.indices);
    expect(v).toBeLessThan(8000 * 0.75);
    expect(v).toBeGreaterThan(8000 - 18 ** 3);
    const b = bounds({ ...m, positions: lat.positions, indices: lat.indices });
    expect(b.min[0]).toBeGreaterThan(-lat.step);
    expect(b.max[0]).toBeLessThan(20 + lat.step);
  });

  it("open gyroid (no shell) of the L part, then octet", () => {
    const m = L();
    for (const kind of ["gyroid", "octet"] as const) {
      const lat = latticeMesh(m, { kind, pitch: 8, thickness: 1.2, shell: 0, maxCells: 40 });
      const v = meshVolume(lat.positions, lat.indices);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(volume(m) * 0.6);
    }
  });
});
