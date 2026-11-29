// "Up to face" limit of the extrusions: the prism stops on the whole surface of the picked face (planar or curved),
// toward that face whatever the "reverse" setting, and refuses a face that does not cut it.
import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

/** Circle of radius r centred on (u, v) of the base plane, offset along its normal. */
function circle(base: "XY" | "YZ", offset: string, u: number, v: number, r: number): SketchData {
  const s = emptySketch(base);
  s.plane.offset = offset;
  s.geometry = [
    { id: "c", type: "point", x: u, y: v },
    { id: "k", type: "circle", c: "c", r },
  ];
  return s;
}

const box = { type: "box", params: { width: "100", depth: "60", height: "40", x: "0", y: "0", z: "0", op: "add" } };
const upTo = (p: [number, number, number], size: number) => [{ kind: "face" as const, group: "upTo", p, size }];

describe("extrusion up to a face", () => {
  it("stops on a planar face below the sketch (direction toward the face)", () => {
    const r = core.recompute(
      doc([
        box,
        { id: "s", type: "sketch", params: {}, sketch: circle("XY", "70", 50, 30, 10) },
        { type: "extrude", params: { sketch: "s", op: "add", mode: "upToFace", depth: "5", reverse: "no" }, refs: upTo([50, 30, 40], 6000) },
      ]),
    );
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(240000 + Math.PI * 100 * 30, 0);
  });

  it("cuts down to a planar face", () => {
    const r = core.recompute(
      doc([
        box,
        { type: "box", params: { width: "100", depth: "60", height: "10", x: "0", y: "0", z: "40", op: "add" } },
        { id: "s", type: "sketch", params: {}, sketch: circle("XY", "50", 50, 30, 10) },
        { type: "extrude", params: { sketch: "s", op: "cut", mode: "upToFace", depth: "5" }, refs: upTo([5, 5, 0], 6000) },
      ]),
    );
    // Sketch on the top (z = 50), bottom face z = 0 picked: the cut goes down the whole 50 mm.
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(300000 - Math.PI * 100 * 50, 0);
  });

  it("stops on a curved face", () => {
    const r = core.recompute(
      doc([
        { type: "cylinder", params: { radius: "30", height: "40", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
        { id: "s", type: "sketch", params: {}, sketch: circle("YZ", "100", 0, 20, 5) },
        { type: "extrude", params: { sketch: "s", op: "add", mode: "upToFace", depth: "5" }, refs: upTo([30, 0, 20], 2 * Math.PI * 30 * 40) },
      ]),
    );
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    const base = Math.PI * 900 * 40;
    const added = r.mass!.volume - base;
    // Boss from x = 100 to the cylinder (x ≈ 30, a little less off the axis).
    expect(added).toBeGreaterThan(Math.PI * 25 * 70);
    expect(added).toBeLessThan(Math.PI * 25 * 70.5);
  });

  it("refuses a face that does not cut the extrusion", () => {
    const r = core.recompute(
      doc([
        box,
        { id: "s", type: "sketch", params: {}, sketch: circle("XY", "70", 50, 30, 10) },
        // Side face x = 0: parallel to the extrusion, outside the profile.
        { type: "extrude", params: { sketch: "s", op: "add", mode: "upToFace", depth: "5" }, refs: upTo([0, 30, 20], 2400) },
      ]),
    );
    expect(r.statuses.at(-1)!.ok).toBe(false);
  });
});
