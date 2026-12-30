// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { canonicalJson, prettyJson } from "./hash.ts";

/**
 * "Unfolded" form of a document, for git: the archive `Name.vpart` becomes the folder `Name.vpart.d/`, made of readable
 * JSON (sorted keys, indented) split into stable files, so that two people who change two features touch two files.
 * - `cadycam.unfolded.json`: manifest (extension, JSON files of the archive, other files kept);
 * - each top-level JSON of the archive (`document.json`, `assembly.json`, `drawing.json`, `references.json`…) is written
 *   as a skeleton where each array of objects with ids (features, components, mates, sheets…) is replaced by the list of
 *   its ids, each item going to `<field>/<id>.json`; parameters and interfaces go to `parameters.json` and
 *   `interfaces.json`. With several document files in one archive, each one's split files go under `<stem>/`;
 * - heavy derived data (`shape.brp`, `mesh.bin`, `thumbnail.jpg`) is left out (the application computes it again at the
 *   opening) or kept as is (LFS, see gitattributes); other entries (checkpoints…) are kept as files under `files/`.
 * Folding the folder back gives the same document: same entries, same JSON values, same bytes for the others.
 */

export const UNFOLD_MANIFEST = "cadycam.unfolded.json";
export const UNFOLD_SUFFIX = ".d";
/** Derived data, computed again from the document: left out of the unfolded form, or kept in LFS. */
export const HEAVY_ENTRIES = ["shape.brp", "mesh.bin", "thumbnail.jpg"] as const;
/** Document extensions that unfold (the application's, and those of the modules: drawing, CAM program). */
export const DOC_EXTENSIONS = [".vpart", ".vasm", ".vdrw", ".vcam"] as const;
/** Fields written whole to their own file instead of one file per item. */
const WHOLE_FIELDS = ["parameters", "interfaces"];
const RAW_DIR = "files";

export interface UnfoldManifest {
  format: "cadycam.unfolded";
  version: 1;
  /** Extension of the archive (".vpart"…). */
  ext: string;
  /** Top-level JSON entries of the archive, written as skeletons (+ split files). */
  json: string[];
  /** Other entries kept: archive name → file in the folder. */
  raw: Record<string, string>;
}

interface SplitMarker {
  $unfolded: string;
  ids?: string[];
}

export class UnfoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnfoldError";
  }
}

/** Unfolded folder of a document path (`a/b.vpart` → `a/b.vpart.d`). */
export const unfoldedPath = (docPath: string): string => `${docPath.replace(/[\\/]+$/, "")}${UNFOLD_SUFFIX}`;
/** Document path of an unfolded folder (`a/b.vpart.d` → `a/b.vpart`), null if the path is not one. */
export function foldedPath(path: string): string | null {
  const p = path.replace(/[\\/]+$/, "");
  const m = /^(.*\.(vpart|vasm|vdrw|vcam))\.d$/i.exec(p);
  return m ? m[1]! : null;
}
export const isDocumentPath = (path: string): boolean => DOC_EXTENSIONS.some((e) => path.toLowerCase().endsWith(e));

/** Relative path, forward slashes, no `..`, not absolute, not empty: safe to join to a folder. */
export function safeRelative(p: string): boolean {
  if (!p || p.includes("\0") || p.includes("\\") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/** Item id usable as a file name on every system (no separators, no leading dot, not too long). */
const fileId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(id) && !id.endsWith(".");

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Array of objects whose ids are unique file names (case ignored: Windows and macOS). */
function splittable(v: unknown): v is { id: string }[] {
  if (!Array.isArray(v) || !v.length) return false;
  const seen = new Set<string>();
  for (const x of v) {
    if (!isObject(x) || !fileId(x.id)) return false;
    const k = x.id.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

const isMarker = (v: unknown): v is SplitMarker => isObject(v) && typeof v.$unfolded === "string" && Object.keys(v).every((k) => k === "$unfolded" || k === "ids");

/** Name of the folder of the split files of each JSON entry: "" for the only document file, `<stem>/` otherwise. */
function prefixes(json: string[]): Record<string, string> {
  const docs = json.filter((n) => n !== "references.json");
  return Object.fromEntries(json.map((n) => [n, docs.length === 1 && n === docs[0] ? "" : `${n.replace(/\.json$/, "")}/`]));
}

export interface UnfoldOptions {
  /** "omit" (default): heavy derived data left out; "keep": written as is (to be stored in LFS). */
  heavy?: "omit" | "keep";
}

/** Archive entries → files of the unfolded folder (paths relative to it). */
export function unfoldEntries(entries: Record<string, Uint8Array>, ext: string, opts: UnfoldOptions = {}): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const names = Object.keys(entries).sort();
  for (const n of names) if (!safeRelative(n)) throw new UnfoldError(`entry ${n}`);
  const json: string[] = [];
  const raw: Record<string, string> = {};
  const parsed: Record<string, unknown> = {};
  for (const n of names) {
    if ((HEAVY_ENTRIES as readonly string[]).includes(n) && opts.heavy !== "keep") {
      continue;
    }
    if (!n.includes("/") && n.endsWith(".json") && n !== UNFOLD_MANIFEST) {
      try {
        parsed[n] = JSON.parse(strFromU8(entries[n]!));
        json.push(n);
        continue;
      } catch {
        // not JSON after all: kept as is
      }
    }
    raw[n] = (HEAVY_ENTRIES as readonly string[]).includes(n) ? n : `${RAW_DIR}/${n}`;
  }
  const pre = prefixes(json);
  const put = (rel: string, data: Uint8Array) => {
    if (out[rel] || rel === UNFOLD_MANIFEST) throw new UnfoldError(`collision ${rel}`);
    out[rel] = data;
  };
  for (const n of json) {
    const v = parsed[n];
    const p = pre[n]!;
    // References: small, kept whole.
    if (!isObject(v) || isMarker(v) || n === "references.json") {
      put(n, strToU8(prettyJson(v)));
      continue;
    }
    const skeleton: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (!fileId(k) || isMarker(x)) {
        skeleton[k] = x;
      } else if (WHOLE_FIELDS.includes(k) && x !== undefined) {
        const file = `${p}${k}.json`;
        put(file, strToU8(prettyJson(x)));
        skeleton[k] = { $unfolded: file } satisfies SplitMarker;
      } else if (splittable(x)) {
        const dir = `${p}${k}`;
        for (const item of x) put(`${dir}/${item.id}.json`, strToU8(prettyJson(item)));
        skeleton[k] = { $unfolded: dir, ids: x.map((i) => i.id) } satisfies SplitMarker;
      } else skeleton[k] = x;
    }
    put(n, strToU8(prettyJson(skeleton)));
  }
  for (const [n, rel] of Object.entries(raw)) put(rel, entries[n]!);
  const manifest: UnfoldManifest = { format: "cadycam.unfolded", version: 1, ext: ext.toLowerCase(), json, raw };
  out[UNFOLD_MANIFEST] = strToU8(prettyJson(manifest));
  return out;
}

export function readManifest(data: Uint8Array): UnfoldManifest {
  let m: Partial<UnfoldManifest>;
  try {
    m = JSON.parse(strFromU8(data)) as Partial<UnfoldManifest>;
  } catch {
    throw new UnfoldError(UNFOLD_MANIFEST);
  }
  if (m?.format !== "cadycam.unfolded" || typeof m.version !== "number" || m.version > 1 || typeof m.ext !== "string" || !Array.isArray(m.json) || !isObject(m.raw)) throw new UnfoldError(UNFOLD_MANIFEST);
  return { format: "cadycam.unfolded", version: 1, ext: m.ext, json: m.json.map(String), raw: m.raw as Record<string, string> };
}

/** Reads a file of the folder (relative path); null if it is not there. */
export type FolderReader = (rel: string) => Promise<Uint8Array | null>;

/**
 * Unfolded folder → archive entries. The folder may come from someone else (git): every path is checked, and a
 * missing split file is an error (a merge that lost a file), never a document silently shorter.
 */
export async function foldEntries(read: FolderReader): Promise<{ ext: string; entries: Record<string, Uint8Array> }> {
  const mData = await read(UNFOLD_MANIFEST);
  if (!mData) throw new UnfoldError(UNFOLD_MANIFEST);
  const m = readManifest(mData);
  const need = async (rel: string): Promise<Uint8Array> => {
    if (!safeRelative(rel)) throw new UnfoldError(`path ${rel}`);
    const d = await read(rel);
    if (!d) throw new UnfoldError(`missing ${rel}`);
    return d;
  };
  const parse = async (rel: string): Promise<unknown> => {
    const text = strFromU8(await need(rel));
    try {
      return JSON.parse(text);
    } catch {
      throw new UnfoldError(/^(<<<<<<<|=======|>>>>>>>)/m.test(text) ? `conflict ${rel}` : `json ${rel}`);
    }
  };
  const entries: Record<string, Uint8Array> = {};
  for (const n of m.json) {
    if (!safeRelative(n) || n.includes("/")) throw new UnfoldError(`entry ${n}`);
    const v = await parse(n);
    if (!isObject(v) || isMarker(v)) {
      entries[n] = strToU8(JSON.stringify(v, null, 2));
      continue;
    }
    const doc: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (!isMarker(x)) doc[k] = x;
      else if (!x.ids) doc[k] = await parse(x.$unfolded);
      else {
        if (!Array.isArray(x.ids) || !x.ids.every(fileId)) throw new UnfoldError(`ids ${n}:${k}`);
        doc[k] = await Promise.all(x.ids.map((id) => parse(`${x.$unfolded}/${id}.json`)));
      }
    }
    entries[n] = strToU8(JSON.stringify(doc, null, 2));
  }
  for (const [n, rel] of Object.entries(m.raw)) {
    if (!safeRelative(n)) throw new UnfoldError(`entry ${n}`);
    entries[n] = await need(String(rel));
  }
  // Heavy data kept in LFS: absent (`git lfs` not installed, pointer file) → computed again like an omitted one.
  for (const n of HEAVY_ENTRIES) {
    if (entries[n] && isLfsPointer(entries[n]!)) delete entries[n];
  }
  return { ext: m.ext, entries };
}

/** Git LFS pointer file (the content was not fetched). */
export const isLfsPointer = (d: Uint8Array): boolean => d.length < 512 && strFromU8(d.subarray(0, 40)).startsWith("version https://git-lfs");

// --- Archives ---------------------------------------------------------------------------------------------------------------

/** Document archive → unfolded folder files. */
export function unfoldArchive(zip: Uint8Array, ext: string, opts: UnfoldOptions = {}): Record<string, Uint8Array> {
  return unfoldEntries(unzipSync(zip), ext, opts);
}

/** Derived data computed from a document content (`key`: the application's mesh key, docfiles/meshCache.ts). */
export interface CachedDerived {
  key: string;
  files: Record<string, Uint8Array>;
}

/**
 * Derived data put back into rebuilt entries: only when `cached` was computed from this very content
 * (`keyOf(entries)` gives the key of the folded document, null when it has none), and only heavy entries the folder
 * did not bring itself (LFS). Otherwise the entries stay as they are and the application recomputes.
 */
export function withCachedDerived(entries: Record<string, Uint8Array>, keyOf: (entries: Record<string, Uint8Array>) => string | null, cached: CachedDerived | null): Record<string, Uint8Array> {
  if (!cached) return entries;
  const key = keyOf(entries);
  if (!key || key !== cached.key) return entries;
  const out = { ...entries };
  for (const n of HEAVY_ENTRIES) if (!out[n] && cached.files[n]) out[n] = cached.files[n]!;
  return out;
}

/**
 * Unfolded folder → document archive (compressed like the application's: JPEG and mesh nearly as is). `derive`: adds
 * derived entries to the folded ones (local cache of meshes, see `withCachedDerived`).
 */
export async function foldArchive(read: FolderReader, derive?: (entries: Record<string, Uint8Array>) => Promise<Record<string, Uint8Array>>): Promise<{ ext: string; zip: Uint8Array }> {
  const folded = await foldEntries(read);
  const ext = folded.ext;
  const entries = derive ? await derive(folded.entries) : folded.entries;
  const files: Parameters<typeof zipSync>[0] = {};
  for (const [n, d] of Object.entries(entries)) files[n] = n === "thumbnail.jpg" ? [d, { level: 0 }] : n === "mesh.bin" ? [d, { level: 1 }] : d;
  return { ext, zip: zipSync(files, { level: 6 }) };
}

/** Reader over files held in memory (tests, export of a whole project as a zip). */
export const memoryReader =
  (files: Record<string, Uint8Array>, prefix = ""): FolderReader =>
  async (rel) =>
    files[prefix ? `${prefix}/${rel}` : rel] ?? null;

/**
 * Same document in both entry sets: same names (heavy data aside when `ignoreHeavy`), same JSON values (key order
 * aside), same bytes for the rest.
 */
export function sameEntries(a: Record<string, Uint8Array>, b: Record<string, Uint8Array>, ignoreHeavy = false): boolean {
  const keep = (n: string) => !(ignoreHeavy && (HEAVY_ENTRIES as readonly string[]).includes(n));
  const na = Object.keys(a).filter(keep).sort();
  const nb = Object.keys(b).filter(keep).sort();
  if (na.join("\0") !== nb.join("\0")) return false;
  return na.every((n) => {
    const x = a[n]!;
    const y = b[n]!;
    if (!n.includes("/") && n.endsWith(".json")) {
      try {
        return canonicalJson(JSON.parse(strFromU8(x))) === canonicalJson(JSON.parse(strFromU8(y)));
      } catch {
        // compared as bytes
      }
    }
    return x.length === y.length && x.every((v, i) => v === y[i]);
  });
}

export const sameArchive = (a: Uint8Array, b: Uint8Array, ignoreHeavy = false): boolean => sameEntries(unzipSync(a), unzipSync(b), ignoreHeavy);

/**
 * Files of an unfolded folder as its manifest and skeletons name them (to remove those a new unfolding no longer
 * writes: a deleted feature). Empty when there is no readable manifest.
 */
export async function unfoldedFileList(read: FolderReader): Promise<string[]> {
  const mData = await read(UNFOLD_MANIFEST);
  if (!mData) return [];
  let m: UnfoldManifest;
  try {
    m = readManifest(mData);
  } catch {
    return [];
  }
  const out = new Set<string>([UNFOLD_MANIFEST, ...Object.values(m.raw).map(String)]);
  for (const n of m.json) {
    out.add(n);
    const d = await read(n).catch(() => null);
    let v: unknown;
    try {
      v = d ? JSON.parse(strFromU8(d)) : null;
    } catch {
      continue;
    }
    if (!isObject(v)) continue;
    for (const x of Object.values(v)) {
      if (!isMarker(x)) continue;
      if (!x.ids) out.add(x.$unfolded);
      else if (Array.isArray(x.ids)) for (const id of x.ids) if (fileId(id)) out.add(`${x.$unfolded}/${id}.json`);
    }
  }
  return [...out].filter(safeRelative).sort();
}
