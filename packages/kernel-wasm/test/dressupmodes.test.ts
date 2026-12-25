// Variable fillet with a table of radii, face fillet, asymmetric chamfers (core/part/dressup.cpp) through the WASM
// kernel: the table cells are expressions evaluated by the preparation (prepare.ts).
import { beforeAll, describe, expect, it } from "vitest";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

const BLOCK = 100 * 60 * 40;
const box = { type: "box", params: { width: "100", depth: "60", height: "40", x: "0", y: "0", z: "0", op: "add" } };
// Top front edge: x 0..100, y = 0, z = 40.
const edge = [{ kind: "edge" as const, p: [50, 0, 40] as [number, number, number], size: 100 }];
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("fillet and chamfer modes", () => {
  it("variable fillet: start, end and a table of intermediate radii with a parameter", () => {
    const k = 1 - Math.PI / 4;
    const linear = core.recompute(doc([box, { type: "fillet", params: { radius: "2", mode: "variable", radius2: "6", points: "[]" }, refs: edge }]));
    expect(ok(linear), JSON.stringify(linear.statuses)).toBe(true);
    const removed = BLOCK - linear.mass!.volume;
    expect(removed).toBeGreaterThan(k * 4 * 100);
    expect(removed).toBeLessThan(k * 36 * 100);
    // Radius "R" (= 8) in the middle of the edge: more removed than the constant 2.
    const bump = core.recompute(
      doc([box, { type: "fillet", params: { radius: "2", mode: "variable", radius2: "2", points: '[["50","R"]]' }, refs: edge }], [{ name: "R", expr: "8" }]),
    );
    expect(ok(bump), JSON.stringify(bump.statuses)).toBe(true);
    expect(BLOCK - bump.mass!.volume).toBeGreaterThan(k * 4 * 100 * 2);
    // Invalid cell: reported with its row before the kernel.
    const bad = core.recompute(doc([box, { type: "fillet", params: { radius: "2", mode: "variable", radius2: "2", points: '[["50","3"],["x+","1"]]' }, refs: edge }]));
    expect(bad.statuses.find((s) => !s.ok)?.error).toMatch(/^Tableau, ligne 2 : /);
  });

  it("face fillet between the top and the front faces", () => {
    const top = { kind: "face" as const, group: "faces1", p: [50, 30, 40] as [number, number, number], size: 6000 };
    const front = { kind: "face" as const, group: "faces2", p: [50, 0, 20] as [number, number, number], size: 4000 };
    const r = core.recompute(doc([box, { type: "faceFillet", params: { radius: "3" }, refs: [top, front] }]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(BLOCK - r.mass!.volume).toBeCloseTo((1 - Math.PI / 4) * 9 * 100, 2);
  });

  it("chamfer with two distances, then distance and angle", () => {
    const dd = core.recompute(doc([box, { type: "chamfer", params: { mode: "twoDistances", distance: "2", distance2: "4", flip: "no" }, refs: edge }]));
    expect(ok(dd), JSON.stringify(dd.statuses)).toBe(true);
    expect(BLOCK - dd.mass!.volume).toBeCloseTo(400, 4);
    const da = core.recompute(doc([box, { type: "chamfer", params: { mode: "distanceAngle", distance: "2", angle: "60", flip: "yes" }, refs: edge }]));
    expect(ok(da), JSON.stringify(da.statuses)).toBe(true);
    expect(BLOCK - da.mass!.volume).toBeCloseTo(2 * 2 * Math.tan(Math.PI / 3) * 50, 4);
  });
});
