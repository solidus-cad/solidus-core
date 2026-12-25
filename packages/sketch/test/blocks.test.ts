import { beforeAll, describe, expect, it } from "vitest";
import { SKETCH_ORIGIN, emptySketch, type SketchData, type SkGeometry } from "@solidus-cad/sdk";
import {
  SketchSolver,
  analyzeProfiles,
  blockCoincidence,
  blockFromFile,
  blockToFile,
  createBlock,
  expandInstanceDeletion,
  explodeInstance,
  importBlock,
  insertBlock,
  instanceAnchor,
  instancePose,
  placeInstance,
  redefineBlock,
  setInstanceProfile,
} from "../src/index.ts";

let solver: SketchSolver;
beforeAll(async () => {
  solver = await SketchSolver.create();
});

const pt = (g: SkGeometry[], id: string) => g.find((x) => x.id === id) as { x: number; y: number };
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** Sketch holding a "rod" block: a line from (0, 0) to (100, 0) with a 100 mm dimension, made from drawn geometry. */
function rodSketch(): SketchData {
  const s = emptySketch();
  s.geometry = [
    { id: "a", type: "point", x: 0, y: 0 },
    { id: "b", type: "point", x: 100, y: 0 },
    { id: "l", type: "line", p1: "a", p2: "b" },
  ];
  s.constraints = [{ id: "h", type: "horizontal", a: "l" }];
  s.dimensions = [{ id: "d", type: "distance", a: "l", value: "100", driving: true }];
  const r = createBlock(s, ["l"], { name: "Rod", base: { x: 0, y: 0 }, id: "rod", instanceId: "k0" });
  if ("error" in r) throw new Error(r.error);
  return s;
}

const apply = (s: SketchData, g: SkGeometry[]) => void (s.geometry = g);

describe("sketch blocks", () => {
  it("makes a block from a selection, in place, with its internal constraints moved into the definition", () => {
    const s = rodSketch();
    expect(s.blocks![0]!.geometry.map((g) => g.id).sort()).toEqual(["a", "b", "l"]);
    expect(s.blocks![0]!.constraints).toHaveLength(1);
    expect(s.blocks![0]!.dimensions).toHaveLength(1);
    expect(s.constraints).toHaveLength(0);
    expect(s.geometry.map((g) => g.id).sort()).toEqual(["k0/@", "k0/a", "k0/b", "k0/l"]);
    // The drawn line was not construction: it stays a profile curve.
    expect(s.instances![0]!.profile).toBe(true);
    expect(s.geometry.find((g) => g.id === "k0/l")!.construction).toBeFalsy();
  });

  it("refuses the origin and geometry already in an instance", () => {
    const s = emptySketch();
    s.geometry = [
      { id: "b", type: "point", x: 10, y: 0 },
      { id: "l", type: "line", p1: SKETCH_ORIGIN, p2: "b" },
    ];
    expect(createBlock(s, ["l"], { name: "x", base: { x: 0, y: 0 } })).toEqual({ error: "origin" });
    const r = rodSketch();
    expect(createBlock(r, ["k0/l"], { name: "x", base: { x: 0, y: 0 } })).toEqual({ error: "instance" });
  });

  it("an instance is a rigid body with three degrees of freedom", () => {
    const s = rodSketch();
    const r0 = solver.solve(s);
    expect(r0.ok).toBe(true);
    expect(r0.dof).toBe(3);
    const i = insertBlock(s, "rod", { x: 50, y: 50, angle: 30, scale: 0.5 }, { id: "k1" })!;
    expect(s.geometry.find((g) => g.id === "k1/l")!.construction).toBe(true);
    expect(pt(s.geometry, "k1/b").x).toBeCloseTo(50 + 50 * Math.cos(Math.PI / 6), 9);
    const r1 = solver.solve(s);
    expect(r1.ok).toBe(true);
    expect(r1.dof).toBe(6);
    // Dragging one end turns the rod about the other, its length does not change.
    const r2 = solver.solve(s, { drag: { points: { "k1/b": { x: 50, y: 100 } } } });
    expect(r2.ok).toBe(true);
    expect(dist(pt(r2.geometry, "k1/a"), pt(r2.geometry, "k1/b"))).toBeCloseTo(50, 6);
    apply(s, r2.geometry);
    expect(instancePose(s, i).scale).toBe(0.5);
  });

  it("moves, turns and scales an instance; its profile option", () => {
    const s = rodSketch();
    insertBlock(s, "rod", { x: 0, y: 0 }, { id: "k1" });
    placeInstance(s, "k1", { x: 10, y: 20, angle: 90 });
    expect(pt(s.geometry, "k1/b").x).toBeCloseTo(10, 9);
    expect(pt(s.geometry, "k1/b").y).toBeCloseTo(120, 9);
    placeInstance(s, "k1", { scale: 2 });
    expect(pt(s.geometry, "k1/b").y).toBeCloseTo(220, 9);
    expect(instancePose(s, s.instances![1]!).angle).toBeCloseTo(90, 9);
    setInstanceProfile(s, "k1", true);
    expect(s.geometry.find((g) => g.id === "k1/l")!.construction).toBeFalsy();
  });

  it("slider-crank of two rod instances: dragging the crank drives the connecting rod", () => {
    const s = rodSketch();
    // k0 = connecting rod (100), k1 = crank (40) pivoting on the origin; the rod end slides on the X axis.
    insertBlock(s, "rod", { x: 0, y: 0, angle: 60, scale: 0.4 }, { id: "k1" });
    let n = 0;
    const id = () => `c${n++}`;
    const merges = [...blockCoincidence(s, [SKETCH_ORIGIN, instanceAnchor("k1")], id), ...blockCoincidence(s, ["k1/b", "k0/a"], id)];
    expect(merges).toEqual([]);
    s.constraints.push({ id: id(), type: "pointOnCurve", point: "k0/b", curve: "axis:H" });
    const r0 = solver.solve(s);
    expect(r0.ok).toBe(true);
    // Rod: 3 dof, crank: 3, minus 2 (pivot) 2 (joint) 1 (slider) = 1 (the crank angle).
    expect(r0.dof).toBe(1);
    apply(s, r0.geometry);
    const crank = pt(s.geometry, "k1/b");
    expect(Math.hypot(crank.x, crank.y)).toBeCloseTo(40, 6);
    // Turn the crank to 90°: crank pin at (0, 40), slider at sqrt(100² - 40²).
    const r1 = solver.solve(s, { drag: { points: { "k1/b": { x: 0, y: 40 } } } });
    expect(r1.ok).toBe(true);
    apply(s, r1.geometry);
    const r2 = solver.solve(s);
    expect(r2.ok).toBe(true);
    apply(s, r2.geometry);
    const pin = pt(s.geometry, "k1/b");
    const slider = pt(s.geometry, "k0/b");
    expect(pin.x).toBeCloseTo(0, 3);
    expect(pin.y).toBeCloseTo(40, 3);
    expect(slider.y).toBeCloseTo(0, 6);
    expect(slider.x).toBeCloseTo(Math.sqrt(100 ** 2 - 40 ** 2), 3);
    expect(dist(pt(s.geometry, "k0/a"), slider)).toBeCloseTo(100, 6);
    expect(dist(pt(s.geometry, instanceAnchor("k1")), pin)).toBeCloseTo(40, 6);
    expect(instancePose(s, s.instances!.find((i) => i.id === "k1")!).angle).toBeCloseTo(90, 3);
  });

  it("editing the definition updates every instance and keeps their constraints", () => {
    const s = rodSketch();
    insertBlock(s, "rod", { x: 0, y: 50 }, { id: "k1" });
    s.constraints.push({ id: "on", type: "pointOnCurve", point: "k1/a", curve: "axis:V" });
    // New definition: an explode-modify-redefine cycle on k0 (rod with a circle at its end).
    explodeInstance(s, "k0");
    expect(s.constraints.some((c) => c.id === "k0/h")).toBe(true);
    expect(s.dimensions.some((d) => d.id === "k0/d")).toBe(true);
    s.geometry.push({ id: "c", type: "circle", c: "k0/b", r: 5 });
    const inst = redefineBlock(s, "rod", ["k0/l", "c"], { x: 0, y: 0 }, { instanceId: "k2" });
    expect(inst && !("error" in inst)).toBe(true);
    const circle = s.geometry.find((g) => g.id === "k1/c");
    expect(circle?.type).toBe("circle");
    expect(pt(s.geometry, (circle as { c: string }).c).y).toBeCloseTo(50, 9);
    expect(s.constraints.some((c) => c.id === "on")).toBe(true);
    const r = solver.solve(s);
    expect(r.ok).toBe(true);
  });

  it("explodes an instance into ordinary entities, with the block dimensions scaled", () => {
    const s = rodSketch();
    insertBlock(s, "rod", { x: 0, y: 0, scale: 2 }, { id: "k1" });
    explodeInstance(s, "k1");
    expect(s.instances!.map((i) => i.id)).toEqual(["k0"]);
    expect(s.geometry.some((g) => g.id === "k1/@")).toBe(false);
    expect(s.geometry.find((g) => g.id === "k1/l")!.instance).toBeUndefined();
    expect(s.dimensions.find((d) => d.id === "k1/d")!.value).toBe("200");
    const r = solver.solve(s);
    expect(r.ok).toBe(true);
    // Exploded rod: 4 dof of a free line, minus horizontal and length = 2, plus 3 for the remaining instance.
    expect(r.dof).toBe(5);
    // A quarter turn: the horizontal of the block comes back vertical; at 30° it does not come back.
    insertBlock(s, "rod", { x: 0, y: 0, angle: 90 }, { id: "k2" });
    insertBlock(s, "rod", { x: 0, y: 0, angle: 30 }, { id: "k3" });
    explodeInstance(s, "k2");
    explodeInstance(s, "k3");
    expect(s.constraints.find((c) => c.id === "k2/h")?.type).toBe("vertical");
    expect(s.constraints.some((c) => c.id === "k3/h")).toBe(false);
    expect(solver.solve(s).ok).toBe(true);
  });

  it("deleting part of an instance deletes the whole instance", () => {
    const s = rodSketch();
    const ids = new Set(["k0/b"]);
    expect(expandInstanceDeletion(s, ids)).toEqual(["k0"]);
    expect([...ids].sort()).toEqual(["k0/@", "k0/a", "k0/b", "k0/l"]);
    expect(s.instances).toEqual([]);
  });

  it("profiles are unchanged: construction instances add no region, profile instances do", () => {
    const s = emptySketch();
    s.geometry = [
      { id: "p1", type: "point", x: 0, y: 0 },
      { id: "p2", type: "point", x: 10, y: 0 },
      { id: "p3", type: "point", x: 10, y: 10 },
      { id: "p4", type: "point", x: 0, y: 10 },
      { id: "l1", type: "line", p1: "p1", p2: "p2" },
      { id: "l2", type: "line", p1: "p2", p2: "p3" },
      { id: "l3", type: "line", p1: "p3", p2: "p4" },
      { id: "l4", type: "line", p1: "p4", p2: "p1" },
    ];
    expect(analyzeProfiles(s.geometry).regions).toHaveLength(1);
    createBlock(s, ["l1", "l2", "l3", "l4"], { name: "Square", base: { x: 0, y: 0 }, id: "sq", instanceId: "q0" });
    expect(analyzeProfiles(s.geometry).regions).toHaveLength(1);
    insertBlock(s, "sq", { x: 50, y: 0 }, { id: "q1" });
    expect(analyzeProfiles(s.geometry).regions).toHaveLength(1);
    setInstanceProfile(s, "q1", true);
    expect(analyzeProfiles(s.geometry).regions).toHaveLength(2);
  });

  it("a block goes to a file and comes back in another sketch", () => {
    const s = rodSketch();
    const text = blockToFile(s.blocks![0]!);
    const b = blockFromFile(text)!;
    expect(b.name).toBe("Rod");
    expect(blockFromFile("{}")).toBeNull();
    const other = emptySketch();
    const added = importBlock(other, b, "imported");
    insertBlock(other, added.id, { x: 0, y: 0 }, { id: "z" });
    expect(other.geometry.filter((g) => g.instance === "z")).toHaveLength(4);
    expect(importBlock(other, b).name).toBe("Rod (2)");
    // Older readers: the stored geometry alone is a valid sketch.
    const plain: SketchData = JSON.parse(JSON.stringify({ ...other, blocks: undefined, instances: undefined }));
    expect(solver.solve(plain).ok).toBe(true);
  });
});
