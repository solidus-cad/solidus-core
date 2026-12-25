import { beforeAll, describe, expect, it } from "vitest";
import { SKETCH_AXIS_H, SKETCH_AXIS_V, SKETCH_ORIGIN, emptySketch, type SketchData, type SkGeometry, type SkPattern } from "@solidus-cad/sdk";
import { SketchSolver, analyzeProfiles, deletePattern, explodePattern, expandPatterns, withoutPatternCopies } from "../src/index.ts";

let solver: SketchSolver;
beforeAll(async () => {
  solver = await SketchSolver.create();
});

const pt = (g: SkGeometry[], id: string) => g.find((x) => x.id === id) as { x: number; y: number };
const copies = (g: SkGeometry[], pattern: string) => g.filter((x) => x.pattern === pattern);

/** Flange: outer circle Ø100 at the origin, hole Ø10 on a Ø70 bolt circle, repeated `count` times around the origin. */
function flange(count = "6"): SketchData {
  const s = emptySketch();
  s.geometry = [
    { id: "C", type: "circle", c: SKETCH_ORIGIN, r: 50 },
    { id: "hc", type: "point", x: 36, y: 1 },
    { id: "h", type: "circle", c: "hc", r: 4 },
  ];
  s.constraints = [{ id: "on", type: "pointOnCurve", point: "hc", curve: SKETCH_AXIS_H }];
  s.dimensions = [
    { id: "dC", type: "diameter", a: "C", value: "100", driving: true },
    { id: "dh", type: "diameter", a: "h", value: "10", driving: true },
    { id: "pcd", type: "distance", a: SKETCH_ORIGIN, b: "hc", value: "R", driving: true },
  ];
  s.patterns = [{ id: "P", type: "circular", items: ["h"], count, center: SKETCH_ORIGIN, angle: "360" }];
  return s;
}

describe("live sketch patterns", () => {
  it("circular: 6 holes evenly around the centre, closed profile with 6 holes", () => {
    const r = solver.solve(flange(), { scope: new Map([["R", 35]]) });
    expect(r.ok).toBe(true);
    expect(r.dof).toBe(0);
    const circles = copies(r.geometry, "P").filter((g) => g.type === "circle");
    expect(circles).toHaveLength(5);
    for (const [k, c] of circles.entries()) {
      if (c.type !== "circle") throw new Error();
      expect(c.r).toBeCloseTo(5, 6);
      const o = pt(r.geometry, c.c);
      const a = ((k + 1) * Math.PI) / 3;
      expect(o.x).toBeCloseTo(35 * Math.cos(a), 6);
      expect(o.y).toBeCloseTo(35 * Math.sin(a), 6);
    }
    const p = analyzeProfiles(r.geometry);
    expect(p.regions).toHaveLength(1);
    expect(p.regions[0]!.holes).toHaveLength(6);
    expect(p.selfIntersecting).toBe(false);
  });

  it("follows the source and the parameters, and regenerates when the count changes", () => {
    const s = flange("N");
    let r = solver.solve(s, { scope: new Map([["R", 35], ["N", 6]]) });
    s.geometry = r.geometry;
    expect(copies(s.geometry, "P").filter((g) => g.type === "circle")).toHaveLength(5);
    // Fewer instances, other radius: the former copies are dropped, the remaining ones moved.
    r = solver.solve(s, { scope: new Map([["R", 40], ["N", 4]]) });
    const circles = copies(r.geometry, "P").filter((g) => g.type === "circle");
    expect(circles).toHaveLength(3);
    expect(copies(r.geometry, "P").filter((g) => g.type === "point")).toHaveLength(3);
    const first = circles[0]!;
    if (first.type !== "circle") throw new Error();
    expect(pt(r.geometry, first.c).x).toBeCloseTo(0, 6);
    expect(pt(r.geometry, first.c).y).toBeCloseTo(40, 6);
    expect(analyzeProfiles(r.geometry).regions[0]!.holes).toHaveLength(4);
  });

  it("partial angle: from the original to the last instance; reverse turns the other way", () => {
    const s = flange("3");
    s.patterns = [{ id: "P", type: "circular", items: ["h"], count: "3", center: SKETCH_ORIGIN, angle: "90", reverse: true }];
    const r = solver.solve(s, { scope: new Map([["R", 30]]) });
    const centres = copies(r.geometry, "P").filter((g) => g.type === "point");
    expect(pt(centres, centres[1]!.id).x).toBeCloseTo(0, 6);
    expect(pt(centres, centres[1]!.id).y).toBeCloseTo(-30, 6);
  });

  it("linear: along a slanted line, by pitch or by total length", () => {
    const s = emptySketch();
    s.geometry = [
      { id: "a", type: "point", x: 0, y: 0 },
      { id: "b", type: "point", x: 3, y: 4 },
      { id: "dir", type: "line", p1: "a", p2: "b", construction: true },
      { id: "q1", type: "point", x: 10, y: 0 },
      { id: "q2", type: "point", x: 12, y: 0 },
      { id: "q3", type: "point", x: 11, y: 2 },
      { id: "e1", type: "line", p1: "q1", p2: "q2" },
      { id: "e2", type: "line", p1: "q2", p2: "q3" },
      { id: "e3", type: "line", p1: "q3", p2: "q1" },
    ];
    const pat: SkPattern = { id: "L", type: "linear", items: ["e1", "e2", "e3"], count: "4", direction: "dir", spacing: "pitch * 2" };
    s.patterns = [pat];
    let r = solver.solve(s, { scope: new Map([["pitch", 5]]) });
    // Shared points stay shared: 3 points and 3 lines per copy.
    expect(copies(r.geometry, "L").filter((g) => g.type === "point")).toHaveLength(9);
    expect(copies(r.geometry, "L").filter((g) => g.type === "line")).toHaveLength(9);
    expect(pt(r.geometry, "L~3~q1").x).toBeCloseTo(10 + 30 * 0.6, 6);
    expect(pt(r.geometry, "L~3~q1").y).toBeCloseTo(30 * 0.8, 6);
    expect(analyzeProfiles(r.geometry).regions).toHaveLength(4);
    s.patterns = [{ ...pat, spacing: "30", spacingMode: "total", direction: SKETCH_AXIS_V }];
    r = solver.solve(s);
    expect(pt(r.geometry, "L~3~q1").x).toBeCloseTo(10, 6);
    expect(pt(r.geometry, "L~3~q1").y).toBeCloseTo(30, 6);
    expect(pt(r.geometry, "L~1~q1").y).toBeCloseTo(10, 6);
  });

  it("reports invalid expressions and counts without failing the sketch", () => {
    const s = flange("0");
    let r = solver.solve(s, { scope: new Map([["R", 35]]) });
    expect(r.ok).toBe(true);
    expect(r.dimensionErrors.P).toMatch(/nombre/);
    s.patterns![0] = { ...s.patterns![0]!, count: "unknownParam" } as SkPattern;
    r = solver.solve(s, { scope: new Map([["R", 35]]) });
    expect(r.dimensionErrors.P).toBeDefined();
    expect(copies(r.geometry, "P")).toHaveLength(0);
  });

  it("older sketches without patterns solve exactly as before", () => {
    const s = flange();
    delete s.patterns;
    const r = solver.solve(s, { scope: new Map([["R", 35]]) });
    expect(r.geometry.map((g) => g.id)).toEqual(["C", "hc", "h"]);
    expect(Object.keys(r.dimensionErrors)).toHaveLength(0);
  });

  it("constraints on copies are ignored; copy points used by own geometry are held", () => {
    const s = flange();
    s.geometry = solver.solve(s, { scope: new Map([["R", 35]]) }).geometry;
    const copyCentre = (s.geometry.find((g) => g.id === "P~2~h") as { c: string }).c;
    s.geometry.push({ id: "own", type: "line", p1: SKETCH_ORIGIN, p2: copyCentre, construction: true });
    s.constraints.push({ id: "bad", type: "horizontal", a: "P~1~h" });
    s.dimensions.push({ id: "badDim", type: "diameter", a: "P~1~h", value: "3", driving: true });
    const stripped = withoutPatternCopies(s);
    expect(stripped.held.has(copyCentre)).toBe(true);
    expect(stripped.sketch.constraints.map((c) => c.id)).not.toContain("bad");
    expect(stripped.sketch.dimensions.map((d) => d.id)).not.toContain("badDim");
    const r = solver.solve(s, { scope: new Map([["R", 35]]) });
    expect(r.ok).toBe(true);
    expect(r.dimensionErrors).toEqual({});
    expect(pt(r.geometry, copyCentre).y).toBeCloseTo(35 * Math.sin((2 * Math.PI) / 3), 6);
  });

  it("explode keeps the copies as plain geometry; delete removes them", () => {
    const s = flange();
    s.geometry = solver.solve(s, { scope: new Map([["R", 35]]) }).geometry;
    const a = structuredClone(s);
    explodePattern(a, "P");
    expect(a.patterns).toBeUndefined();
    expect(a.geometry.filter((g) => g.type === "circle")).toHaveLength(7);
    expect(a.geometry.some((g) => g.pattern)).toBe(false);
    const r = solver.solve(a, { scope: new Map([["R", 35]]) });
    expect(r.geometry.filter((g) => g.type === "circle")).toHaveLength(7);
    const b = structuredClone(s);
    deletePattern(b, "P");
    expect(b.geometry.filter((g) => g.type === "circle")).toHaveLength(2);
  });

  it("a pattern can repeat the copies of an earlier one", () => {
    const g: SkGeometry[] = [{ id: "p", type: "point", x: 10, y: 0 }];
    const out = expandPatterns(
      g,
      [
        { id: "A", type: "linear", items: ["p"], count: "2", direction: SKETCH_AXIS_H, spacing: "5" },
        { id: "B", type: "linear", items: ["p", "A~1~p"], count: "3", direction: SKETCH_AXIS_V, spacing: "5" },
      ],
      new Map(),
    );
    expect(out.geometry.filter((x) => x.type === "point")).toHaveLength(6);
  });
});

describe("live sketch mirror (symmetry constraints)", () => {
  it("the copy follows the original and the axis", () => {
    const s = emptySketch();
    s.geometry = [
      { id: "a1", type: "point", x: 0, y: -50 },
      { id: "a2", type: "point", x: 0, y: 50 },
      { id: "ax", type: "line", p1: "a1", p2: "a2", construction: true },
      { id: "c", type: "point", x: 20, y: 5 },
      { id: "k", type: "circle", c: "c", r: 3 },
      { id: "c2", type: "point", x: -20, y: 5 },
      { id: "k2", type: "circle", c: "c2", r: 3 },
    ];
    s.constraints = [
      { id: "s", type: "symmetric", a: "c", b: "c2", axis: "ax" },
      { id: "e", type: "equal", a: "k", b: "k2" },
      { id: "fa", type: "fix", point: "a1" },
    ];
    s.dimensions = [
      { id: "x", type: "horizontalDistance", a: SKETCH_ORIGIN, b: "c", value: "30", driving: true },
      { id: "r", type: "radius", a: "k", value: "6", driving: true },
      { id: "t", type: "horizontalDistance", a: "a1", b: "a2", value: "10", driving: true },
    ];
    const r = solver.solve(s);
    expect(r.ok).toBe(true);
    const c = pt(r.geometry, "c");
    const c2 = pt(r.geometry, "c2");
    const k2 = r.geometry.find((g) => g.id === "k2") as { r: number };
    expect(k2.r).toBeCloseTo(6, 6);
    // Mirror about the tilted axis: the midpoint lies on the axis, the chord is perpendicular to it.
    const a1 = pt(r.geometry, "a1");
    const a2 = pt(r.geometry, "a2");
    const ux = a2.x - a1.x;
    const uy = a2.y - a1.y;
    expect((c2.x - c.x) * ux + (c2.y - c.y) * uy).toBeCloseTo(0, 5);
    const mx = (c.x + c2.x) / 2 - a1.x;
    const my = (c.y + c2.y) / 2 - a1.y;
    expect(mx * uy - my * ux).toBeCloseTo(0, 5);
  });
});
