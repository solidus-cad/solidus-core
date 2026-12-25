import { describe, expect, it } from "vitest";
import { IDENTITY, type ExplodedView } from "@solidus-cad/sdk";
import { explodedMatrices, explodeView, pruneExplodeSteps, stepMoves, type ExplodePart } from "../src/index.ts";

const parts: ExplodePart[] = [
  { key: "base", center: [0, 0, 0] },
  { key: "cover", center: [0, 0, 10] },
  { key: "sub/screw", center: [5, 0, 20] },
  { key: "sub/nut", center: [-5, 0, 20] },
];

const view: ExplodedView = {
  id: "v",
  name: "Éclaté 1",
  steps: [
    { id: "s1", components: ["cover", "sub"], direction: [0, 0, 2], distance: 30 },
    { id: "s2", components: ["sub/screw"], direction: [1, 0, 0], distance: 10 },
  ],
};

describe("exploded view steps", () => {
  it("adds the steps in order, direction normalised", () => {
    const r = explodeView(view, parts);
    expect(r.offsets.get("base")).toBeUndefined();
    expect(r.offsets.get("cover")).toEqual([0, 0, 30]);
    expect(r.offsets.get("sub/nut")).toEqual([0, 0, 30]);
    expect(r.offsets.get("sub/screw")).toEqual([10, 0, 30]);
  });

  it("plays a fractional progress (animation) and stops before later steps", () => {
    const half = explodeView(view, parts, 0.5);
    expect(half.offsets.get("cover")).toEqual([0, 0, 15]);
    expect(half.offsets.get("sub/screw")).toEqual([0, 0, 15]);
    const one = explodeView(view, parts, 1.5);
    expect(one.offsets.get("sub/screw")).toEqual([5, 0, 30]);
    expect(explodeView(view, parts, 0).offsets.size).toBe(0);
  });

  it("gives a trail with one point per step that moved the part", () => {
    const r = explodeView(view, parts);
    expect(r.trails.get("sub/screw")).toEqual([
      [5, 0, 20],
      [5, 0, 50],
      [15, 0, 50],
    ]);
    expect(r.trails.get("cover")).toHaveLength(2);
  });

  it("radial steps move away from the center of the parts", () => {
    const r = explodeView({ steps: [{ id: "r", components: ["sub"], direction: "radial", distance: 10 }] }, parts);
    const o = r.offsets.get("sub/screw")!;
    // Origin (0, 0, 10): the screw at (5, 0, 20) leaves along (1, 0, 2)/√5.
    expect(o[0]).toBeCloseTo(10 / Math.sqrt(5));
    expect(o[2]).toBeCloseTo(20 / Math.sqrt(5));
  });

  it("applies offsets to matrices and prunes vanished occurrences", () => {
    const [a, b] = explodedMatrices(
      [
        { key: "base", matrix: [...IDENTITY] },
        { key: "cover", matrix: [...IDENTITY] },
      ],
      explodeView(view, parts).offsets,
    );
    expect(a!.matrix).toEqual(IDENTITY);
    expect(b!.matrix.slice(12, 15)).toEqual([0, 0, 30]);
    expect(stepMoves("sub", "sub/screw")).toBe(true);
    expect(stepMoves("sub", "subway")).toBe(false);
    expect(pruneExplodeSteps(view, (p) => p !== "cover").steps[0]!.components).toEqual(["sub"]);
  });
});
