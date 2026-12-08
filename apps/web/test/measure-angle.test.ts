import { describe, expect, it } from "vitest";
import { angleBetween, anglePolyline, type AngleElement } from "../src/measure-angle.ts";

type V3 = [number, number, number];
const edge = (a: V3, b: V3): AngleElement => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as V3;
  const l = Math.hypot(...d);
  return { kind: "edge", origin: a, dir: [d[0] / l, d[1] / l, d[2] / l], ends: [a, b] };
};
const face = (origin: V3, n: V3): AngleElement => ({ kind: "face", origin, dir: n });

describe("angle measurement", () => {
  it("two edges meeting at a vertex: oriented angle from the vertex", () => {
    const c = Math.cos(Math.PI / 3);
    const s = Math.sin(Math.PI / 3);
    // Inside a regular hexagon: 120°.
    const r = angleBetween(edge([0, 0, 0], [10, 0, 0]), edge([0, 0, 0], [-10 * c, 10 * s, 0]));
    expect(r.angle).toBeCloseTo(120, 6);
    expect(r.supplement).toBeCloseTo(60, 6);
    expect(r.vertex?.at).toEqual([0, 0, 0]);
    const arc = anglePolyline(r.vertex!);
    expect(arc.length).toBeGreaterThan(8);
    expect(Math.hypot(...arc[arc.length - 1]!)).toBeCloseTo(r.vertex!.r, 6);
  });

  it("edges that do not meet: acute angle", () => {
    const r = angleBetween(edge([0, 0, 0], [10, 0, 0]), edge([0, 5, 3], [-10, 15, 3]));
    expect(r.angle).toBeCloseTo(45, 6);
    expect(r.vertex).toBeUndefined();
  });

  it("parallel edges: distance between the lines", () => {
    const r = angleBetween(edge([0, 0, 0], [10, 0, 0]), edge([20, 3, 4], [5, 3, 4]));
    expect(r.parallel).toBe(true);
    expect(r.angle).toBeCloseTo(0, 6);
    expect(r.parallelDistance).toBeCloseTo(5, 6);
  });

  it("two planar faces: angle between planes and between normals", () => {
    // Faces of a 30° wedge: normals at 150°, planes at 30°.
    const a = Math.PI / 6;
    const r = angleBetween(face([0, 0, 0], [0, 0, -1]), face([0, 0, 0], [-Math.sin(a), 0, Math.cos(a)]));
    expect(r.angle).toBeCloseTo(30, 6);
    expect(r.normals).toBeCloseTo(150, 6);
  });

  it("opposite parallel faces: thickness", () => {
    const r = angleBetween(face([1, 2, 0], [0, 0, -1]), face([4, 5, 12], [0, 0, 1]));
    expect(r.parallel).toBe(true);
    expect(r.normals).toBeCloseTo(180, 6);
    expect(r.parallelDistance).toBeCloseTo(12, 6);
  });

  it("perpendicular faces", () => {
    const r = angleBetween(face([0, 0, 0], [1, 0, 0]), face([0, 0, 0], [0, 1, 0]));
    expect(r.perpendicular).toBe(true);
    expect(r.angle).toBeCloseTo(90, 6);
  });

  it("edge and face: angle between the line and the plane", () => {
    const r = angleBetween(edge([0, 0, 0], [10, 0, 10]), face([0, 0, 0], [0, 0, 1]));
    expect(r.angle).toBeCloseTo(45, 6);
    const n = angleBetween(edge([0, 0, 0], [0, 0, 10]), face([0, 0, 0], [0, 0, 1]));
    expect(n.angle).toBeCloseTo(90, 6);
    expect(n.perpendicular).toBe(true);
  });
});
