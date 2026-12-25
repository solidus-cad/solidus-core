import { beforeAll, describe, expect, it } from "vitest";
import { createPartDocument, validateRecipe, type Feature, type GeometryRecipe, type MeshPayload, type PartDocument } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "@solidus-cad/kernel-wasm/engine";
import {
  analyzeJoint,
  chooseLength,
  clearanceSizes,
  coaxialBores,
  holeFaces,
  ISO_4032,
  nutRecipe,
  screwRecipe,
  similarHoles,
  tightening,
  torqueTable,
  washerRecipe,
  worldAxis,
  type Bore,
} from "../src/engine/index.ts";

let engine: WasmKernelEngine;
beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

let n = 0;
function compute(doc: PartDocument) {
  doc.id = `bolts${n++}`;
  const r = engine.recompute(doc);
  for (const s of r.statuses) expect(s.ok).toBe(true);
  return r;
}
const recipeDoc = (recipe: GeometryRecipe) => {
  expect(validateRecipe(recipe)).toEqual([]);
  const d = createPartDocument("visserie");
  const f: Feature = { id: "f0", name: "F0", type: "pro.solidus.bolts/fastener", params: {}, plugin: { id: "pro.solidus.bolts", version: "0.1.0", recipe } };
  d.features = [f];
  d.rollback = 1;
  return d;
};

/** Plate 80 × 80 × t with four holes of diameter D at 15 mm from the edges. */
function plate(t: number, D: number): PartDocument {
  const d = createPartDocument("plaque");
  d.features = [
    { id: "b", type: "box", name: "Boîte", params: { width: "80", depth: "80", height: String(t), x: "0", y: "0", z: "0", op: "add" } },
    ...[[15, 15], [65, 15], [15, 65], [65, 65]].map(([x, y], i): Feature => ({
      id: `h${i}`,
      type: "cylinder",
      name: `Trou${i}`,
      params: { radius: String(D / 2), height: String(t + 2), x: String(x), y: String(y), z: "-1", axis: "z", op: "cut" },
    })),
  ];
  d.rollback = d.features.length;
  return d;
}

const translate = (z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, z, 1];

describe("tightening torque (simplified VDI 2230)", () => {
  it("M8 8.8, μ 0.12: about 24.6 N·m and 18.6 kN", () => {
    const r = tightening({ d: 8, grade: "8.8", mu: 0.12 });
    expect(r.stressArea).toBeCloseTo(36.6, 1);
    expect(r.torque).toBeCloseTo(24.6, 0);
    expect(r.preload / 1000).toBeCloseTo(18.6, 0);
  });
  it("grows with the class and the size, falls with friction for the preload", () => {
    const t = torqueTable(0.12);
    expect(t).toHaveLength(15);
    const m10 = t.find((r) => r.d === 10)!.cells;
    expect(m10.map((c) => c.grade)).toEqual(["8.8", "10.9", "12.9", "A2-70", "A4-80"]);
    expect(m10[1]!.torque).toBeGreaterThan(m10[0]!.torque);
    expect(m10[2]!.torque).toBeGreaterThan(m10[1]!.torque);
    expect(m10[3]!.torque).toBeLessThan(m10[0]!.torque);
    expect(tightening({ d: 30, grade: "8.8", mu: 0.12 }).torque).toBeGreaterThan(tightening({ d: 3, grade: "8.8", mu: 0.12 }).torque * 100);
    expect(tightening({ d: 8, grade: "8.8", mu: 0.2 }).preload).toBeLessThan(tightening({ d: 8, grade: "8.8", mu: 0.08 }).preload);
    expect(() => tightening({ d: 8, grade: "8.8", mu: 0 })).toThrow();
  });
});

describe("joint analysis", () => {
  const bore = (occ: string, D: number, t0: number, t1: number, face = 0): Bore => ({ occ, face, r: D / 2, t0, t1 });
  const opts = { standard: "ISO 4762" as const, washerHead: true, washerNut: true, engagement: 1.5 };

  it("recognizes the clearance series (medium first)", () => {
    expect(clearanceSizes(9)).toEqual([8]);
    expect(clearanceSizes(8.4)).toEqual([8]);
    expect(clearanceSizes(21)).toEqual([20, 18]);
    expect(clearanceSizes(7.5)).toEqual([]);
  });

  it("two plates Ø9 × 10 mm: through bolt M8, grip 20, screw 35", () => {
    const b = [bore("A", 9, 0, 10), bore("B", 9, 10, 20)];
    const j = analyzeJoint(b, b[1]!, "max");
    expect(j).toMatchObject({ d: 8, kind: "through", dir: -1, seat: 20, end: 0, grip: 20, counterbore: false, parts: ["B", "A"] });
    // 20 + 2 × 1.6 + 6.8 + 2 × 1.25 = 32.5 → 35.
    const L = chooseLength(j, opts);
    expect(L.length).toBe(35);
    expect(L.required).toBeCloseTo(32.5, 6);
    expect(L.protrusion).toBeCloseTo(5, 6);
    expect(chooseLength(j, { ...opts, standard: "ISO 4017" }).length).toBe(35);
    expect(analyzeJoint(b, b[0]!, "min")).toMatchObject({ dir: 1, seat: 0, end: 20 });
  });

  it("tapped hole under a clearance hole: head on the clearance side, no bottoming", () => {
    const b = [bore("base", 6.8, -15, 0), bore("plate", 9, 0, 12)];
    const j = analyzeJoint(b, b[1]!, "min"); // the tapped hole decides the side
    expect(j).toMatchObject({ d: 8, kind: "tapped", dir: -1, seat: 12, end: 0, grip: 12, threadLength: 15 });
    // 12 + 1.6 + 1.5 × 8 = 25.6 → 30 > 12 + 1.6 + 15 = 28.6 → 25.
    const L = chooseLength(j, opts);
    expect(L.length).toBe(25);
    expect(L.engagement).toBeCloseTo(11.4, 6);
    expect(L.warnings).toEqual([]);
    // Picked on the tapped hole itself.
    expect(analyzeJoint(b, b[0]!, "max")).toMatchObject({ d: 8, kind: "tapped", seat: 12 });
    // Thread too short: warning.
    const short = analyzeJoint([bore("base", 6.8, -4, 0), bore("plate", 9, 0, 12)], bore("plate", 9, 0, 12), "min");
    expect(chooseLength(short, opts).warnings).toContain("short");
  });

  it("counterbore: head seated at its bottom", () => {
    const b = [bore("A", 15, 11.4, 20, 1), bore("A", 9, 0, 11.4, 2), bore("B", 6.8, -20, 0)];
    const j = analyzeJoint(b, b[1]!, "max");
    expect(j).toMatchObject({ kind: "tapped", counterbore: true, seat: 11.4, grip: 11.4 });
    expect(j.headBore.face).toBe(2);
  });

  it("unknown diameter", () => {
    expect(() => analyzeJoint([bore("A", 7.7, 0, 10)], bore("A", 7.7, 0, 10))).toThrow(/7.7/);
  });
});

describe("kernel: models and holes of real meshes", () => {
  it("screw, nut and washer models are valid solids", () => {
    const vol = (r: GeometryRecipe) => compute(recipeDoc(r)).mass!.volume;
    const shank = Math.PI * 16 * 35;
    expect(vol(screwRecipe("ISO 4762", 8, 35))).toBeGreaterThan(shank);
    expect(vol(screwRecipe("ISO 4017", 8, 35))).toBeGreaterThan(shank);
    const [s, m] = ISO_4032[8];
    expect(vol(nutRecipe(8))).toBeCloseTo(((Math.sqrt(3) / 2) * s * s - Math.PI * 16) * m, 0);
    expect(vol(washerRecipe(8))).toBeCloseTo(Math.PI * (8 * 8 - 4.2 * 4.2) * 1.6, 0);
  });

  it("two stacked plates 4 × Ø9: four through joints M8, grip 20", () => {
    const A = compute(plate(10, 9)).mesh as MeshPayload;
    const B = compute(plate(10, 9)).mesh as MeshPayload;
    const holes = holeFaces(B);
    expect(holes.length).toBeGreaterThanOrEqual(4);
    const placed = [
      { key: "A", mesh: A, matrix: translate(0) },
      { key: "B", mesh: B, matrix: translate(10) },
    ];
    const same = similarHoles(B, holes[0]!);
    expect(same).toHaveLength(4);
    for (const h of same) {
      const axis = worldAxis(h, placed[1]!.matrix);
      const bores = coaxialBores(placed, axis);
      const own = bores.find((b) => b.occ === "B" && b.face === h.face)!;
      const j = analyzeJoint(bores, own, axis.d[2] > 0 ? "max" : "min");
      expect(j).toMatchObject({ d: 8, kind: "through" });
      expect(j.grip).toBeCloseTo(20, 3);
      expect(chooseLength(j, { standard: "ISO 4762", washerHead: true, washerNut: true, engagement: 1.5 }).length).toBe(35);
    }
  });
});
