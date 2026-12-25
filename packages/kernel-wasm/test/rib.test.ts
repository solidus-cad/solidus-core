// Rib (core/part/rib.cpp) through the WASM kernel: gusset of an L bracket drawn on its mid-plane, rib across a pocket.
import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type BasePlane, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

/** One open line from (x0, y0) to (x1, y1) of a base plane, offset along its normal. */
function line(base: BasePlane, offset: string, x0: number, y0: number, x1: number, y1: number): SketchData {
  const s = emptySketch(base);
  s.plane.offset = offset;
  s.geometry = [
    { id: "A", type: "point", x: x0, y: y0 },
    { id: "B", type: "point", x: x1, y: y1 },
    { id: "l", type: "line", p1: "A", p2: "B" },
  ];
  return s;
}

const box = (w: number, d: number, h: number, x: number, y: number, z: number, op = "add") => ({
  type: "box",
  params: { width: String(w), depth: String(d), height: String(h), x: String(x), y: String(y), z: String(z), op },
});
const rib = (direction: string, extra: Record<string, string> = {}) => ({
  type: "rib",
  params: { sketch: "s", thickness: "4", direction, sides: "both", flip: "no", reverse: "no", ...extra },
});
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("rib", () => {
  it("fills the corner of an L bracket, parallel to the sketch plane", () => {
    const bracket = [box(100, 40, 10, 0, 0, 0), box(10, 40, 100, 0, 0, 0)];
    const base = core.recompute(doc(bracket)).mass!.volume;
    // XZ plane moved to y = 20 (its normal is −Y): line from (10, 60) to (60, 10), triangle 50 × 50 × 4.
    const r = core.recompute(doc([...bracket, { id: "s", type: "sketch", params: {}, sketch: line("XZ", "-20", 10, 60, 60, 10) }, rib("parallel")]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume - base).toBeCloseTo(5000, 3);
    const one = core.recompute(doc([...bracket, { id: "s", type: "sketch", params: {}, sketch: line("XZ", "-20", 10, 60, 60, 10) }, rib("parallel", { sides: "one", thickness: "3" })]));
    expect(ok(one), JSON.stringify(one.statuses)).toBe(true);
    expect(one.mass!.volume - base).toBeCloseTo(3750, 3);
  });

  it("crosses a pocket from its top plane down to its floor, normal to the sketch plane", () => {
    const body = [box(100, 60, 30, 0, 0, 0), box(80, 40, 20, 10, 10, 10, "cut")];
    const base = core.recompute(doc(body)).mass!.volume;
    const r = core.recompute(doc([...body, { id: "s", type: "sketch", params: {}, sketch: line("XY", "30", 30, 30, 70, 30) }, rib("normal")]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume - base).toBeCloseTo(80 * 20 * 4, 3);
  });
});
