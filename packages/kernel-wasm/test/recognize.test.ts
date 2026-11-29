import { beforeAll, describe, expect, it } from "vitest";
import { createImportedPart, createPartDocument, type PartDocument } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";

// Feature recognition (Engine::query, kind "recognize", core/analysis/recognize.cpp) through the WASM binding: a
// part built by the kernel, exported to STEP, imported back as a dumb solid and recognized.

let engine: WasmKernelEngine;
beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

function viaStep(): PartDocument {
  const src = createPartDocument("source");
  src.id = "rec-src";
  src.features = [
    { id: "b", type: "box", name: "Box", params: { width: "100", depth: "60", height: "40", x: "0", y: "0", z: "0", op: "add" } },
    { id: "c", type: "cylinder", name: "Hole", params: { radius: "8", height: "40", x: "50", y: "30", z: "0", axis: "z", op: "cut" } },
  ];
  src.rollback = src.features.length;
  expect(engine.recompute(src).statuses.every((s) => s.ok)).toBe(true);
  const step = createImportedPart("block.step", engine.exportShape("step", src.id));
  step.id = "rec-step";
  return step;
}

describe("recognize query", () => {
  it("block with a through hole: prism, base 100 × 60 × 40 and a Ø16 hole", () => {
    const step = viaStep();
    const body = step.features[0]!.id;
    const r = engine.query(step, { kind: "recognize", body }) as { kind: string; features: { type: string; depth?: number; diameter?: number }[] };
    expect(r.kind).toBe("prism");
    const base = r.features.find((f) => f.type === "base")!;
    expect([40, 60, 100]).toContain(Math.round(base.depth!));
    const hole = r.features.find((f) => f.type === "hole")!;
    expect(hole.diameter).toBeCloseTo(16, 6);
  });

  it("refuses a body that is not a STEP import", () => {
    const d = createPartDocument("native");
    d.id = "rec-native";
    d.features = [{ id: "b", type: "box", name: "Box", params: { width: "10", depth: "10", height: "10", x: "0", y: "0", z: "0", op: "add" } }];
    d.rollback = 1;
    expect(() => engine.query(d, { kind: "recognize", body: "b" })).toThrow(/STEP/);
  });
});
