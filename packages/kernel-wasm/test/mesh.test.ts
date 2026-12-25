import { beforeAll, describe, expect, it } from "vitest";
import { createImportedMeshPart, decodeMesh, encodeMesh, importMeshFeature, indexSoup, type Feature, type PartDocument } from "@solidus-cad/sdk";
import { SketchSolver } from "@solidus-cad/sketch";
import { WasmKernelEngine } from "../src/engine.ts";

let engine: WasmKernelEngine;

beforeAll(async () => {
  engine = await WasmKernelEngine.create(await SketchSolver.create());
});

/** Cube of side `s` at the origin as a triangle soup (9 floats per triangle, like an STL), oriented outwards. */
function cubeSoup(s = 10): Float32Array {
  const P = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
  const T = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return Float32Array.from(T.flatMap((t) => t.flatMap((i) => P[i]!)));
}

function meshPart(id: string, scale = "1", extra: Omit<Feature, "name">[] = []): PartDocument {
  const doc = createImportedMeshPart("cube.stl", indexSoup(cubeSoup()), scale);
  doc.id = id;
  doc.features[0]!.id = "m";
  doc.features.push(...extra.map((f, i) => ({ ...f, name: `F${i}` })));
  doc.rollback = doc.features.length;
  return doc;
}

describe("Mesh bodies", () => {
  it("SMSH: exact welding of a soup, round trip", () => {
    const mesh = indexSoup(cubeSoup());
    expect(mesh.positions.length / 3).toBe(8);
    expect(mesh.indices.length / 3).toBe(12);
    const back = decodeMesh(encodeMesh(mesh));
    expect(Array.from(back.positions)).toEqual(Array.from(mesh.positions));
    expect(Array.from(back.indices)).toEqual(Array.from(mesh.indices));
    // Same content, same fingerprint; another scale is a parameter, not another file.
    expect(importMeshFeature("a.stl", mesh).imported!.hash).toBe(importMeshFeature("b.stl", back).imported!.hash);
  });

  it("imported cube: mesh body, named sharp edges, volume, STL export, STEP refused", () => {
    const r = engine.recompute(meshPart("mesh"));
    expect(r.statuses.map((s) => (s.ok ? "ok" : s.error))).toEqual(["ok"]);
    expect(r.mesh!.bodies).toEqual([{ id: "m", faces: [0, 1], edges: [0, 12], kind: "mesh" }]);
    expect(r.topology.faces).toEqual(["m/mesh"]);
    expect(r.topology.edges).toContain("e(m/sharp(1))");
    expect(r.mesh!.freeEdges ?? []).toEqual([]);
    expect(r.mass!.volume).toBeCloseTo(1000, 6);
    expect(r.mass!.area).toBeCloseTo(600, 6);
    expect(r.activeBody).toBeUndefined();
    expect(r.mesh!.indices.length / 3).toBe(12);
    const stl = new TextDecoder().decode(engine.exportShape("stl", "mesh"));
    expect(stl.split("facet normal").length - 1).toBe(12);
    expect(() => engine.exportShape("step", "mesh")).toThrow(/STEP/);
  });

  it("scale parameter (inches) and move of the mesh body", () => {
    const inch = engine.recompute(meshPart("inch", "25.4 / 10"));
    expect(inch.mass!.volume).toBeCloseTo(1000 * 2.54 ** 3, 6);
    const moved = engine.recompute(
      meshPart("moved", "1", [{ id: "mv", type: "moveBody", body: "m", params: { angle: "0", axis: "Z", dx: "5", dy: "0", dz: "0", copy: "no" } }]),
    );
    expect(moved.statuses.every((s) => s.ok)).toBe(true);
    expect(moved.mass!.center[0]).toBeCloseTo(10, 6);
    expect(moved.topology.faces).toEqual(["m/mesh"]);
  });

  it("a fillet refuses a mesh body as its target", () => {
    const r = engine.recompute(meshPart("target", "1", [{ id: "b", type: "fillet", body: "m", params: { radius: "1" } }]));
    expect(r.statuses[1]).toEqual({
      id: "b",
      ok: false,
      error: "Le corps cible est un maillage : cette fonction ne s'applique qu'aux corps solides",
      code: "wrongBodyKind",
    });
  });
});

describe("Mesh editing", () => {
  it("plane cut prepared from a base plane and an offset, both sides as two mesh bodies", () => {
    const r = engine.recompute(meshPart("cut", "1", [{ id: "c", type: "meshPlaneCut", body: "m", params: { plane: "XY", offset: "4", keep: "both" } }]));
    expect(r.statuses.map((s) => (s.ok ? "ok" : s.error))).toEqual(["ok", "ok"]);
    expect(r.mesh!.bodies!.map((b) => [b.id, b.kind])).toEqual([
      ["m", "mesh"],
      ["c", "mesh"],
    ]);
    expect(r.mass!.volume).toBeCloseTo(1000, 6);
    expect(r.mass!.bodies!.map((b) => Math.round(b.volume))).toEqual([600, 400]);
  });

  it("hybrid: a cylinder cut through the mesh, the result stays a mesh", () => {
    const r = engine.recompute(
      meshPart("drill", "1", [{ id: "h", type: "cylinder", body: "m", params: { radius: "2", height: "10", x: "5", y: "5", z: "0", axis: "z", op: "cut" } }]),
    );
    expect(r.statuses.every((s) => s.ok)).toBe(true);
    expect(r.mesh!.bodies![0]!.kind).toBe("mesh");
    expect(r.mass!.volume).toBeCloseTo(1000 - Math.PI * 4 * 10, -1);
  });

  it("relief texture: diamond knurl on the side of a cylinder, the solid becomes a closed mesh", () => {
    const cyl = { id: "cy", type: "cylinder", name: "C", params: { radius: "10", height: "10", x: "0", y: "0", z: "0", axis: "z", op: "add" } };
    const texture = {
      id: "tx",
      type: "meshTexture",
      name: "T",
      params: { pattern: "diamond", pitch: "2", depth: "0.3", angle: "30", side: "cut", resolution: "0", seed: "0" },
      refs: [{ kind: "face" as const, p: [10, 0, 5] as [number, number, number], size: 2 * Math.PI * 10 * 10 }],
    };
    const r = engine.recompute({ ...createImportedMeshPart("x.stl", indexSoup(cubeSoup())), id: "knurl", features: [cyl, texture], rollback: 2 });
    expect(r.statuses.every((s) => s.ok)).toBe(true);
    expect(r.mesh!.bodies![0]!.kind).toBe("mesh");
    // Two thirds of the depth cut on average (pyramids), less where the relief fades in at the ends.
    const full = Math.PI * 100 * 10;
    expect(r.mass!.volume).toBeLessThan(full - 60);
    expect(r.mass!.volume).toBeGreaterThan(full - 130);
  }, 30_000);

  it("repair, simplify and smooth need a mesh target", () => {
    const r = engine.recompute(meshPart("repair", "1", [{ id: "r", type: "meshRepair", body: "m", params: { weld: "0", holes: "10", shells: "yes" } }]));
    expect(r.statuses[1]).toEqual({ id: "r", ok: true });
    expect(r.mass!.volume).toBeCloseTo(1000, 6);
  });
});

describe("Analysis requests", () => {
  it("regions, fitted plane, section and an unknown request", () => {
    const doc = meshPart("query");
    expect(engine.query(doc, { kind: "meshRegions" })).toMatchObject({ body: "m", count: 6 });
    const fit = engine.query(doc, { kind: "meshFit", primitive: "plane", point: [5, 5, 10] }) as { axis: number[]; center: number[]; triangles: number[] };
    expect(fit.axis[2]).toBeCloseTo(1, 9);
    expect(fit.center[2]).toBeCloseTo(10, 9);
    expect(fit.triangles).toHaveLength(2);
    const sec = engine.query(doc, { kind: "meshSection", origin: [0, 0, 5], normal: [0, 0, 1] }) as { curves: { closed: boolean }[] };
    expect(sec.curves.map((c) => c.closed)).toEqual([true]);
    expect(() => engine.query(doc, { kind: "recognize", body: "m" })).toThrow(/STEP/);
    expect(() => engine.query(doc, { kind: "nope" })).toThrow(/inconnue/);
  });
});

describe("Mesh to solid", () => {
  /** Cube of side 10 whose sides are cut in n × n squares (12 n² triangles). */
  function finerCube(n: number): Float32Array {
    const out: number[] = [];
    const h = 10 / n;
    const sides = [
      [[0, 0, 0], [0, 1, 0], [1, 0, 0]],
      [[0, 0, 10], [1, 0, 0], [0, 1, 0]],
      [[0, 0, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 10, 0], [0, 0, 1], [1, 0, 0]],
      [[0, 0, 0], [0, 0, 1], [0, 1, 0]],
      [[10, 0, 0], [0, 1, 0], [0, 0, 1]],
    ];
    for (const [o, u, v] of sides)
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const p = (a: number, b: number) => [0, 1, 2].map((k) => o![k]! + h * (a * u![k]! + b * v![k]!));
          out.push(...p(i, j), ...p(i + 1, j), ...p(i + 1, j + 1), ...p(i, j), ...p(i + 1, j + 1), ...p(i, j + 1));
        }
    return Float32Array.from(out);
  }

  it("a 19 200-triangle mesh becomes a 6-face solid, then accepts a fillet", () => {
    const doc = createImportedMeshPart("cube.stl", indexSoup(finerCube(40)));
    doc.id = "solid";
    doc.features[0]!.id = "m";
    doc.features.push({ id: "s", name: "S", type: "meshToSolid", body: "m", params: { merge: "yes" } });
    doc.features.push({ id: "f", name: "F", type: "fillet", params: { radius: "1" } });
    doc.rollback = doc.features.length;
    const t0 = performance.now();
    const r = engine.recompute(doc);
    console.info(`meshToSolid of 19 200 triangles + fillet: ${Math.round(performance.now() - t0)} ms`);
    expect(r.statuses.map((s) => (s.ok ? "ok" : s.error))).toEqual(["ok", "ok", "ok"]);
    expect(r.mesh!.bodies![0]!.kind ?? "solid").toBe("solid");
    expect(r.activeBody).toBe("m");
    expect(r.mass!.volume).toBeLessThan(1000);
    expect(r.mass!.volume).toBeGreaterThan(970);
    expect(new TextDecoder().decode(engine.exportShape("step", "solid"))).toContain("MANIFOLD_SOLID_BREP");
  }, 60_000);

  /** Rectangle o + [0, 1] u + [0, 1] v cut in n × n squares (u × v points outwards), appended to `out` as a soup. */
  function grid(out: number[], o: number[], u: number[], v: number[], n: number): void {
    const p = (a: number, b: number) => [0, 1, 2].map((k) => o[k]! + (u[k]! * a + v[k]! * b) / n);
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) out.push(...p(i, j), ...p(i + 1, j), ...p(i + 1, j + 1), ...p(i, j), ...p(i + 1, j + 1), ...p(i, j + 1));
  }

  /** Block 30 × 30 × 10 with a blind square pocket [10, 20]² of depth `d` from the top, every 10 mm cell cut in n × n squares. */
  function pocketBlock(d: number, n: number): Float32Array {
    const out: number[] = [];
    const t = 10;
    const b = t - d;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        const [x, y] = [10 * i, 10 * j];
        if (i !== 1 || j !== 1) grid(out, [x, y, t], [10, 0, 0], [0, 10, 0], n);
        grid(out, [x, y, 0], [0, 10, 0], [10, 0, 0], n);
      }
    for (let i = 0; i < 3; i++) {
      const s = 10 * i;
      grid(out, [s, 0, 0], [10, 0, 0], [0, 0, 10], n);
      grid(out, [s, 30, 0], [0, 0, 10], [10, 0, 0], n);
      grid(out, [0, s, 0], [0, 0, 10], [0, 10, 0], n);
      grid(out, [30, s, 0], [0, 10, 0], [0, 0, 10], n);
    }
    grid(out, [10, 10, b], [0, 10, 0], [0, 0, d], n);
    grid(out, [20, 10, b], [0, 0, d], [0, 10, 0], n);
    grid(out, [10, 10, b], [0, 0, d], [10, 0, 0], n);
    grid(out, [10, 20, b], [10, 0, 0], [0, 0, d], n);
    grid(out, [10, 10, b], [10, 0, 0], [0, 10, 0], n);
    return Float32Array.from(out);
  }

  it("regions mode: a ~500 000-triangle block with a pocket becomes an 11-face solid of exact volume", () => {
    const soup = pocketBlock(4, 86);
    const triangles = soup.length / 9;
    expect(triangles).toBe(34 * 2 * 86 * 86);
    const doc = createImportedMeshPart("stock.stl", indexSoup(soup));
    doc.id = "regions";
    doc.features[0]!.id = "m";
    doc.features.push({ id: "s", name: "S", type: "meshToSolid", body: "m", params: { merge: "yes", regions: "yes" } });
    doc.rollback = doc.features.length;
    const before = engine.memory();
    const t0 = performance.now();
    const r = engine.recompute(doc);
    const ms = Math.round(performance.now() - t0);
    const after = engine.memory();
    const mb = (n: number) => Math.round(n / 2 ** 20);
    console.info(
      `meshToSolid regions of ${triangles} triangles (import + conversion): ${ms} ms, WASM heap ${mb(before.heap)} → ${mb(after.heap)} MB, used ${mb(before.used)} → ${mb(after.used)} MB`,
    );
    expect(r.statuses.map((s) => (s.ok ? "ok" : s.error))).toEqual(["ok", "ok"]);
    expect(r.mesh!.bodies!).toHaveLength(1);
    expect(r.mesh!.bodies![0]!.kind ?? "solid").toBe("solid");
    expect(r.topology.faces).toHaveLength(11);
    expect(r.mass!.volume).toBeCloseTo(9000 - 400, 4);
  }, 120_000);
});
