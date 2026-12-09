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
  it("tall end wall against low sides: the corner is found over the common height", () => {
    // U sides 12 high (straight part z 4..12), end walls 40 high (z 4..44): the middle of the wall end face is above the side.
    const low = uProfile();
    for (const g of low.geometry) if (g.type === "point" && g.y === 30) g.y = 12;
    const lowBase: Spec[] = [{ ...base[0]!, sketch: low }, base[1]!];
    const tall: Spec = { ...walls, params: { ...walls.params, length: "40" } };
    const plain = { mode: "butt", gap: "0", relief: "none" };
    const open = engine.recompute(doc([...lowBase, tall]));
    expect(ok(open)).toEqual(["ok", "ok", "ok"]);
    const wallEnd: GeomRef = { kind: "face", p: [36, 59, 24], size: 80 };
    const one = engine.recompute(doc([...lowBase, tall, { ...corner("butt", "0", [wallEnd]), params: plain }]));
    expect(ok(one)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(one.mass!.volume).toBeCloseTo(open.mass!.volume + 2 * 40 * 2, 1);
    // The end face of the side, designated with it, does not face any wall: ignored.
    const both = engine.recompute(doc([...lowBase, tall, { ...corner("butt", "0", [wallEnd, { kind: "face", p: [39, 60, 8], size: 16 }]), params: plain }]));
    expect(ok(both)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(both.mass!.volume).toBeCloseTo(one.mass!.volume, 3);
    // Automatic: the four corners.
    const auto = engine.recompute(doc([...lowBase, tall, { ...corner("butt", "0"), params: plain }]));
    expect(ok(auto)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(auto.mass!.volume).toBeCloseTo(open.mass!.volume + 4 * 2 * 40 * 2, 1);
  }, 60_000);
});

/**
 * Flat sheet 100 × 60 (z 0..2) with two edge flanges from different features meeting at the corner (100, 60):
 *   A on the edge y = 60, 20 long: plate y 62..64, z 4..24, x 0..100.
 *   B on the edge x = 100, 10 long: plate x 102..104, z 4..14, y 0..60.
 * Both walls stop R short of the corner: both are extended.
 */
describe("Closed corner between two edge flanges of a flat sheet", () => {
  function rect(): SketchData {
    const s = emptySketch("XY");
    s.geometry = [
      { id: "o", type: "point", x: 0, y: 0 },
      { id: "b", type: "point", x: 100, y: 0 },
      { id: "c", type: "point", x: 100, y: 60 },
      { id: "d", type: "point", x: 0, y: 60 },
      { id: "l1", type: "line", p1: "o", p2: "b" },
      { id: "l2", type: "line", p1: "b", p2: "c" },
      { id: "l3", type: "line", p1: "c", p2: "d" },
      { id: "l4", type: "line", p1: "d", p2: "o" },
    ];
    return s;
  }
  const flat: Spec[] = [
    { id: "sk", type: "sketch", params: {}, sketch: rect() },
    { id: "base", type: "sheetBase", params: { sketch: "sk", thickness: "2", radius: "2", kFactor: "0.5", depth: "40", reverse: "no" } },
    { id: "a", type: "edgeFlange", params: { length: "20", angle: "90", direction: "same" }, refs: [{ kind: "edge", p: [50, 60, 2], size: 100 }] },
    { id: "b", type: "edgeFlange", params: { length: "10", angle: "90", direction: "same" }, refs: [{ kind: "edge", p: [100, 30, 2], size: 60 }] },
  ];
  const none = (mode: string, gap: string, refs?: GeomRef[]): Spec => ({ ...corner(mode, gap, refs), params: { mode, gap, relief: "none" } });

  it("automatic: the first wall covers the other one (overlap) or stops against it (butt)", () => {
    const open = engine.recompute(doc(flat));
    expect(ok(open)).toEqual(["ok", "ok", "ok", "ok"]);
    // Overlap: A extended by R + T = 4 (up to x = 104), B by R − gap = 1.8 (up to y = 61.8).
    const over = engine.recompute(doc([...flat, none("overlap", "0.2")]));
    expect(ok(over)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(over.mass!.volume).toBeCloseTo(open.mass!.volume + 2 * 20 * 4 + 2 * 10 * 1.8, 1);
    const p = over.mesh!.positions;
    let xMax = -Infinity;
    for (let i = 0; i < p.length; i += 3) if (p[i + 1]! > 62.5 && p[i + 2]! > 15) xMax = Math.max(xMax, p[i]!);
    expect(xMax).toBeCloseTo(104, 3);
    // Butt: A by 1.8, B by 4.
    const butt = engine.recompute(doc([...flat, none("butt", "0.2")]));
    expect(ok(butt)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(butt.mass!.volume).toBeCloseTo(open.mass!.volume + 2 * 20 * 1.8 + 2 * 10 * 4, 1);
    // Flat pattern consistent with the folded body.
    const f = engine.recompute(doc([...flat, none("overlap", "0.2"), { type: "sheetFlat", params: {} }]));
    expect(ok(f).every((s) => s === "ok")).toBe(true);
    expect(f.mass!.volume).toBeCloseTo(over.mass!.volume, 1);
  }, 60_000);

  it("designated end face, wall face or bend: that wall comes first", () => {
    const open = engine.recompute(doc(flat));
    const bFirst = open.mass!.volume + 2 * 10 * 4 + 2 * 20 * 1.8;
    const endB = engine.recompute(doc([...flat, none("overlap", "0.2", [{ kind: "face", p: [103, 60, 9], size: 20 }])]));
    expect(ok(endB)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(endB.mass!.volume).toBeCloseTo(bFirst, 1);
    // Outer face of B (x = 104): its corners.
    const faceB = engine.recompute(doc([...flat, none("overlap", "0.2", [{ kind: "face", p: [104, 30, 9], size: 600 }])]));
    expect(ok(faceB)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(faceB.mass!.volume).toBeCloseTo(bFirst, 1);
    // Outer face of the bend of A (axis x, centre y = 60, z = 4, radius 4).
    const s = Math.SQRT1_2 * 4;
    const bendA = engine.recompute(doc([...flat, none("overlap", "0.2", [{ kind: "face", p: [50, 60 + s, 4 - s], size: (Math.PI / 2) * 4 * 100 }])]));
    expect(ok(bendA)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(bendA.mass!.volume).toBeCloseTo(open.mass!.volume + 2 * 20 * 4 + 2 * 10 * 1.8, 1);
  }, 60_000);
});
