import { createPartDocument, newId, toBase64, type Feature, type PartDocument } from "./document.ts";

/**
 * Imported meshes ("importMesh" features, kind "mesh" bodies): the triangles of an STL, OBJ or 3MF file, embedded in
 * the part in the SMSH format read by cad-core (core/part/meshbody.hpp):
 *   "SMSH", u32 version (1), u32 node count, u32 triangle count, float32 xyz per node, uint32 abc per triangle,
 *   little-endian. Triangles counter-clockwise seen from outside.
 * The file itself is not kept: only its triangles, welded on exactly equal coordinates (about 2.5 times smaller than a
 * binary STL). The kernel welds again with a tolerance and drops the degenerate triangles.
 */
export interface TriangleMesh {
  /** xyz per node. */
  positions: Float32Array;
  /** Three node indices per triangle. */
  indices: Uint32Array;
}

const MAGIC = [0x53, 0x4d, 0x53, 0x48]; // "SMSH"

export function encodeMesh(mesh: TriangleMesh): Uint8Array {
  const nodes = mesh.positions.length / 3;
  const tris = mesh.indices.length / 3;
  const out = new Uint8Array(16 + nodes * 12 + tris * 12);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, 1, true);
  view.setUint32(8, nodes, true);
  view.setUint32(12, tris, true);
  let at = 16;
  for (const v of mesh.positions) (view.setFloat32(at, v, true), (at += 4));
  for (const i of mesh.indices) (view.setUint32(at, i, true), (at += 4));
  return out;
}

export function decodeMesh(bytes: Uint8Array): TriangleMesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || MAGIC.some((c, k) => bytes[k] !== c) || view.getUint32(4, true) !== 1) throw new Error("SMSH illisible");
  const nodes = view.getUint32(8, true);
  const tris = view.getUint32(12, true);
  if (bytes.length !== 16 + nodes * 12 + tris * 12) throw new Error("SMSH illisible");
  const positions = new Float32Array(nodes * 3);
  const indices = new Uint32Array(tris * 3);
  let at = 16;
  for (let k = 0; k < positions.length; k++, at += 4) positions[k] = view.getFloat32(at, true);
  for (let k = 0; k < indices.length; k++, at += 4) indices[k] = view.getUint32(at, true);
  return { positions, indices };
}

/** Indexed mesh of a triangle soup (9 floats per triangle, as in an STL): nodes with exactly equal coordinates merged. */
export function indexSoup(soup: Float32Array): TriangleMesh {
  const corners = soup.length / 3;
  const indices = new Uint32Array(corners);
  const positions: number[] = [];
  const seen = new Map<string, number>();
  const bits = new Uint32Array(soup.buffer, soup.byteOffset, soup.length);
  for (let c = 0; c < corners; c++) {
    const key = `${bits[3 * c]},${bits[3 * c + 1]},${bits[3 * c + 2]}`;
    let i = seen.get(key);
    if (i === undefined) {
      i = positions.length / 3;
      seen.set(key, i);
      positions.push(soup[3 * c]!, soup[3 * c + 1]!, soup[3 * c + 2]!);
    }
    indices[c] = i;
  }
  return { positions: Float32Array.from(positions), indices };
}

/** Fingerprint of a large buffer (two FNV-1a 32-bit lanes): kernel cache key, much faster than contentHash. */
export function meshHash(bytes: Uint8Array): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ bytes.length;
  for (let k = 0; k < bytes.length; k++) {
    a = Math.imul(a ^ bytes[k]!, 0x01000193);
    b = Math.imul(b ^ bytes[k]!, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/**
 * "importMesh" feature: a new mesh body. `scale`: factor to millimetres (an STL has no unit: 25.4 for inches),
 * an expression like the other parameters.
 */
export function importMeshFeature(fileName: string, mesh: TriangleMesh, scale = "1"): Feature {
  const bytes = encodeMesh(mesh);
  return {
    id: newId(),
    type: "importMesh",
    name: fileName,
    params: { scale },
    imported: { format: "mesh", fileName, hash: meshHash(bytes), data: toBase64(bytes) },
  };
}

/** Part made of a single mesh body (name: the file name without extension). */
export function createImportedMeshPart(fileName: string, mesh: TriangleMesh, scale = "1"): PartDocument {
  const doc = createPartDocument(fileName.replace(/\.(stl|obj|3mf)$/i, ""));
  doc.features.push(importMeshFeature(fileName, mesh, scale));
  doc.rollback = doc.features.length;
  return doc;
}
