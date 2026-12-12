// "Up to vertex" limit of the extrusions: the length and the direction come from the designated vertex (topological
// name `v(A|B|C)`, geometric fallback), read again at each recomputation: the extrusion follows the vertex.
import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

/** Circle of radius 10 centred on (u, v) of the XY plane, at the height `offset`. */
function circle(offset: string, u: number, v: number): SketchData {
  const s = emptySketch("XY");
  s.plane.offset = offset;
  s.geometry = [
    { id: "c", type: "point", x: u, y: v },
    { id: "k", type: "circle", c: "c", r: 10 },
  ];
  return s;
}

const box = (height: string) => ({ id: "b", type: "box", params: { width: "100", depth: "60", height, x: "0", y: "0", z: "0", op: "add" } });
/** Top back right corner of the box, by its name (and its position when it was picked). */
const corner = (name?: string) => [{ kind: "vertex" as const, group: "upToVertex", p: [100, 60, 40] as [number, number, number], size: 0, ...(name ? { name } : {}) }];
const NAME = "v(b/back|b/right|b/top)";

const boss = (height: string, offset: string, refs = corner(NAME)) =>
  core.recompute(
    doc([
      box(height),
      { id: "s", type: "sketch", params: {}, sketch: circle(offset, 150, 30) },
      { type: "extrude", params: { sketch: "s", op: "add", mode: "upToVertex", depth: "5", reverse: "no" }, refs },
    ]),
  );

describe("extrusion up to a vertex", () => {
  it("extrudes up to the height of the vertex", () => {
    const r = boss("40", "0");
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(240000 + Math.PI * 100 * 40, 0);
  });

  it("follows the vertex when the model changes (topological name)", () => {
    const r = boss("55", "0");
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(100 * 60 * 55 + Math.PI * 100 * 55, 0);
  });

  it("goes toward the vertex, below the sketch", () => {
    const r = boss("40", "70");
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(240000 + Math.PI * 100 * 30, 0);
  });

  it("finds an unnamed vertex by its position, and refuses a vertex in the sketch plane", () => {
    expect(boss("40", "0", corner()).mass!.volume).toBeCloseTo(240000 + Math.PI * 100 * 40, 0);
    const flat = boss("40", "40");
    const st = flat.statuses.at(-1)!;
    expect(st.ok).toBe(false);
    expect(st.ok ? "" : st.error).toMatch(/plan de l'esquisse/);
  });
});
