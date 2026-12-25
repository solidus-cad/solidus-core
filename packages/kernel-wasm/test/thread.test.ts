// Thread (core/part/thread.cpp) through the WASM kernel: the client prepares the major diameter and the pitch from the
// standard and the size; cosmetic keeps the body, modeled cuts the helical groove.
import { beforeAll, describe, expect, it } from "vitest";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

const shaft = { id: "cy", type: "cylinder", params: { radius: "4", height: "20", x: "0", y: "0", z: "0", axis: "z", op: "add" } };
const lateral = [{ kind: "face" as const, group: "face", name: "cy/lateral", p: [4, 0, 10] as [number, number, number], size: 2 * Math.PI * 4 * 20 }];
const thread = (params: Record<string, string>) => ({ type: "thread", params: { mode: "cosmetic", thread: "M", size: "M8", lengthMode: "full", reverse: "no", ...params }, refs: lateral });
const ok = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("thread", () => {
  it("cosmetic M8 keeps the shaft", () => {
    const r = core.recompute(doc([shaft, thread({})]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(Math.PI * 16 * 20, 3);
  });

  it("modeled M8 cuts the ISO groove (pitch 1.25 from the table)", () => {
    const r = core.recompute(doc([shaft, thread({ mode: "modeled" })]));
    expect(ok(r), JSON.stringify(r.statuses)).toBe(true);
    const removed = Math.PI * 16 * 20 - r.mass!.volume;
    // Groove: trapezoid of 0.459 mm² around r ≈ 3.71 mm, 16 turns: ≈ 171 mm³.
    expect(removed).toBeGreaterThan(160);
    expect(removed).toBeLessThan(185);
  });

  it("reports a size that does not fit the face, and an unknown size", () => {
    const r = core.recompute(doc([shaft, thread({ mode: "modeled", size: "M12" })]));
    expect(r.statuses.find((s) => !s.ok)?.error).toMatch(/diamètre/);
    const r2 = core.recompute(doc([shaft, thread({ thread: "MF", sizeMF: "M99" })]));
    expect(r2.statuses.find((s) => !s.ok)?.error).toBe("Filetage inconnu ou invalide");
  });
});
