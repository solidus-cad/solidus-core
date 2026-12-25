// Wrap (core/part/wrap.cpp) through the WASM kernel: a rectangle of the XZ plane rolled onto a Ø40 shaft, embossed
// and engraved by 1 mm, then onto a cone (frustum R20 → R10 over 40 mm), where the development keeps its area.
import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

function rect(u0: number, v0: number, u1: number, v1: number): SketchData {
  const s = emptySketch("XZ");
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

const shaft = { id: "cy", type: "cylinder", params: { radius: "20", height: "40", x: "0", y: "0", z: "0", axis: "z", op: "add" } };
const lateral = [{ kind: "face" as const, group: "face", name: "cy/lateral", p: [20, 0, 20] as [number, number, number], size: 2 * Math.PI * 20 * 40 }];
const base = Math.PI * 400 * 40;
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("wrap", () => {
  for (const [mode, delta] of [
    ["emboss", 0.5 * ((441 - 400) / 2) * 10],
    ["engrave", -0.5 * ((400 - 361) / 2) * 10],
  ] as const) {
    it(`${mode}: 10 × 10 rectangle on R20, 1 mm`, () => {
      const r = core.recompute(
        doc([shaft, { id: "s", type: "sketch", params: {}, sketch: rect(-5, 15, 5, 25) }, { type: "wrap", params: { sketch: "s", mode, depth: "1" }, refs: lateral }]),
      );
      expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
      expect(r.mass!.volume - base).toBeCloseTo(delta, 0);
    });
  }

  it("cone: 10 × 10 rectangle laid on the development, embossed and engraved by 1 mm", () => {
    const profile = emptySketch("XZ");
    profile.geometry = [
      { id: "a", type: "point", x: 0, y: 0 },
      { id: "b", type: "point", x: 20, y: 0 },
      { id: "c", type: "point", x: 10, y: 40 },
      { id: "d", type: "point", x: 0, y: 40 },
      { id: "l1", type: "line", p1: "a", p2: "b" },
      { id: "l2", type: "line", p1: "b", p2: "c" },
      { id: "l3", type: "line", p1: "c", p2: "d" },
      { id: "l4", type: "line", p1: "d", p2: "a" },
    ];
    const frustum: Parameters<typeof doc>[0] = [
      { id: "ks", type: "sketch", params: {}, sketch: profile },
      { id: "kr", type: "revolve", params: { sketch: "ks", op: "add", axis: "axis:V", angle: "360" } },
    ];
    const cone = [{ kind: "face" as const, group: "face", p: [0, -15, 20] as [number, number, number], size: Math.PI * 30 * Math.sqrt(1700) }];
    const v0 = core.recompute(doc(frustum)).mass!.volume;
    for (const mode of ["emboss", "engrave"]) {
      const r = core.recompute(doc([...frustum, { id: "s", type: "sketch", params: {}, sketch: rect(-5, 15, 5, 25) }, { type: "wrap", params: { sketch: "s", mode, depth: "1" }, refs: cone }]));
      expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
      // Isometry: 100 mm² × 1 mm, within the few % of the curvature (R ≈ 15).
      expect(Math.abs(r.mass!.volume - v0)).toBeGreaterThan(94);
      expect(Math.abs(r.mass!.volume - v0)).toBeLessThan(106);
    }
  });
});
