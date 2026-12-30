import { strFromU8, strToU8, unzipSync } from "fflate";
import { docFs } from "@app/docfiles/fs.ts";
import { MESH_FILE } from "@app/docfiles/meshCache.ts";
import { HEAVY_ENTRIES, PROJECT_DIR, sha256Hex, type CachedDerived } from "../engine/index.ts";
import { injectCached, partCacheKey, savedCacheKey } from "./derived-key.ts";
import { fullPath } from "./store.ts";

/**
 * Local cache of derived data for git projects (text only in git, meshes rebuilt locally): `mesh.bin`, `shape.brp` and
 * `thumbnail.jpg` of each part saved in a git-linked project are kept in `.cadycam/cache/derived/<k>/` (ignored by git),
 * keyed by the mesh key of the application (docfiles/meshCache.ts `meshKey`: revision, engine build, plugins, content;
 * of the sorted document, see derived-key.ts).
 * When an archive is rebuilt from its unfolded folder (pull, clone, conflicts), the entries computed from that very
 * content are put back: the part opens without a recompute. Least recently used entries go past the size cap
 * (2 GB by default, `localStorage["cadycam.derivedCacheMB"]`).
 */

export const DERIVED_DIR = `${PROJECT_DIR}/cache/derived`;
const INDEX = `${DERIVED_DIR}/index.json`;
const CAP_KEY = "cadycam.derivedCacheMB";

interface Entry {
  key: string;
  size: number;
  used: number;
}
type Index = Record<string, Entry>;

export const derivedCacheCap = (): number => {
  const mb = Number(globalThis.localStorage?.getItem(CAP_KEY) ?? "");
  return (Number.isFinite(mb) && mb > 0 ? mb : 2048) * 1024 * 1024;
};

const slot = async (key: string): Promise<string> => (await sha256Hex(key)).slice(0, 32);
const fileOf = (k: string, name: string) => fullPath(`${DERIVED_DIR}/${k}/${name}`);

async function readIndex(): Promise<Index> {
  try {
    const p = fullPath(INDEX);
    return (await docFs.exists(p)) ? (JSON.parse(strFromU8(await docFs.read(p))) as Index) : {};
  } catch {
    return {};
  }
}
const writeIndex = (i: Index) => docFs.write(fullPath(INDEX), strToU8(JSON.stringify(i)));

/** A git-linked project: the root has the `.gitattributes` the Projet git dialog writes. */
export async function gitLinked(): Promise<boolean> {
  try {
    const p = fullPath(".gitattributes");
    return (await docFs.exists(p)) && strFromU8(await docFs.read(p)).includes("cadycam");
  } catch {
    return false;
  }
}

/** Keeps the derived entries of a saved archive, if its mesh was computed from its content. */
export async function putDerived(zip: Uint8Array): Promise<boolean> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip, { filter: (f) => f.name === "document.json" || (HEAVY_ENTRIES as readonly string[]).includes(f.name) });
  } catch {
    return false;
  }
  const key = savedCacheKey(entries);
  if (!key) return false;
  const k = await slot(key);
  const index = await readIndex();
  let size = 0;
  if (index[k]?.key !== key) {
    for (const n of HEAVY_ENTRIES) {
      const d = entries[n];
      if (!d) continue;
      await docFs.write(fileOf(k, n), d);
      size += d.length;
    }
  } else size = index[k]!.size;
  index[k] = { key, size, used: Date.now() };
  await evict(index, derivedCacheCap());
  await writeIndex(index);
  return true;
}

/** Least recently used entries out until the cache fits (a file that cannot be removed is emptied). */
async function evict(index: Index, cap: number): Promise<void> {
  let total = Object.values(index).reduce((n, e) => n + e.size, 0);
  for (const [k, e] of Object.entries(index).sort((a, b) => a[1].used - b[1].used)) {
    if (total <= cap) break;
    for (const n of HEAVY_ENTRIES) {
      const p = fileOf(k, n);
      if (!(await docFs.exists(p).catch(() => false))) continue;
      await (docFs.remove ? docFs.remove(p).catch(() => docFs.write(p, new Uint8Array())) : docFs.write(p, new Uint8Array()));
    }
    total -= e.size;
    delete index[k];
  }
}

/** Cached derived data of these entries' content, or null. */
async function getDerived(key: string): Promise<CachedDerived | null> {
  const k = await slot(key);
  const index = await readIndex();
  if (index[k]?.key !== key) return null;
  const files: Record<string, Uint8Array> = {};
  for (const n of HEAVY_ENTRIES) {
    const p = fileOf(k, n);
    if (await docFs.exists(p).catch(() => false)) {
      const d = await docFs.read(p);
      if (d.length) files[n] = d;
    }
  }
  if (!files[MESH_FILE]) return null;
  index[k] = { ...index[k]!, used: Date.now() };
  await writeIndex(index).catch(() => undefined);
  return { key, files };
}

/** `derive` of foldArchive: the cached entries of the folded content, when there are some. */
export async function addCachedDerived(entries: Record<string, Uint8Array>): Promise<Record<string, Uint8Array>> {
  const key = partCacheKey(entries);
  if (!key) return entries;
  return injectCached(entries, await getDerived(key).catch(() => null));
}
