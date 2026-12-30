import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { decodeMeshCache, encodeMeshCache, meshKey } from "@app/docfiles/meshCache.ts";
import type { PartDocument, RecomputeResult } from "@solidus-cad/sdk";
import { foldArchive, memoryReader, unfoldArchive, type CachedDerived } from "../src/engine/index.ts";
import { injectCached, partCacheKey, savedCacheKey } from "../src/ui/derived-key.ts";

/** Rebuild of an archive from git with the local cache of derived data (ui/derived-cache.ts), keyed by the app's mesh key. */
const part = (depth: string) =>
  ({
    format: "cad.part",
    formatVersion: 1,
    name: "Bride",
    id: "p1",
    units: "mm",
    parameters: [],
    features: [{ name: "Extrusion", id: "ex1", type: "extrude", params: { depth } }],
    rollback: 1,
    appearance: { color: "#888888" },
  }) as unknown as PartDocument;
const result = {
  statuses: [{ id: "ex1", ok: true }],
  sketches: {},
  parameterErrors: {},
  mass: null,
  rebuilt: 1,
  ms: 1,
  mesh: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), faceGroups: new Int32Array([0, 3, 0]), edges: new Float32Array(0), edgeGroups: new Int32Array(0) },
} as unknown as RecomputeResult;
const shape = new Uint8Array([5, 6]);
const saved = (doc: PartDocument) => ({ "document.json": strToU8(JSON.stringify(doc)), "mesh.bin": encodeMeshCache(doc, result)!, "shape.brp": shape });

async function rebuilt(doc: PartDocument, cached: CachedDerived) {
  // In git: text only (heavy data left out by the unfolding).
  const files = unfoldArchive(zipSync(saved(doc)), ".vpart");
  expect(Object.keys(files)).not.toContain("mesh.bin");
  const { zip } = await foldArchive(memoryReader(files), async (e) => injectCached(e, cached));
  return unzipSync(zip);
}

describe("derived data cache", () => {
  const entries = saved(part("10"));
  const key = savedCacheKey(entries)!;
  const cached: CachedDerived = { key, files: { "mesh.bin": entries["mesh.bin"], "shape.brp": shape } };

  it("keys a saved part whose mesh matches its content, by its sorted form", () => {
    expect(key).toBe(partCacheKey({ "document.json": strToU8(JSON.stringify(JSON.parse(JSON.stringify(part("10"))))) }));
    expect(savedCacheKey({ ...entries, "mesh.bin": encodeMeshCache(part("11"), result)! })).toBeNull();
  });

  it("puts the cached mesh back when the key matches the content, keyed for the rebuilt document", async () => {
    const e = await rebuilt(part("10"), cached);
    expect(e["shape.brp"]).toEqual(shape);
    const doc = JSON.parse(new TextDecoder().decode(e["document.json"])) as PartDocument;
    const m = decodeMeshCache(e["mesh.bin"]);
    expect(m?.key).toBe(meshKey(doc));
    expect(Array.from(m!.result.mesh!.indices)).toEqual([0, 1, 2]);
  });

  it("leaves it out when the content changed (the application recomputes)", async () => {
    const e = await rebuilt(part("12"), cached);
    expect(e["mesh.bin"]).toBeUndefined();
    expect(e["shape.brp"]).toBeUndefined();
  });
});
