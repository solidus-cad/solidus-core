// Pull (core/part/pull.cpp) through the WASM kernel: one segment = extrusion, a pulled body face, and a jug handle in
// three segments closed on the hollow body up to its outer face.
import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

/** Rectangle [u0, u1] × [v0, v1] of a base plane, offset along its normal. */
function rect(base: "XY" | "YZ", offset: string, u0: number, v0: number, u1: number, v1: number): SketchData {
  const s = emptySketch(base);
  s.plane.offset = offset;
  s.geometry = [
    { id: "A", type: "point", x: u0, y: v0 },
    { id: "B", type: "point", x: u1, y: v0 },
    { id: "C", type: "point", x: u1, y: v1 },
    { id: "D", type: "point", x: u0, y: v1 },
    { id: "q1", type: "line", p1: "A", p2: "B" },
    { id: "q2", type: "line", p1: "B", p2: "C" },
    { id: "q3", type: "line", p1: "C", p2: "D" },
    { id: "q4", type: "line", p1: "D", p2: "A" },
  ];
  return s;
}

type Seg = [angle: number, turn: number, radius: number, length: number];
const pull = (segs: Seg[], extra: Record<string, string> = {}) => {
  const params: Record<string, string> = { from: "sketch", sketch: "s", op: "add", reverse: "no", end: "length", segments: String(segs.length), ...extra };
  segs.forEach(([a, t, r, l], i) => Object.assign(params, { [`angle${i + 1}`]: String(a), [`turn${i + 1}`]: String(t), [`radius${i + 1}`]: String(r), [`length${i + 1}`]: String(l) }));
  return params;
};
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("pull", () => {
  it("one segment is an extrusion", () => {
    const r = core.recompute(doc([{ id: "s", type: "sketch", params: {}, sketch: rect("XY", "0", 0, 0, 60, 40) }, { type: "pull", params: pull([[0, 0, 0, 25]]) }]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(60 * 40 * 25, 3);
  });

  it("pulls a planar face of the body, then bends it", () => {
    const box = { type: "box", params: { width: "100", depth: "60", height: "40", x: "0", y: "0", z: "0", op: "add" } };
    const top = [{ kind: "face" as const, group: "face", p: [50, 30, 40] as [number, number, number], size: 6000 }];
    const r = core.recompute(doc([box, { type: "pull", params: pull([[0, 0, 0, 10]], { from: "face" }), refs: top }]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(100 * 60 * 50, 3);
  });

  it("closes a jug handle on the hollow body up to its outer face", () => {
    const jug = [
      { type: "cylinder", params: { radius: "40", height: "100", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
      { type: "cylinder", params: { radius: "36", height: "100", x: "0", y: "0", z: "5", axis: "z", op: "cut" } },
    ];
    const base = core.recompute(doc(jug)).mass!.volume;
    // Section 12 × 6 in the YZ plane at x = 38 (inside the wall): out along +X, down, back toward the body.
    const handle = {
      type: "pull",
      params: pull(
        [
          [0, 0, 0, 22],
          [90, -90, 10, 30],
          [90, -90, 10, 0],
        ],
        { end: "upToFace" },
      ),
      refs: [{ kind: "face" as const, group: "upTo", p: [40, 0, 50] as [number, number, number], size: 2 * Math.PI * 40 * 100 }],
    };
    const r = core.recompute(doc([...jug, { id: "s", type: "sketch", params: {}, sketch: rect("YZ", "38", -6, 77, 6, 83) }, handle]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    const added = r.mass!.volume - base;
    expect(added).toBeGreaterThan(72 * 100);
    expect(added).toBeLessThan(72 * 120);
    expect(r.partBodies?.length ?? 1).toBe(1);
  });
});
