/// <reference path="../virtual-modules.d.ts" />
import { unwrap } from "solid-js/store";
import type { MeshPayload, PartDocument, RecomputeResult } from "@solidus-cad/sdk";
import { pluginOwner } from "../plugins/features.ts";

/**
 * Display mesh kept in the .vpart: `mesh.bin`, the last recompute of the part (mesh, mass, statuses, sketches) with
 * the content it was computed from. An assembly that opens the part shows it at once, without recomputing it; the
 * part is recomputed only when its content changes (or when it is edited, in its own tab). The feature tree stays
 * the source: a file without `mesh.bin`, or whose content no longer matches it, is recomputed as before.
 *
 * Format: "CADM", u32 header length, JSON header, padding to 4 bytes, then the binary arrays of the mesh, in the
 * order of `header.arrays` (little-endian).
 */
export const MESH_FILE = "mesh.bin";

/**
 * Bump when the format of mesh.bin changes. A change to cad-core needs nothing: the build of the engine is part of
 * the key (`CORE_BUILD`).
 */
export const MESH_CACHE_REVISION = 1;

const MAGIC = 0x4d444143; // "CADM", little-endian

type ArrayName = "positions" | "normals" | "indices" | "faceGroups" | "edges" | "edgeGroups";
const ARRAYS: { name: ArrayName; type: "f32" | "u32" | "i32" }[] = [
  { name: "positions", type: "f32" },
  { name: "normals", type: "f32" },
  { name: "indices", type: "u32" },
  { name: "faceGroups", type: "i32" },
  { name: "edges", type: "f32" },
  { name: "edgeGroups", type: "i32" },
];

interface Header {
  revision: number;
  key: string;
  /** Lower bound of the deflection the mesh was computed with (large assembly), 0: full resolution. */
  minDeflection: number;
  arrays: { name: ArrayName; length: number }[];
  mesh: Pick<MeshPayload, "names" | "bodies" | "freeEdges"> | null;
  result: Omit<RecomputeResult, "mesh" | "ms" | "rebuilt" | "bodiesBefore">;
}

/** Recompute read from a file, with what it was computed from. */
export interface CachedMesh {
  key: string;
  minDeflection: number;
  result: RecomputeResult;
}

/** 53-bit hash (cyrb53) of a string, in hexadecimal. */
function hash(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Build of cad-core the application runs (vite-core-build.js): a mesh computed by another engine is recomputed. */
export const CORE_BUILD = typeof __CAD_CORE_BUILD__ === "string" ? __CAD_CORE_BUILD__ : "dev";

/**
 * Plugins the plugin features of the part are built with: the version loaded now, otherwise the one stored in the
 * feature (its frozen recipe is then used as is). A newer plugin rebuilds the recipe, perhaps another shape.
 */
function pluginVersions(doc: PartDocument): string {
  const out: string[] = [];
  for (const f of doc.features) {
    if (!f.plugin) continue;
    const loaded = pluginOwner(f.type);
    out.push(`${f.type}@${loaded?.version ?? f.plugin.version}`);
  }
  return [...new Set(out)].sort().join(",");
}

/**
 * What the mesh of a part depends on: the engine build, the plugins of its features, and its content without its
 * identifier (a copy of the file keeps its mesh), its analysis studies and its PMI annotations (as workspace.ts
 * `meshJson`).
 */
export function meshKey(doc: PartDocument): string {
  const root = unwrap(doc);
  const json = JSON.stringify(root, function (this: unknown, k: string, v: unknown) {
    if (k === "analysis" || k === "pmi" || k === "interfaces") return undefined;
    if (k === "id" && this === root) return undefined;
    return v;
  });
  return `${MESH_CACHE_REVISION}:${CORE_BUILD}:${hash(pluginVersions(root))}:${json.length}:${hash(json)}`;
}

export function encodeMeshCache(doc: PartDocument, r: RecomputeResult, minDeflection = 0): Uint8Array | undefined {
  const m = r.mesh;
  if (!m) return undefined;
  const header: Header = {
    revision: MESH_CACHE_REVISION,
    key: meshKey(doc),
    minDeflection,
    arrays: ARRAYS.map((a) => ({ name: a.name, length: m[a.name].length })),
    mesh: { names: m.names, bodies: m.bodies, freeEdges: m.freeEdges },
    result: {
      statuses: r.statuses,
      sketches: r.sketches,
      parameterErrors: r.parameterErrors,
      mass: r.mass,
      ...(r.faceFeatures ? { faceFeatures: r.faceFeatures } : {}),
      ...(r.activeBody ? { activeBody: r.activeBody } : {}),
      ...(r.partBodies ? { partBodies: r.partBodies } : {}),
    },
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const start = (8 + json.length + 3) & ~3;
  const size = ARRAYS.reduce((n, a) => n + m[a.name].byteLength, start);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  let offset = start;
  for (const a of ARRAYS) {
    const src = m[a.name];
    // Little-endian: every platform the application runs on.
    out.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), offset);
    offset += src.byteLength;
  }
  return out;
}

/** Key `mesh.bin` was computed with (header only, the arrays are not read); undefined if it is not a mesh.bin. */
export function meshCacheKey(data: Uint8Array | undefined): string | undefined {
  if (!data || data.length < 8) return undefined;
  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== MAGIC) return undefined;
    const length = view.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(data.subarray(8, 8 + length))) as Partial<Header>;
    return header.revision === MESH_CACHE_REVISION && typeof header.key === "string" ? header.key : undefined;
  } catch {
    return undefined;
  }
}

/** Reads `mesh.bin`; undefined if absent, damaged, or written by another revision of the meshing. */
export function decodeMeshCache(data: Uint8Array | undefined): CachedMesh | undefined {
  if (!data || data.length < 8) return undefined;
  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== MAGIC) return undefined;
    const length = view.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(data.subarray(8, 8 + length))) as Header;
    if (header.revision !== MESH_CACHE_REVISION) return undefined;
    let offset = (8 + length + 3) & ~3;
    const arrays = {} as Record<ArrayName, Float32Array | Uint32Array | Int32Array>;
    for (const { name, type } of ARRAYS) {
      const n = header.arrays.find((a) => a.name === name)?.length ?? 0;
      if (offset + n * 4 > data.length) return undefined;
      // Copy: aligned, and independent of the archive.
      const chunk = data.slice(offset, offset + n * 4).buffer;
      arrays[name] = type === "f32" ? new Float32Array(chunk) : type === "u32" ? new Uint32Array(chunk) : new Int32Array(chunk);
      offset += n * 4;
    }
    const mesh = { ...(header.mesh ?? {}), ...arrays } as MeshPayload;
    return { key: header.key, minDeflection: header.minDeflection ?? 0, result: { ...header.result, mesh, rebuilt: 0, ms: 0 } };
  } catch {
    return undefined;
  }
}

/** Meshes read with the parts, waiting for an assembly to show them (taken once: workspace.ts keeps them afterwards). */
const loaded = new Map<string, CachedMesh>();
/** Parts read in full from their file (the file can be written again as is), and those of them without a usable mesh. */
const owned = new Set<string>();
const missing = new Set<string>();

/**
 * Keeps the mesh of a part just read from its file (`id`: its identifier in the workspace). `own`: the part was read
 * in full from this file (not a copy of a part already open), which may then be written again to add its mesh.
 */
export function readMeshCache(files: Record<string, Uint8Array>, id: string, own: boolean): boolean {
  const c = decodeMeshCache(files[MESH_FILE]);
  if (c) loaded.set(id, c);
  else loaded.delete(id);
  if (own) owned.add(id);
  else owned.delete(id);
  if (own && !c) missing.add(id);
  else missing.delete(id);
  return !!c;
}

/** Is the part's file without a mesh for its content (and can it be written again to add one)? */
export function meshCacheMissing(id: string): boolean {
  return missing.has(id);
}

/** The part's file has just been written with its mesh. */
export function setMeshCacheWritten(id: string): void {
  missing.delete(id);
}

/**
 * Mesh read from the file of part `id`, if it was computed from its current content and is fine enough
 * (`minDeflection`: lower bound allowed by the assembly shown). Taken once.
 * `lightweight` (assembly opened in lightweight mode, assembly/lightState.ts): the mesh is also taken when only the
 * engine, the plugins or the display bound differ, as long as the content of the part is the same; it is then not
 * `exact` (not written back as is into the file: the part is recomputed first).
 */
export function takeMeshCache(id: string, doc: PartDocument, minDeflection: number): RecomputeResult | undefined;
export function takeMeshCache(id: string, doc: PartDocument, minDeflection: number, lightweight: true): { result: RecomputeResult; exact: boolean } | undefined;
export function takeMeshCache(id: string, doc: PartDocument, minDeflection: number, lightweight?: true): RecomputeResult | { result: RecomputeResult; exact: boolean } | undefined {
  const c = loaded.get(id);
  if (!c) return undefined;
  loaded.delete(id);
  // A mesh coarser than what this assembly allows (computed for a larger one) is recomputed.
  const exact = c.minDeflection <= minDeflection * 1.5 + 1e-9 && c.key === meshKey(doc);
  if (!exact && owned.has(id)) missing.add(id);
  if (lightweight) return exact || sameContent(c.key, doc) ? { result: c.result, exact } : undefined;
  return exact ? c.result : undefined;
}

/** Was the mesh of `key` computed from this content (whatever the engine and plugins)? */
function sameContent(key: string, doc: PartDocument): boolean {
  const tail = meshKey(doc).split(":").slice(-2).join(":");
  return key.endsWith(`:${tail}`);
}

/** Forgets the mesh read for a closed part. */
export function forgetMeshCache(id: string): void {
  loaded.delete(id);
  owned.delete(id);
  missing.delete(id);
}
