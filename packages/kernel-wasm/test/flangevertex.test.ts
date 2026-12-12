// "Up to vertex" length of the edge flange: each flange stops at the height of the designated vertex along its own
// direction (topological name `v(A|B|C)`), on the side of the bend where the vertex lies, read again at each
// recomputation.
import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, SKETCH_ORIGIN, type MeshPayload, type SketchData } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { doc } from "./scenarios.ts";

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
});

/** 100 × 60 rectangle at the origin of the XY plane. */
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

type P3 = [number, number, number];

/** Terms of an edge name `e(A|B)`. */
function terms(name: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 2;
  for (let i = 2; i < name.length - 1; i++) {
    if (name[i] === "(") depth++;
    else if (name[i] === ")") depth--;
    else if (name[i] === "|" && depth === 0) {
      out.push(name.slice(from, i));
      from = i + 1;
    }
  }
  out.push(name.slice(from, name.length - 1));
  return out;
}

/** Name of the vertex at `p` (as the viewer names it): faces of the edges ending there. */
function vertexName(m: MeshPayload, p: P3): string {
  const faces = new Set<string>();
  for (let e = 0; e < m.edgeGroups.length / 3; e++) {
    const start = m.edgeGroups[e * 3]!;
    const end = start + m.edgeGroups[e * 3 + 1]! - 1;
    const at = (k: number) => Math.hypot(m.edges[k * 3]! - p[0], m.edges[k * 3 + 1]! - p[1], m.edges[k * 3 + 2]! - p[2]) < 1e-4;
    if (at(start) || at(end)) for (const f of terms(m.names!.edges[m.edgeGroups[e * 3 + 2]!]!)) faces.add(f);
  }
  return `v(${[...faces].sort().join("|")})`;
}

/** Height range of the faces of a feature. */
function zRange(m: MeshPayload, id: string): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let f = 0; f < m.faceGroups.length / 3; f++) {
    if (!m.names!.faces[m.faceGroups[f * 3 + 2]!]!.startsWith(`${id}/`)) continue;
    const start = m.faceGroups[f * 3]!;
    for (let k = start; k < start + m.faceGroups[f * 3 + 1]!; k++) {
      const z = m.positions[m.indices[k]! * 3 + 2]!;
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
  }
  return [lo, hi];
}

const sheet = { id: "base", type: "sheetBase", params: { sketch: "sk", thickness: "2", radius: "2", kFactor: "0.5" } };
/** First flange on the back edge (y = 60), from the top face: its far outer corner at x = 0 is the target vertex. */
const first = (length: string, direction: string) => ({
  id: "f1",
  type: "edgeFlange",
  params: { length, angle: "90", direction },
  refs: [{ kind: "edge" as const, p: [50, 60, 2] as P3, size: 100 }],
});
/** Second flange on the right edge (x = 100, or the left one x = 0), « up to » the vertex. */
const second = (vertex: { p: P3; name?: string }, angle = "90", x = 100) => ({
  id: "f2",
  type: "edgeFlange",
  params: { lengthMode: "upToVertex", length: "5", angle, direction: "same" },
  refs: [
    { kind: "edge" as const, p: [x, 30, 2] as P3, size: 60 },
    { kind: "vertex" as const, group: "upToVertex", p: vertex.p, size: 0, ...(vertex.name ? { name: vertex.name } : {}) },
  ],
});
const sk = { id: "sk", type: "sketch", params: {}, sketch: rect() };

describe("edge flange up to a vertex", () => {
  it("stops at the height of the vertex and follows it", () => {
    // 90° up: straight part from z = 2 + R = 4; first flange 30 long → its top at z = 34.
    const top: P3 = [0, 64, 34];
    const r0 = core.recompute(doc([sk, sheet, first("30", "same")]));
    const name = vertexName(r0.mesh!, top);
    const r = core.recompute(doc([sk, sheet, first("30", "same"), second({ p: top, name })]));
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(zRange(r.mesh!, "f2")[1]).toBeCloseTo(34, 4);
    // The first flange grows: the second follows its vertex.
    const r2 = core.recompute(doc([sk, sheet, first("40", "same"), second({ p: top, name })]));
    expect(r2.statuses.every((s) => s.ok), JSON.stringify(r2.statuses)).toBe(true);
    expect(zRange(r2.mesh!, "f2")[1]).toBeCloseTo(44, 4);
  });

  it("at any angle: the end of the flange is in the plane of the vertex across its direction", () => {
    const top: P3 = [0, 64, 34];
    const r = core.recompute(doc([sk, sheet, first("30", "same"), second({ p: top }, "45", 0)]));
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    // Left edge, 45° up: direction (−1, 0, 1)/√2.
    const m = r.mesh!;
    let far = -Infinity;
    for (let f = 0; f < m.faceGroups.length / 3; f++) {
      if (!m.names!.faces[m.faceGroups[f * 3 + 2]!]!.startsWith("f2/")) continue;
      const start = m.faceGroups[f * 3]!;
      for (let k = start; k < start + m.faceGroups[f * 3 + 1]!; k++) {
        const i = m.indices[k]! * 3;
        far = Math.max(far, (-m.positions[i]! + m.positions[i + 2]!) / Math.SQRT2);
      }
    }
    expect(far).toBeCloseTo((-top[0] + top[2]) / Math.SQRT2, 4);
  });

  it("bends to the side of the vertex", () => {
    // First flange downwards: straight part from z = 2 − (T + R) = −2, 28 long → bottom at z = −30.
    const bottom: P3 = [0, 64, -30];
    const r = core.recompute(doc([sk, sheet, first("28", "opposite"), second({ p: bottom })]));
    expect(r.statuses.every((s) => s.ok), JSON.stringify(r.statuses)).toBe(true);
    expect(zRange(r.mesh!, "f2")[0]).toBeCloseTo(-30, 4);
  });

  it("refuses a vertex that is not beyond the bend, and asks for one", () => {
    const flat = core.recompute(doc([sk, sheet, second({ p: [0, 0, 2] })]));
    const st = flat.statuses.at(-1)!;
    expect(st.ok ? "" : st.error).toMatch(/au-delà du pli/);
    const none = core.recompute(doc([sk, sheet, { ...second({ p: [0, 0, 2] }), refs: [{ kind: "edge" as const, p: [100, 30, 2] as P3, size: 60 }] }]));
    const st2 = none.statuses.at(-1)!;
    expect(st2.ok ? "" : st2.error).toMatch(/sommet d'arrivée/);
  });
});
