// "Derive" feature (reference mode): interfaces of another part copied into the feature, read by the preparation as
// reference planes, skeleton sketches and parameters; cad-core sees a reference plane (no shape).
import { beforeAll, describe, expect, it } from "vitest";
import { deriveFingerprint, emptySketch, type DeriveBodyOp, type DerivedBrep, type DerivedItem, type Feature } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";
import { block, doc, L, rectSketch } from "./scenarios.ts";

let engine: WasmKernelEngine;

beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

const joint = (z: number): DerivedItem => ({
  id: "joint",
  name: "Plan de joint",
  kind: "face",
  plane: { origin: { x: 0, y: 0, z }, xDir: { x: 1, y: 0, z: 0 }, yDir: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
});
const entraxe = (v: number): DerivedItem => ({ id: "ent", name: "Entraxe", kind: "param", value: v });
/** Skeleton line from (0, 0, z) to (len, 0, z), published as a sketch. */
const line = (len: number, z: number): DerivedItem => ({
  ...joint(z),
  id: "line",
  name: "Ligne",
  kind: "sketch",
  curves: [
    { id: "a", type: "point", x: 0, y: 0 },
    { id: "b", type: "point", x: len, y: 0 },
    { id: "l", type: "line", p1: "a", p2: "b" },
  ],
});

function derive(items: DerivedItem[], ifaces = items.map((i) => i.id)): Omit<Feature, "name"> {
  return { id: "dv", type: "derive", params: {}, derive: { source: "skel", sourceName: "Squelette", version: "latest", ifaces, snapshot: { hash: deriveFingerprint(items), at: "", items } } };
}

/** Rectangle Entraxe × 20 sketched on the derived plane, extruded 10 mm. */
function part(items: DerivedItem[], ifaces?: string[]) {
  const sk = rectSketch("Entraxe", "20");
  sk.plane.datum = "dv:joint";
  return doc([derive(items, ifaces), { id: "sk", type: "sketch", params: {}, sketch: sk }, { type: "extrude", params: { sketch: "sk", mode: "blind", depth: "10", reverse: "no", op: "add" } }]);
}

describe("derive feature", () => {
  it("sketches on a derived plane with a derived parameter, and follows a new copy", () => {
    const r = engine.recompute(part([joint(40), entraxe(80)]));
    expect(r.statuses.map((s) => (s.ok ? "ok" : s.error))).toEqual(["ok", "ok", "ok"]);
    expect(r.mass!.volume).toBeCloseTo(80 * 20 * 10, 3);
    expect(r.mass!.center[2]).toBeCloseTo(45, 6);
    const r2 = engine.recompute(part([joint(55), entraxe(100)]));
    expect(r2.mass!.volume).toBeCloseTo(100 * 20 * 10, 3);
    expect(r2.mass!.center[2]).toBeCloseTo(60, 6);
  });

  it("reports a missing interface, and the sketch on its plane fails as usual", () => {
    const r = engine.recompute(part([{ id: "joint", name: "Plan de joint", kind: "face", error: "missing" }, entraxe(80)]));
    expect(r.statuses[0]).toMatchObject({ ok: false, error: "Interface « Plan de joint » introuvable dans Squelette" });
    expect(r.statuses[1]).toMatchObject({ ok: false, error: "Plan de l'esquisse introuvable ou en erreur" });
  });

  it("re-snaps a sketch curve taken over from a derived sketch", () => {
    const sk = emptySketch("XY");
    sk.geometry = [
      { id: "p", type: "point", x: 0, y: 0 },
      { id: "q", type: "point", x: 1, y: 0 },
      { id: "ref", type: "line", p1: "p", p2: "q", construction: true, projected: { kind: "sketch", sketch: "dv:line", entity: "l" } },
      { id: "c", type: "circle", c: "q", r: 5 },
    ];
    sk.dimensions = [{ id: "dr", type: "radius", a: "c", value: "5", driving: true }];
    const d = doc([derive([line(70, 25)]), { id: "sk", type: "sketch", params: {}, sketch: sk }, { type: "extrude", params: { sketch: "sk", mode: "blind", depth: "4", reverse: "no", op: "add" } }]);
    const r = engine.recompute(d);
    expect(r.statuses.map((s) => s.ok)).toEqual([true, true, true]);
    // The circle sits at the end of the derived line (x = 70), on the XY plane.
    expect(r.mass!.center[0]).toBeCloseTo(70, 6);
    expect(r.mass!.volume).toBeCloseTo(Math.PI * 25 * 4, 3);
  });
});

// --- Body mode: a body of the source (kernel query "bodyBrep") brought in as a body, a removal or an intersection ---

/** BRep of the block L × 60 × 40 of a source part ("skel"), moved by `matrix`. */
function sourceBrep(width: number, matrix?: number[]): DerivedBrep {
  const src = doc([block], L(width));
  src.id = "skel";
  return engine.query(src, { kind: "bodyBrep", body: "f0", ...(matrix ? { matrix } : {}) }) as DerivedBrep;
}

const envelope = (brep: DerivedBrep): DerivedItem => ({ id: "env", name: "Enveloppe moteur", kind: "body", brep });

function bodyDerive(brep: DerivedBrep, op: DeriveBodyOp = "new"): Omit<Feature, "name"> {
  const f = derive([envelope(brep)]);
  if (op !== "new") f.derive!.ops = { env: op };
  return f;
}

const slab = { type: "box", params: { width: "200", depth: "100", height: "20", x: "-50", y: "-20", z: "10", op: "add" } };
const allOk = (r: { statuses: { ok: boolean }[] }) => r.statuses.every((s) => s.ok);

describe("derive feature, body mode", () => {
  it("brings the body in as the starting body, its faces named after the source", () => {
    const brep = sourceBrep(100);
    expect(brep.names).toHaveLength(6);
    const r = engine.recompute(doc([bodyDerive(brep)]));
    expect(allOk(r)).toBe(true);
    expect(r.mass!.volume).toBeCloseTo(100 * 60 * 40, 3);
    expect(r.mesh!.names!.faces.every((n) => n.startsWith("dv/drv(env,"))).toBe(true);
    // Fingerprint: the same geometry gives the same one, another width another one.
    expect(deriveFingerprint([envelope(sourceBrep(100))])).toBe(deriveFingerprint([envelope(brep)]));
    expect(deriveFingerprint([envelope(sourceBrep(120))])).not.toBe(deriveFingerprint([envelope(brep)]));
  });

  it("a fillet on a derived edge follows the source when it changes", () => {
    const r0 = engine.recompute(doc([bodyDerive(sourceBrep(100))]));
    const name = r0.mesh!.names!.edges.find((n) => n.includes("drv(env,"))!;
    expect(name).toBeTruthy();
    // Wrong point on purpose: only the name designates the edge.
    const fillet = { type: "fillet", params: { radius: "5" }, refs: [{ kind: "edge" as const, name, p: [999, 999, 999] as [number, number, number], size: 1 }] };
    const r1 = engine.recompute(doc([bodyDerive(sourceBrep(100)), fillet]));
    expect(allOk(r1)).toBe(true);
    expect(r1.mass!.volume).toBeLessThan(100 * 60 * 40 - 1);
    const r2 = engine.recompute(doc([bodyDerive(sourceBrep(130)), fillet]));
    expect(allOk(r2)).toBe(true);
    expect(r2.mass!.volume).toBeLessThan(130 * 60 * 40 - 1);
    expect(r2.mass!.volume).toBeGreaterThan(130 * 60 * 40 - 1000);
  });

  it("removes, intersects or adds the body, placed by a matrix", () => {
    const brep = sourceBrep(100);
    const inside = 100 * 60 * 20;
    expect(engine.recompute(doc([slab, bodyDerive(brep, "cut")])).mass!.volume).toBeCloseTo(200 * 100 * 20 - inside, 3);
    expect(engine.recompute(doc([slab, bodyDerive(brep, "intersect")])).mass!.volume).toBeCloseTo(inside, 3);
    expect(engine.recompute(doc([slab, bodyDerive(brep, "add")])).mass!.volume).toBeCloseTo(200 * 100 * 20 + 100 * 60 * 40 - inside, 3);
    // Moved up by 100 mm: outside the slab, nothing removed.
    const up = sourceBrep(100, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 1]);
    const moved = engine.recompute(doc([slab, bodyDerive(up, "cut")]));
    expect(allOk(moved)).toBe(true);
    expect(moved.mass!.volume).toBeCloseTo(200 * 100 * 20, 3);
    // Nothing to remove from.
    expect(engine.recompute(doc([bodyDerive(brep, "cut")])).statuses[0]!.ok).toBe(false);
  });

  it("a body interface without its copy asks for an update", () => {
    const r = engine.recompute(doc([derive([{ id: "env", name: "Enveloppe moteur", kind: "body" }])]));
    expect(r.statuses[0]).toMatchObject({ ok: false, error: "Interface « Enveloppe moteur » non résolue : mettez à jour la fonction" });
  });
});
