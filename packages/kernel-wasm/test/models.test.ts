// Reference models replayed at each version (docs/RELEASE.md, "Reference models"): every archive of test/models is
// opened and recomputed, then compared with the values frozen in test/models/golden.json (feature statuses and codes,
// volume, area, centre of mass, face count, bounding box; flat pattern of sheet metal; constraint solve, volumes and
// interferences of assemblies). A difference is a regression, or a deliberate change to justify in the commit.
// To add a model: define it in models/models.ts, then `UPDATE_MODELS=1 pnpm vitest run test/models.test.ts` writes
// the missing archives and their values (existing archives and values are kept; UPDATE_MODELS=all rewrites them).
// @ts-ignore -- Node modules, available under Vitest.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PartDocument, RecomputeResult } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { solveMates } from "../../assembly/src/solver.ts";
import { WasmKernelEngine } from "../src/engine.ts";
import { faceCount } from "./reference.ts";
import { ASSEMBLY_MODELS, assemblyArchive, PART_MODELS, partArchive, readAssembly, readPart } from "./models/models.ts";

const DIR = new URL("./models/", import.meta.url);
const GOLDEN = new URL("golden.json", DIR);
declare const process: { env: Record<string, string | undefined> };
const update = process.env.UPDATE_MODELS;

let core: WasmKernelEngine;

beforeAll(async () => {
  core = await WasmKernelEngine.create(await SketchSolver.create());
  if (!update) return;
  for (const [file, make] of Object.entries(PART_MODELS))
    if (update === "all" || !existsSync(new URL(file, DIR))) writeFileSync(new URL(file, DIR), partArchive(make()));
  for (const [file, make] of Object.entries(ASSEMBLY_MODELS))
    if (update === "all" || !existsSync(new URL(file, DIR))) writeFileSync(new URL(file, DIR), assemblyArchive(make()));
}, 60_000);

type Box = [number, number, number, number, number, number];

interface PartValues {
  statuses: { id: string; ok: boolean; code?: string }[];
  volume: number | null;
  area: number | null;
  center: [number, number, number] | null;
  faces: number;
  box: Box | null;
  flat?: { bounds: [number, number, number, number]; bends: number };
}

interface AssemblyValues {
  solve: { ok: boolean; dof: number; failing: string[]; positions: Record<string, [number, number, number]> };
  parts: Record<string, { volume: number | null; ok: boolean }>;
  interferences: { a: string; b: string; volume: number }[];
}

function boxOf(r: RecomputeResult): Box | null {
  const p = r.mesh?.positions;
  if (!p?.length) return null;
  const b: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      b[k] = Math.min(b[k]!, p[i + k]!);
      b[k + 3] = Math.max(b[k + 3]!, p[i + k]!);
    }
  return b;
}

function partValues(doc: PartDocument): PartValues {
  const r = core.recompute(doc);
  const v: PartValues = {
    statuses: r.statuses.map((s) => ({ id: s.id, ok: s.ok, ...(!s.ok && s.code ? { code: s.code } : {}) })),
    volume: r.mass?.volume ?? null,
    area: r.mass?.area ?? null,
    center: r.mass?.center ?? null,
    faces: faceCount(r),
    box: boxOf(r),
  };
  if (doc.features.some((f) => f.type === "sheetBase")) {
    const f = core.flatPattern(doc);
    v.flat = { bounds: f.bounds, bends: f.bends.length };
  }
  return v;
}

function assemblyValues(m: ReturnType<typeof readAssembly>): AssemblyValues {
  const solved = solveMates(m.assembly.components, m.assembly.mates);
  const parts: AssemblyValues["parts"] = {};
  for (const p of m.parts) {
    const r = core.recompute(p);
    parts[p.id!] = { volume: r.mass?.volume ?? null, ok: r.statuses.every((s) => s.ok) };
  }
  const docs = new Map(m.parts.map((p) => [p.id!, p]));
  const placed = m.assembly.components.map((c) => ({ key: c.id, doc: docs.get(c.partId)!, matrix: solved.matrices[c.id] ?? c.matrix }));
  const positions = Object.fromEntries(m.assembly.components.map((c) => {
    const x = solved.matrices[c.id] ?? c.matrix;
    return [c.id, [x[12]!, x[13]!, x[14]!] as [number, number, number]];
  }));
  return {
    solve: { ok: solved.ok, dof: solved.dof, failing: solved.failing, positions },
    parts,
    interferences: core.interferences(placed).map((i) => ({ a: i.a, b: i.b, volume: i.volume })),
  };
}

const golden: Record<string, PartValues | AssemblyValues> = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, "utf8")) : {};
const files = existsSync(DIR) ? (readdirSync(DIR) as string[]).filter((f) => f.endsWith(".vpart") || f.endsWith(".vasm")) : [];
const fresh: Record<string, PartValues | AssemblyValues> = {};

/** Relative tolerance on volumes and areas, absolute (mm) on positions; the box comes from the mesh (deflection). */
const REL = 1e-4;
const ABS = 1e-3;
const BOX = 0.05;
const near = (a: number, b: number, rel = REL) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

describe("reference models", () => {
  // Archives created in beforeAll (UPDATE_MODELS) are listed by the definitions.
  const names = [...new Set([...files, ...(update ? [...Object.keys(PART_MODELS), ...Object.keys(ASSEMBLY_MODELS)] : [])])].sort();

  it("has archives and frozen values", () => {
    expect(names.length).toBeGreaterThanOrEqual(8);
    if (!update) for (const f of names) expect(golden[f], `${f}: no value in golden.json (UPDATE_MODELS=1)`).toBeDefined();
  });

  for (const file of names) {
    it(file, () => {
      const bytes = new Uint8Array(readFileSync(new URL(file, DIR)));
      const got = file.endsWith(".vasm") ? assemblyValues(readAssembly(bytes)) : partValues(readPart(bytes));
      fresh[file] = got;
      const want = golden[file];
      if (!want || update === "all") return;
      if (file.endsWith(".vasm")) {
        const g = got as AssemblyValues;
        const w = want as AssemblyValues;
        expect({ ok: g.solve.ok, dof: g.solve.dof, failing: g.solve.failing }).toEqual({ ok: w.solve.ok, dof: w.solve.dof, failing: w.solve.failing });
        for (const [id, p] of Object.entries(w.solve.positions)) p.forEach((c, k) => expect(Math.abs(g.solve.positions[id]![k]! - c), `${id} position ${k}`).toBeLessThan(ABS));
        for (const [id, p] of Object.entries(w.parts)) {
          expect(g.parts[id]?.ok, id).toBe(p.ok);
          if (p.volume !== null) expect(near(g.parts[id]!.volume!, p.volume), `${id} volume ${g.parts[id]!.volume} ≠ ${p.volume}`).toBe(true);
        }
        expect(g.interferences.map((i) => [i.a, i.b])).toEqual(w.interferences.map((i) => [i.a, i.b]));
        g.interferences.forEach((i, k) => expect(near(i.volume, w.interferences[k]!.volume, 1e-3), `interference ${i.a}/${i.b}`).toBe(true));
        return;
      }
      const g = got as PartValues;
      const w = want as PartValues;
      expect(g.statuses).toEqual(w.statuses);
      expect(g.faces, "faces").toBe(w.faces);
      for (const k of ["volume", "area"] as const) {
        expect(g[k] === null, k).toBe(w[k] === null);
        if (g[k] !== null && w[k] !== null) expect(near(g[k]!, w[k]!), `${k} ${g[k]} ≠ ${w[k]}`).toBe(true);
      }
      w.center?.forEach((c, k) => expect(Math.abs(g.center![k]! - c), `center ${k}`).toBeLessThan(ABS * 10));
      w.box?.forEach((c, k) => expect(Math.abs(g.box![k]! - c), `box ${k}`).toBeLessThan(BOX));
      if (w.flat) {
        expect(g.flat?.bends).toBe(w.flat.bends);
        w.flat.bounds.forEach((c, k) => expect(Math.abs(g.flat!.bounds[k]! - c), `flat ${k}`).toBeLessThan(ABS * 10));
      }
    }, 120_000);
  }

  it.runIf(!!update)("writes the frozen values", () => {
    const out = update === "all" ? fresh : { ...fresh, ...golden };
    const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
    writeFileSync(GOLDEN, JSON.stringify(sorted, null, 1) + "\n");
  });
});
