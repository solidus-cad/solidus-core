import { beforeAll, describe, expect, it } from "vitest";
import { SKETCH_ORIGIN, emptySketch, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver, diagnoseSketch, sketchEntityNames } from "../src/index.ts";

let solver: SketchSolver;
beforeAll(async () => {
  solver = await SketchSolver.create();
});

/** Rectangle O-b-c-d, horizontal L1/L3, vertical L2/L4, width 50 and height 30. */
function rect(): SketchData {
  const s = emptySketch();
  s.geometry = [
    { id: "b", type: "point", x: 48, y: 1 },
    { id: "c", type: "point", x: 52, y: 31 },
    { id: "d", type: "point", x: -2, y: 29 },
    { id: "L1", type: "line", p1: SKETCH_ORIGIN, p2: "b" },
    { id: "L2", type: "line", p1: "b", p2: "c" },
    { id: "L3", type: "line", p1: "c", p2: "d" },
    { id: "L4", type: "line", p1: "d", p2: SKETCH_ORIGIN },
  ];
  s.constraints = [
    { id: "h1", type: "horizontal", a: "L1" },
    { id: "h2", type: "horizontal", a: "L3" },
    { id: "v1", type: "vertical", a: "L2" },
    { id: "v2", type: "vertical", a: "L4" },
  ];
  s.dimensions = [
    { id: "w", type: "distance", a: "L1", value: "50", driving: true },
    { id: "h", type: "distance", a: "L2", value: "30", driving: true },
  ];
  return s;
}

describe("diagnoseSketch", () => {
  it("finds nothing on a fully constrained rectangle", () => {
    const d = diagnoseSketch(solver, rect());
    expect(d.ok).toBe(true);
    expect(d.groups).toEqual([]);
    expect(d.dof).toBe(0);
    expect(d.freePoints).toEqual([]);
  });

  it("names the redundant dimension and the constraints it repeats", () => {
    const s = rect();
    s.dimensions.push({ id: "w2", type: "distance", a: "L3", value: "50", driving: true });
    const d = diagnoseSketch(solver, s);
    expect(d.groups).toHaveLength(1);
    const g = d.groups[0]!;
    expect(g.kind).toBe("redundant");
    expect(g.extra).toBe("w2");
    expect(g.items).toEqual(["v1", "v2", "w", "w2"]);
  });

  it("tells a conflicting dimension apart from a redundant one", () => {
    const s = rect();
    s.dimensions.push({ id: "w2", type: "distance", a: "L3", value: "60", driving: true });
    const d = diagnoseSketch(solver, s);
    expect(d.ok).toBe(false);
    expect(d.groups).toHaveLength(1);
    expect(d.groups[0]).toMatchObject({ kind: "conflicting", extra: "w2", items: ["v1", "v2", "w", "w2"] });
    // The rest of the sketch is consistent and fully constrained.
    expect(d.dof).toBe(0);
  });

  it("finds two horizontals plus a parallel (minimal set of three)", () => {
    const s = rect();
    s.constraints.push({ id: "p", type: "parallel", a: "L1", b: "L3" });
    const d = diagnoseSketch(solver, s);
    expect(d.groups).toEqual([{ kind: "redundant", items: ["h1", "h2", "p"], extra: "p" }]);
  });

  it("diagnoses a circle tangent to two parallel sides with a diameter", () => {
    const base = () => {
      const s = rect();
      s.geometry.push({ id: "o", type: "point", x: 20, y: 14 }, { id: "C1", type: "circle", c: "o", r: 12 });
      s.constraints.push({ id: "t1", type: "tangent", a: "L1", b: "C1" }, { id: "t2", type: "tangent", a: "L3", b: "C1" });
      return s;
    };
    const ok = base();
    ok.dimensions.push({ id: "dia", type: "diameter", a: "C1", value: "30", driving: true });
    const r = diagnoseSketch(solver, ok);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({ kind: "redundant", extra: "dia" });
    // Diameter = gap between the two sides, which comes from the height and the horizontals.
    expect(r.groups[0]!.items).toEqual(["h1", "h2", "t1", "t2", "h", "dia"]);
    // The centre still slides horizontally.
    expect(r.freePoints).toHaveLength(1);
    expect(r.freePoints[0]!.id).toBe("o");
    expect(Math.abs(r.freePoints[0]!.dir!.x)).toBeCloseTo(1, 6);

    const bad = base();
    bad.dimensions.push({ id: "dia", type: "diameter", a: "C1", value: "20", driving: true });
    const k = diagnoseSketch(solver, bad);
    expect(k.groups).toHaveLength(1);
    expect(k.groups[0]!.kind).toBe("conflicting");
    expect(k.groups[0]!.extra).toBe("dia");
    expect(k.groups[0]!.items).toEqual(expect.arrayContaining(["t1", "t2", "dia"]));
  });

  it("lists the free points and their directions", () => {
    const s = rect();
    s.dimensions = [];
    const d = diagnoseSketch(solver, s);
    expect(d.dof).toBe(2);
    const by = new Map(d.freePoints.map((p) => [p.id, p]));
    expect(by.get("b")!.dof).toBe(1);
    expect(Math.abs(by.get("b")!.dir!.x)).toBeCloseTo(1, 6);
    expect(by.get("d")!.dof).toBe(1);
    expect(Math.abs(by.get("d")!.dir!.y)).toBeCloseTo(1, 6);
    expect(by.get("c")!.dof).toBe(2);
  });

  it("reports a free radius and a redundant fix", () => {
    const s = rect();
    s.geometry.push({ id: "o", type: "point", x: 20, y: 14 }, { id: "C1", type: "circle", c: "o", r: 5 });
    s.constraints.push({ id: "f", type: "fix", point: "o" });
    const d = diagnoseSketch(solver, s);
    expect(d.freeRadii).toEqual(["C1"]);
    expect(d.freePoints).toEqual([]);
    const stored = s.geometry;
    s.geometry = solver.solve(s).geometry;
    s.constraints.push({ id: "f2", type: "fix", point: "b" });
    const r = diagnoseSketch(solver, s);
    // Fixing b repeats the horizontal (b.y) and the width (b.x): the width, a dimension, is reported as the extra one.
    expect(r.groups).toEqual([
      { kind: "redundant", items: ["h1", "f2"], extra: "f2" },
      { kind: "redundant", items: ["f2", "w"], extra: "w" },
    ]);
    // Fixed away from where the other constraints want it: in conflict.
    s.geometry = stored;
    const k = diagnoseSketch(solver, s);
    expect(k.groups.map((g) => g.kind)).toEqual(["conflicting", "conflicting"]);
  });

  it("stays fast on about 300 constraints", () => {
    const s = emptySketch();
    for (let i = 0; i < 50; i++) {
      const x = i * 100;
      const q = (k: string) => `${k}_${i}`;
      s.geometry.push(
        { id: q("a"), type: "point", x: x + 1, y: 2 },
        { id: q("b"), type: "point", x: x + 49, y: 1 },
        { id: q("c"), type: "point", x: x + 51, y: 29 },
        { id: q("d"), type: "point", x: x - 1, y: 31 },
        { id: q("l1"), type: "line", p1: q("a"), p2: q("b") },
        { id: q("l2"), type: "line", p1: q("b"), p2: q("c") },
        { id: q("l3"), type: "line", p1: q("c"), p2: q("d") },
        { id: q("l4"), type: "line", p1: q("d"), p2: q("a") },
      );
      s.constraints.push(
        { id: q("h1"), type: "horizontal", a: q("l1") },
        { id: q("h2"), type: "horizontal", a: q("l3") },
        { id: q("v1"), type: "vertical", a: q("l2") },
        { id: q("v2"), type: "vertical", a: q("l4") },
      );
      s.dimensions.push(
        { id: q("w"), type: "distance", a: q("l1"), value: "50", driving: true },
        { id: q("h"), type: "distance", a: q("l2"), value: "30", driving: true },
      );
    }
    s.dimensions.push({ id: "bad", type: "distance", a: "l3_25", value: "70", driving: true });
    // The editor has already solved the sketch (the failed solve of PlaneGCS is the slowest step): result passed on.
    const solved = solver.solve(s);
    expect(solved.ok).toBe(false);
    const d = diagnoseSketch(solver, s, { solved });
    expect(d.groups).toEqual([{ kind: "conflicting", items: ["v1_25", "v2_25", "w_25", "bad"], extra: "bad" }]);
    expect(d.dof).toBe(100); // each rectangle can still move
    console.log(`diagnosis of ${s.constraints.length + s.dimensions.length} items: ${d.ms.toFixed(0)} ms`);
    expect(d.ms).toBeLessThan(1000);
  });

  it("names the elements", () => {
    const names = sketchEntityNames(rect());
    expect(names.get("L3")).toBe("L3");
    expect(names.get("b")).toBe("P1");
    expect(names.get(SKETCH_ORIGIN)).toBe("O");
  });
});
