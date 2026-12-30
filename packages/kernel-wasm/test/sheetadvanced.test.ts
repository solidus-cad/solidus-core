import { beforeAll, describe, expect, it } from "vitest";
import { createPartDocument, emptySketch, SKETCH_ORIGIN, type Feature, type PartDocument, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";

/**
 * Advanced sheet metal through the WASM kernel: hem, jog, louvre, corner relief, sheet from a solid.
 * Plate 100 × 60, T = 2, R = 2, K = 0.5 (z 0..2). Closed-form checks are in core/tests/test_sheetmetal.cpp.
 */

let engine: WasmKernelEngine;

beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

type Spec = Omit<Feature, "id" | "name"> & { id?: string };

function doc(features: Spec[]): PartDocument {
  const d = createPartDocument("tole2");
  d.id = "tole2";
  d.features = features.map((f, i) => ({ ...f, id: f.id ?? `f${i}`, name: `F${i}` }));
  d.rollback = d.features.length;
  return d;
}

function rect(): SketchData {
  const s = emptySketch("XY");
  s.geometry = [
    { id: "b", type: "point", x: 100, y: 0 },
    { id: "c", type: "point", x: 100, y: 60 },
    { id: "d", type: "point", x: 0, y: 60 },
    { id: "l1", type: "line", p1: SKETCH_ORIGIN, p2: "b" },
    { id: "l2", type: "line", p1: "b", p2: "c" },
    { id: "l3", type: "line", p1: "c", p2: "d" },
    { id: "l4", type: "line", p1: "d", p2: SKETCH_ORIGIN },
  ];
  return s;
}

function line(x0: number, y0: number, x1: number, y1: number): SketchData {
  const s = emptySketch("XY");
  s.geometry = [
    { id: "a", type: "point", x: x0, y: y0 },
    { id: "b", type: "point", x: x1, y: y1 },
    { id: "l", type: "line", p1: "a", p2: "b" },
  ];
  return s;
}

const base: Spec[] = [
  { id: "sk", type: "sketch", params: {}, sketch: rect() },
  { id: "base", type: "sheetBase", params: { sketch: "sk", thickness: "2", radius: "2", kFactor: "0.5", depth: "50", depthMode: "oneSide", reverse: "no" } },
];
const front = { kind: "edge" as const, p: [50, 0, 2] as [number, number, number], size: 100 };
const right = { kind: "edge" as const, p: [100, 30, 2] as [number, number, number], size: 60 };
const ok = (r: { statuses: { ok: boolean; error?: string }[] }) => r.statuses.map((s) => (s.ok ? "ok" : s.error));
const T = 2;

describe("Advanced sheet metal", () => {
  it("closed hem: half ring and return, 180° in the flat pattern", () => {
    const features = [...base, { type: "sheetHem", params: { hemType: "closed", length: "10", direction: "same", position: "outside" }, refs: [front] }];
    const r = engine.recompute(doc(features));
    expect(ok(r)).toEqual(["ok", "ok", "ok"]);
    expect(r.mass!.volume).toBeCloseTo(12000 + ((Math.PI * T * T) / 2) * 100 + 10 * T * 100, 0);
    const flat = engine.flatPattern(doc(features));
    expect(flat.bends).toHaveLength(1);
    expect(flat.bends[0]!.angle).toBeCloseTo(180, 6);
  });

  it("jog: the moving side is offset, two bend lines", () => {
    const features = [...base, { id: "ln", type: "sketch", params: {}, sketch: line(50, -5, 50, 65) }, { type: "sheetJog", params: { sketch: "ln", offset: "10", angle: "90", direction: "same", flip: "no" } }];
    const r = engine.recompute(doc(features));
    expect(ok(r)).toEqual(["ok", "ok", "ok", "ok"]);
    const flat = engine.flatPattern(doc(features));
    expect(flat.bends).toHaveLength(2);
    expect(flat.bends[0]!.up).not.toBe(flat.bends[1]!.up);
    expect(flat.bounds[2]).toBeCloseTo(100, 3);
  });

  it("louvre: slit in the outline and hinge line in the flat pattern", () => {
    const features = [...base, { id: "ln", type: "sketch", params: {}, sketch: line(30, 30, 70, 30) }, { type: "sheetLouvre", params: { sketch: "ln", length: "40", width: "10", height: "4", direction: "same", flip: "no" } }];
    const r = engine.recompute(doc(features));
    expect(ok(r)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(r.mass!.volume).toBeCloseTo(12000 - 800 + 880, 0);
    const flat = engine.flatPattern(doc(features));
    expect(flat.bends).toHaveLength(1);
    let slit = false;
    for (let i = 0; i + 3 < flat.outline.length; i += 4) {
      const len = Math.hypot(flat.outline[i + 2]! - flat.outline[i]!, flat.outline[i + 3]! - flat.outline[i + 1]!);
      if (Math.abs(len - 40) < 1e-3 && flat.outline[i + 1]! > 1 && flat.outline[i + 1]! < 59) slit = true;
    }
    expect(slit).toBe(true);
  });

  it("corner relief: the flanges no longer overlap at the corner", () => {
    const flange = (cornerRelief: string): Spec => ({
      type: "edgeFlange",
      params: { length: "20", angle: "90", direction: "same", position: "materialInside", relief: "rect", corner: "open", cornerRelief, cornerReliefSize: "2" },
      refs: [front, right],
    });
    const spans = 100 - 6 + (60 - 6);
    const r = engine.recompute(doc([...base, flange("rect")]));
    expect(ok(r)).toEqual(["ok", "ok", "ok"]);
    expect(r.mass!.volume).toBeCloseTo((6000 - spans * 4 - 36) * T + (Math.PI / 4) * 12 * spans + 20 * T * spans, 0);
    const round = engine.flatPattern(doc([...base, flange("round")]));
    expect(round.circles.length).toBeGreaterThan(0);
  });

  it("sheet from a solid: shelled box with four bends", () => {
    const features: Spec[] = [
      { type: "box", params: { width: "100", depth: "60", height: "40", x: "0", y: "0", z: "0", op: "add" } },
      { type: "shell", params: { thickness: "2", direction: "inside" }, refs: [{ kind: "face", p: [50, 30, 40], size: 6000 }] },
      { type: "sheetFromSolid", params: { radius: "2", kFactor: "0.5", gap: "0.2" } },
    ];
    const r = engine.recompute(doc(features));
    expect(ok(r)).toEqual(["ok", "ok", "ok"]);
    const flat = engine.flatPattern(doc(features));
    expect(flat.bends).toHaveLength(4);
    expect(flat.thickness).toBeCloseTo(2, 6);
  });
});
