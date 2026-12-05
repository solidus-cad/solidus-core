import { beforeAll, describe, expect, it } from "vitest";
import { createPartDocument, emptySketch, type Feature, type GeomRef, type PartDocument, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";

/**
 * Closed corner (sheetCorner): a U-shaped base flange (open profile) whose two ends are closed by edge flanges.
 * The corners between the sides of the U and the end walls come from different features: the edge flange cannot close
 * them, the closed corner does.
 *
 *   U: outer 80 wide, 30 high, 120 deep (y −60..60), T = 2, R = 2, K = 0.5, material inside the U.
 *   Bottom: z 0..2, straight part x −36..36. Sides: x 38..40 (inner face at 38). End walls: y 58..60, z 4..30.
 */

let engine: WasmKernelEngine;

beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

type Spec = Omit<Feature, "id" | "name"> & { id?: string };

function doc(features: Spec[]): PartDocument {
  const d = createPartDocument("coin");
  d.id = "coin";
  d.features = features.map((f, i) => ({ ...f, id: f.id ?? `f${i}`, name: `F${i}` }));
  d.rollback = d.features.length;
  return d;
}

function uProfile(): SketchData {
  const s = emptySketch("XZ");
  s.geometry = [
    { id: "a", type: "point", x: -40, y: 30 },
    { id: "b", type: "point", x: -40, y: 0 },
    { id: "c", type: "point", x: 40, y: 0 },
    { id: "d", type: "point", x: 40, y: 30 },
    { id: "l1", type: "line", p1: "a", p2: "b" },
    { id: "l2", type: "line", p1: "b", p2: "c" },
    { id: "l3", type: "line", p1: "c", p2: "d" },
  ];
  return s;
}

const base: Spec[] = [
  { id: "sk", type: "sketch", params: {}, sketch: uProfile() },
  { id: "base", type: "sheetBase", params: { sketch: "sk", thickness: "2", radius: "2", kFactor: "0.5", depth: "120", depthMode: "symmetric", reverse: "no" } },
];
const walls: Spec = {
  id: "walls",
  type: "edgeFlange",
  params: { length: "26", angle: "90", direction: "opposite", position: "materialInside", relief: "round" },
  refs: [
    { kind: "edge" as const, p: [0, 60, 0] as [number, number, number], size: 72 },
    { kind: "edge" as const, p: [0, -60, 0] as [number, number, number], size: 72 },
  ],
};
const corner = (mode: string, gap: string, refs?: GeomRef[]): Spec => ({ id: "corner", type: "sheetCorner", params: { mode, gap }, ...(refs ? { refs } : {}) });
const ok = (r: { statuses: { ok: boolean; error?: string }[] }) => r.statuses.map((s) => (s.ok ? "ok" : s.error));

describe("Closed corner", () => {
  it("closes the four corners of a U with end walls (automatic), overlap and butt give the same volume", () => {
    const open = engine.recompute(doc([...base, walls]));
    expect(ok(open)).toEqual(["ok", "ok", "ok"]);
    for (const gap of [0, 0.2]) {
      // Butt: each wall end is extended by R − gap up to the inner face of the side.
      // Overlap: extended by R + T up to the outer face, the side being cut by T + gap: same net volume.
      // Corner relief: the end of the U bend under the end wall bend (R + T long) is removed at each corner.
      const added = 4 * (2 - gap) * 26 * 2 - 4 * (Math.PI / 4) * (4 ** 2 - 2 ** 2) * 4;
      for (const mode of ["butt", "overlap"]) {
        const r = engine.recompute(doc([...base, walls, corner(mode, String(gap))]));
        expect(ok(r)).toEqual(["ok", "ok", "ok", "ok"]);
        expect(r.mass!.volume).toBeCloseTo(open.mass!.volume + added, 1);
        // Flat pattern consistent with the folded body (K = 0.5).
        const f = engine.recompute(doc([...base, walls, corner(mode, String(gap)), { type: "sheetFlat", params: {} }]));
        expect(ok(f).every((s) => s === "ok")).toBe(true);
        expect(f.mass!.volume).toBeCloseTo(r.mass!.volume, 1);
      }
    }
  }, 60_000);

  it("overlap: the extended wall reaches the outer face of the side", () => {
    const r = engine.recompute(doc([...base, walls, corner("overlap", "0")]));
    const p = r.mesh!.positions;
    // Points of the end wall (y > 58, z > 10) reach x = ±40.
    let xMax = -Infinity;
    for (let i = 0; i < p.length; i += 3) if (p[i + 1]! > 58.5 && p[i + 2]! > 10) xMax = Math.max(xMax, Math.abs(p[i]!));
    expect(xMax).toBeCloseTo(40, 3);
  });

  it("designated face: only that corner is closed", () => {
    const open = engine.recompute(doc([...base, walls]));
    const one = engine.recompute(doc([...base, walls, corner("butt", "0", [{ kind: "face", p: [36, 59, 17], size: 52 }])]));
    expect(ok(one)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(one.mass!.volume).toBeCloseTo(open.mass!.volume + 2 * 26 * 2 - (Math.PI / 4) * (4 ** 2 - 2 ** 2) * 4, 1);
    // Without relief: only the extension.
    const plain = engine.recompute(doc([...base, walls, { ...corner("butt", "0", [{ kind: "face", p: [36, 59, 17], size: 52 }]), params: { mode: "butt", gap: "0", relief: "none" } }]));
    expect(plain.mass!.volume).toBeCloseTo(open.mass!.volume + 2 * 26 * 2, 1);
  });

  it("rejects a face that does not end a wall, and a sheet without open corner", () => {
    const bad = engine.recompute(doc([...base, walls, corner("butt", "0", [{ kind: "face", p: [0, 0, 0], size: 72 * 120 }])]));
    expect(bad.statuses[3]!.ok).toBe(false);
    const none = engine.recompute(doc([...base, corner("overlap", "0")]));
    expect(none.statuses[2]!.ok).toBe(false);
  });
});
