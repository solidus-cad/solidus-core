import { strFromU8 } from "fflate";
import type { PartDocument } from "@solidus-cad/sdk";
import { decodeMeshCache, encodeMeshCache, meshCacheKey, meshKey, MESH_FILE } from "@app/docfiles/meshCache.ts";
import { canonicalJson, withCachedDerived, type CachedDerived } from "../engine/index.ts";

/**
 * Keys of the derived data cache (derived-cache.ts), without I/O. The application's `meshKey` hashes the document as
 * it is written; a document rebuilt from git has its keys sorted (unfolded JSON), so the cache is keyed by the mesh key
 * of the sorted document, the same before and after the trip through git. The mesh put back gets the key of the rebuilt
 * document in its header, so the application takes it as is.
 */

const parsePart = (entries: Record<string, Uint8Array>): PartDocument | null => {
  try {
    const doc = entries["document.json"] ? (JSON.parse(strFromU8(entries["document.json"])) as PartDocument) : null;
    return doc?.format === "cad.part" ? doc : null;
  } catch {
    return null;
  }
};

/** Cache key of a part: the mesh key of its sorted form (null: not a part). */
export function partCacheKey(entries: Record<string, Uint8Array>): string | null {
  const doc = parsePart(entries);
  return doc ? meshKey(JSON.parse(canonicalJson(doc)) as PartDocument) : null;
}

/** Key to keep the derived entries of a saved archive under: null when its mesh was not computed from its content. */
export function savedCacheKey(entries: Record<string, Uint8Array>): string | null {
  const doc = parsePart(entries);
  if (!doc || meshCacheKey(entries[MESH_FILE]) !== meshKey(doc)) return null;
  return partCacheKey(entries);
}

/** Rebuilt entries with the cached derived data of the same content, the mesh header keyed for the rebuilt document. */
export function injectCached(entries: Record<string, Uint8Array>, cached: CachedDerived | null): Record<string, Uint8Array> {
  const out = withCachedDerived(entries, partCacheKey, cached);
  const doc = parsePart(out);
  const m = out !== entries && doc ? decodeMeshCache(out[MESH_FILE]) : undefined;
  if (!doc || out === entries) return out;
  const bin = m ? encodeMeshCache(doc, m.result, m.minDeflection) : undefined;
  if (bin) out[MESH_FILE] = bin;
  else delete out[MESH_FILE];
  return out;
}
