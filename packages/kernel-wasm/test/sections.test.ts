import { beforeAll, describe, expect, it } from "vitest";
import { createPartDocument, decodePlanarSections, type PlanarSectionsRequest, type PlanarSectionsResult } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";

// Exact planar sections (Engine::query, kind "planarSections", core/analysis/sections.cpp) through the WASM binding.

let engine: WasmKernelEngine;
beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

describe("planarSections query", () => {
  it("cylinder Ø40 with a Ø16 bore: two exact circles per level, none above", () => {
    const d = createPartDocument("sections");
    d.id = "sec-cyl";
    d.features = [
      { id: "c", type: "cylinder", name: "Cylinder", params: { radius: "20", height: "30", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
      { id: "h", type: "cylinder", name: "Bore", params: { radius: "8", height: "30", x: "0", y: "0", z: "0", axis: "z", op: "cut" } },
    ];
    d.rollback = d.features.length;
    expect(engine.recompute(d).statuses.every((s) => s.ok)).toBe(true);
    const req: PlanarSectionsRequest = { kind: "planarSections", origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0], levels: [1, 15, 40], deflection: 1e-3 };
    const r = engine.query(d, req) as PlanarSectionsResult;
    expect(r.open).toBe(0);
    const levels = decodePlanarSections(r);
    expect(levels.map((l) => l.length)).toEqual([2, 2, 0]);
    for (const loops of levels.slice(0, 2)) {
      const radii = loops.map((p) => {
        let lo = Infinity;
        let hi = 0;
        for (let i = 0; i < p.length; i += 2) (lo = Math.min(lo, Math.hypot(p[i]!, p[i + 1]!))), (hi = Math.max(hi, Math.hypot(p[i]!, p[i + 1]!)));
        expect(hi - lo).toBeLessThan(1e-6);
        return lo;
      });
      expect(radii.sort((a, b) => a - b).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([8, 20]);
    }
  });

  it("names the budget error", () => {
    const d = createPartDocument("sections");
    d.id = "sec-box";
    d.features = [{ id: "b", type: "box", name: "Box", params: { width: "10", depth: "10", height: "10", x: "0", y: "0", z: "0", op: "add" } }];
    d.rollback = 1;
    expect(() => engine.query(d, { kind: "planarSections", origin: [0, 0, 0], axis: [0, 0, 1], levels: new Array(6000).fill(1) })).toThrow(/planarSections: too many levels/);
  });
});
