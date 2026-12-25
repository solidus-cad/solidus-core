// Pattern driven by a table of positions (core/part/pattern.cpp) through the WASM kernel: cells evaluated with the
// document parameters, relative offsets with a rotation, absolute positions.
import { beforeAll, describe, expect, it } from "vitest";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

// Block 20 × 20 × 10 at the origin (centre 10, 10, 5).
const box = { id: "bx", type: "box", params: { width: "20", depth: "20", height: "10", x: "0", y: "0", z: "0", op: "add" } };
const pattern = (positions: string, reference = "relative") => ({ type: "tablePattern", params: { feature: "bx", reference, axis: "Z", positions } });
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("table pattern", () => {
  it("places copies at offsets read from the table, with parameters and a rotation", () => {
    const r = core.recompute(doc([box, pattern('[["P","0","0"],["2*P","0","0","45"]]')], [{ name: "P", expr: "30" }]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(3 * 4000, 3);
    expect(r.mass!.center[0]).toBeCloseTo(40, 4);
  });

  it("places copies at absolute positions of their centre", () => {
    const r = core.recompute(doc([box, pattern('[["40","10","5"]]', "absolute")]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(8000, 3);
    expect(r.mass!.center[0]).toBeCloseTo(25, 4);
  });

  it("reports an empty table", () => {
    const r = core.recompute(doc([box, pattern("[]")]));
    expect(r.statuses.find((s) => !s.ok)?.error).toBe("Saisissez au moins une position dans le tableau");
  });
});
