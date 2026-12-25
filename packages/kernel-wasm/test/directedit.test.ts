// Direct editing (core/part/directedit.cpp) through the WASM kernel: delete the wall of a hole, move it, offset a face.
import { beforeAll, describe, expect, it } from "vitest";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { block, doc, hole, L } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

const face = (name: string, p: [number, number, number]) => ({ kind: "face" as const, group: "faces", name, p, size: 1 });
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);
const full = 100 * 60 * 40;
const bored = full - Math.PI * 225 * 40;

describe("direct editing", () => {
  it("deletes the wall of the hole: the block is full again", () => {
    const r = core.recompute(doc([block, hole, { type: "deleteFace", params: {}, refs: [face("f1/lateral", [65, 30, 20])] }], L(100)));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(full, 3);
  });

  it("moves the hole by 20 mm along X, same volume", () => {
    const r = core.recompute(doc([block, hole, { type: "moveHole", params: { dx: "20", dy: "0", dz: "0" }, refs: [face("f1/lateral", [65, 30, 20])] }], L(100)));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(bored, 3);
    expect(r.topology.faces).toContain("f1/lateral");
  });

  it("offsets the top face down by 5 mm", () => {
    const r = core.recompute(doc([block, hole, { type: "offsetFace", params: { distance: "-5" }, refs: [face("f0/top", [20, 10, 40])] }], L(100)));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo((bored * 35) / 40, 3);
  });
});
