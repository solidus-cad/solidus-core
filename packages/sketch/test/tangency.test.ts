import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type SketchData, type SkGeometry } from "@solidus-cad/sdk";
import { intersect, pointMap, SketchSolver, trimSketch } from "../src/index.ts";

let solver: SketchSolver;
beforeAll(async () => {
  solver = await SketchSolver.create();
});

let n = 0;
const newId = () => `gen${n++}`;
const geo = (s: SketchData, id: string) => s.geometry.find((g) => g.id === id)! as SkGeometry;

/** Circle of radius 20 at the origin between two horizontal lines tangent to it (y = ±20, slightly off as after solving). */
function slot(gap = 3e-9): SketchData {
  const s = emptySketch();
  s.geometry = [
    { id: "o", type: "point", x: 0, y: 0 },
    { id: "k", type: "circle", c: "o", r: 20 },
    { id: "a1", type: "point", x: -50, y: 20 + gap },
    { id: "a2", type: "point", x: 50, y: 20 + gap },
    { id: "b1", type: "point", x: -50, y: -20 - gap },
    { id: "b2", type: "point", x: 50, y: -20 - gap },
    { id: "top", type: "line", p1: "a1", p2: "a2" },
    { id: "bot", type: "line", p1: "b1", p2: "b2" },
  ];
  s.constraints = [
    { id: "h1", type: "horizontal", a: "top" },
    { id: "h2", type: "horizontal", a: "bot" },
    { id: "t1", type: "tangent", a: "top", b: "k" },
    { id: "t2", type: "tangent", a: "bot", b: "k" },
  ];
  return s;
}

describe("tangency", () => {
  it("finds the single contact point of a tangent line, with or without a tiny gap or overlap", () => {
    for (const gap of [0, 3e-9, -3e-9]) {
      const s = slot(gap);
      const hits = intersect(geo(s, "top"), geo(s, "k"), pointMap(s.geometry));
      expect(hits).toHaveLength(1);
      expect(hits[0]!.x).toBeCloseTo(0, 6);
      expect(hits[0]!.y).toBeCloseTo(20, 6);
    }
  });

  it("finds the contact point of tangent circles (outside and inside)", () => {
    const s = emptySketch();
    s.geometry = [
      { id: "o", type: "point", x: 0, y: 0 },
      { id: "p", type: "point", x: 30 + 2e-9, y: 0 },
      { id: "q", type: "point", x: 10, y: 0 },
      { id: "k", type: "circle", c: "o", r: 20 },
      { id: "out", type: "circle", c: "p", r: 10 },
      { id: "in", type: "circle", c: "q", r: 10 },
    ];
    const pts = pointMap(s.geometry);
    expect(intersect(geo(s, "k"), geo(s, "out"), pts)).toEqual([{ x: 20, y: 0 }]);
    const inner = intersect(geo(s, "k"), geo(s, "in"), pts);
    expect(inner).toHaveLength(1);
    expect(inner[0]!.x).toBeCloseTo(20, 9);
  });

  it("finds the contact point of a spline tangent to a line", () => {
    const s = emptySketch();
    s.geometry = [
      { id: "s0", type: "point", x: -20, y: 0 },
      { id: "s1", type: "point", x: 0, y: 20 },
      { id: "s2", type: "point", x: 20, y: 0 },
      { id: "sp", type: "bspline", poles: ["s0", "s1", "s2"], degree: 2 },
      { id: "l1", type: "point", x: -30, y: 10 },
      { id: "l2", type: "point", x: 30, y: 10 },
      { id: "l", type: "line", p1: "l1", p2: "l2" },
    ];
    const hits = intersect(geo(s, "sp"), geo(s, "l"), pointMap(s.geometry));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.x).toBeCloseTo(0, 5);
    expect(hits[0]!.y).toBeCloseTo(10, 6);
  });

  it("trims a circle between two tangent lines: an arc from contact to contact, solvable without redundancy", () => {
    const before = solver.solve(slot(0));
    expect(before.ok).toBe(true);
    const s = trimSketch({ ...slot(0), geometry: before.geometry }, "k", { x: -20, y: 0 }, newId)!;
    const arcs = s.geometry.filter((g) => g.type === "arc");
    expect(arcs).toHaveLength(1);
    const pts = pointMap(s.geometry);
    const arc = arcs[0] as Extract<SkGeometry, { type: "arc" }>;
    const ends = [pts.get(arc.start)!, pts.get(arc.end)!].map((p) => Math.round(p.y));
    expect(ends.sort()).toEqual([-20, 20]);
    expect(pts.get(arc.start)!.x).toBeCloseTo(0, 5); // right half kept (click on the left)
    const r = solver.solve(s);
    expect(r.ok).toBe(true);
    expect(r.conflicting).toEqual([]);
    expect(r.redundant).toEqual([]);
  });
});

describe("projected arc", () => {
  it("stays fixed without redundant constraints", () => {
    const s = emptySketch();
    const ref = { kind: "edge" as const, p: [0, 0, 0] as [number, number, number], size: 1 };
    s.geometry = [
      { id: "c", type: "point", x: 0, y: 0, projected: ref },
      { id: "a", type: "point", x: 100, y: 0, projected: ref },
      { id: "b", type: "point", x: 0, y: 100, projected: ref },
      { id: "arc", type: "arc", c: "c", start: "a", end: "b", projected: ref },
    ];
    const r = solver.solve(s);
    expect(r.ok).toBe(true);
    expect(r.redundant).toEqual([]);
    expect(r.conflicting).toEqual([]);
    expect(r.dof).toBe(0);
    const b = r.geometry.find((g) => g.id === "b") as { x: number; y: number };
    expect(b.x).toBeCloseTo(0, 9);
    expect(b.y).toBeCloseTo(100, 9);
  });
});
