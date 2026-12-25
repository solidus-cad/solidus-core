import { describe, expect, it } from "vitest";
import type { PartDocument, RecomputeResult } from "@solidus-cad/sdk";
import { CORE_BUILD, decodeMeshCache, encodeMeshCache, meshCacheMissing, meshKey, MESH_FILE, readMeshCache, setMeshCacheWritten, takeMeshCache } from "../src/docfiles/meshCache.ts";
import { assemblyFloor } from "../src/assembly/displayFloor.ts";
import { pluginFeatureTypes } from "../src/plugins/features.ts";

const doc = (id: string, width = 10): PartDocument =>
  ({ format: "cad.part", id, name: "Bride", parameters: [], features: [{ id: "f1", type: "box", params: { width } }], appearance: { color: "#888" } }) as unknown as PartDocument;

const result = (): RecomputeResult => ({
  statuses: [{ id: "f1", ok: true }, { id: "f2", ok: false, error: "Arête introuvable" }],
  sketches: {},
  parameterErrors: {},
  mesh: {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceGroups: new Int32Array([0, 3, 0]),
    edges: new Float32Array([0, 0, 0, 1, 0, 0]),
    edgeGroups: new Int32Array([0, 2, 0]),
    names: { faces: ["f1/top"], edges: ["f1/e0"] },
  },
  mass: { volume: 1000, area: 600, center: [5, 5, 5] } as RecomputeResult["mass"],
  faceFeatures: ["f1"],
  rebuilt: 2,
  ms: 12,
});

describe("mesh.bin of the .vpart files", () => {
  it("gives back the mesh, the mass and the statuses it was written with", () => {
    const data = encodeMeshCache(doc("p1"), result(), 0.2)!;
    const c = decodeMeshCache(data)!;
    expect(c.key).toBe(meshKey(doc("p1")));
    expect(c.minDeflection).toBe(0.2);
    expect([...c.result.mesh!.indices]).toEqual([0, 1, 2]);
    expect([...c.result.mesh!.positions]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(c.result.mesh!.faceGroups).toBeInstanceOf(Int32Array);
    expect(c.result.mesh!.names).toEqual({ faces: ["f1/top"], edges: ["f1/e0"] });
    expect(c.result.mass?.volume).toBe(1000);
    expect(c.result.statuses[1]).toEqual({ id: "f2", ok: false, error: "Arête introuvable" });
    expect(c.result.faceFeatures).toEqual(["f1"]);
  });

  it("writes nothing without a mesh, and ignores a damaged or foreign file", () => {
    expect(encodeMeshCache(doc("p1"), { ...result(), mesh: null })).toBeUndefined();
    const data = encodeMeshCache(doc("p1"), result())!;
    expect(decodeMeshCache(data.slice(0, 20))).toBeUndefined();
    expect(decodeMeshCache(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeUndefined();
    expect(decodeMeshCache(undefined)).toBeUndefined();
  });

  it("depends on the content of the part, not on its identifier, its studies or its annotations", () => {
    expect(meshKey(doc("a"))).toBe(meshKey(doc("b")));
    expect(meshKey({ ...doc("a"), analysis: { studies: [1] }, pmi: [2] } as unknown as PartDocument)).toBe(meshKey(doc("a")));
    expect(meshKey(doc("a", 20))).not.toBe(meshKey(doc("a")));
    // A feature identifier is content.
    const renamed = doc("a");
    (renamed.features[0] as { id: string }).id = "f9";
    expect(meshKey(renamed)).not.toBe(meshKey(doc("a")));
  });

  it("is taken once, for the content it was computed from and if it is fine enough", () => {
    const files = { [MESH_FILE]: encodeMeshCache(doc("x"), result())! };
    readMeshCache(files, "p1", true);
    expect(meshCacheMissing("p1")).toBe(false);
    expect(takeMeshCache("p1", doc("p1"), 0)?.mass?.volume).toBe(1000);
    expect(takeMeshCache("p1", doc("p1"), 0)).toBeUndefined(); // taken

    readMeshCache(files, "p2", true);
    expect(takeMeshCache("p2", doc("p2", 30), 0)).toBeUndefined(); // part changed since
    expect(meshCacheMissing("p2")).toBe(true);
    setMeshCacheWritten("p2");
    expect(meshCacheMissing("p2")).toBe(false);

    // Coarse mesh (large assembly): not used in a small one, used in an assembly as large.
    const coarse = { [MESH_FILE]: encodeMeshCache(doc("x"), result(), 0.5)! };
    readMeshCache(coarse, "p3", true);
    expect(takeMeshCache("p3", doc("p3"), 0)).toBeUndefined();
    readMeshCache(coarse, "p3", true);
    expect(takeMeshCache("p3", doc("p3"), 0.5)).toBeDefined();
  });

  it("lightweight: taken for the same content even when coarser, not exact then; never for another content", () => {
    const coarse = { [MESH_FILE]: encodeMeshCache(doc("x"), result(), 0.5)! };
    readMeshCache(coarse, "l1", true);
    const light = takeMeshCache("l1", doc("l1"), 0, true);
    expect(light?.exact).toBe(false);
    expect(light?.result.mass?.volume).toBe(1000);
    expect(meshCacheMissing("l1")).toBe(true); // written again once recomputed
    readMeshCache({ [MESH_FILE]: encodeMeshCache(doc("x"), result())! }, "l2", true);
    expect(takeMeshCache("l2", doc("l2"), 0, true)?.exact).toBe(true);
    readMeshCache(coarse, "l3", true);
    expect(takeMeshCache("l3", doc("l3", 30), 0, true)).toBeUndefined();
  });

  it("flags the files to complete only when they were read in full", () => {
    readMeshCache({}, "own", true);
    readMeshCache({}, "copy", false);
    expect(meshCacheMissing("own")).toBe(true);
    expect(meshCacheMissing("copy")).toBe(false);
  });

  it("depends on the engine build", () => {
    expect(CORE_BUILD).toMatch(/^[0-9a-f]{16}$/);
    expect(meshKey(doc("a"))).toContain(`:${CORE_BUILD}:`);
  });

  it("depends on the version of the plugins of the features, loaded or else stored", () => {
    const withPlugin = (version: string): PartDocument => {
      const d = doc("a");
      d.features.push({ id: "g1", type: "gears/spur", params: {}, plugin: { id: "gears", version, recipe: { ops: [] } } } as never);
      return d;
    };
    // Plugin not loaded: the stored recipe is used, keyed by its version (the recipe itself is content).
    const stored = meshKey(withPlugin("1.0.0"));
    expect(meshKey(withPlugin("1.0.0"))).toBe(stored);
    // The same version loaded: same shape, same key.
    const t = { id: "gears/spur", pluginId: "gears", definition: { params: [] }, build: async () => ({ ops: [] }) } as never;
    const off = pluginFeatureTypes.add({ ...(t as object), version: "1.0.0" } as never);
    expect(meshKey(withPlugin("1.0.0"))).toBe(stored);
    off();
    // A newer plugin loaded: the recipe will be rebuilt, the mesh kept in the file no longer counts.
    const off2 = pluginFeatureTypes.add({ ...(t as object), version: "1.1.0" } as never);
    expect(meshKey(withPlugin("1.0.0"))).not.toBe(stored);
    off2();
  });
});

describe("mesh deflection bound of a large assembly", () => {
  const at = (x: number, y = 0, z = 0, skeleton = false) => ({ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1], skeleton });

  it("leaves small assemblies at full resolution", () => {
    expect(assemblyFloor(Array.from({ length: 19 }, (_, i) => at(i * 100)))).toBe(0);
  });

  it("follows the extent of the occurrences, skeletons excluded", () => {
    // 2 m along X: 0.4 mm.
    expect(assemblyFloor(Array.from({ length: 21 }, (_, i) => at(i * 100)))).toBeCloseTo(0.4);
    const skeletons = [...Array.from({ length: 20 }, () => at(0)), at(5000, 0, 0, true)];
    expect(assemblyFloor(skeletons)).toBe(0);
  });
});
