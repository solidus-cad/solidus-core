import { createSignal } from "solid-js";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { newId } from "@solidus-cad/sdk";
import { t } from "../i18n.ts";
import { setMessage } from "../store.ts";
import { activate, discardDocuments, ws } from "../workspace.ts";
import { homeActive, showHome } from "../home/home.ts";
import { isNativeFile, nameOf, openFile } from "./documents.ts";
import { docFile, dropMemoryFiles, forgetDocFile, putMemoryFile } from "./fs.ts";
import { basename, extname, isSafeEntry, join } from "./path.ts";
import { buildPack } from "./pack.ts";
import { THUMBNAIL_FILE } from "./thumbnail.ts";

/**
 * Document templates (Home tab): a part, an assembly with its parts, or a module document, kept on this computer
 * (IndexedDB) as a pack — the same zip as File › Pack & Export. Opening a template gives new documents without a
 * file: fresh identifiers, no checkpoints; saving the head document asks where, and an assembly writes its parts
 * alongside it (documents.ts, saveDoc).
 */

export interface DocTemplate {
  id: string;
  name: string;
  /** Extension of the head document (".vpart", ".vasm"…). */
  ext: string;
  /** JPEG thumbnail as data URL. */
  thumb?: string;
  created: number;
}

interface StoredTemplate extends DocTemplate {
  data: Uint8Array;
}

const DB = "cad-templates";
const STORE = "templates";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: "id" });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = op(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const [list, setList] = createSignal<DocTemplate[]>([]);
export { list as templates };

/** Template being created or opened (cards disabled meanwhile). */
const [busy, setBusy] = createSignal(false);
export { busy as templateBusy };

async function refresh(): Promise<void> {
  try {
    const all = await run<StoredTemplate[]>("readonly", (s) => s.getAll() as IDBRequest<StoredTemplate[]>);
    setList(all.map(({ data: _, ...m }) => m).sort((a, b) => a.created - b.created));
  } catch {
    setList([]);
  }
}
void refresh();

export async function removeTemplate(id: string): Promise<void> {
  await run("readwrite", (s) => s.delete(id));
  await refresh();
}

export async function renameTemplate(id: string, name: string): Promise<void> {
  const tpl = await run<StoredTemplate | undefined>("readonly", (s) => s.get(id) as IDBRequest<StoredTemplate | undefined>);
  if (!tpl || !name.trim()) return;
  await run("readwrite", (s) => s.put({ ...tpl, name: name.trim() }));
  await refresh();
}

// --- Pack contents ----------------------------------------------------------------------------------------------

const MANIFEST = "pack.json";

function manifestOf(zip: Record<string, Uint8Array>): { root: string } | null {
  try {
    const m = JSON.parse(strFromU8(zip[MANIFEST]!)) as { format?: string; root?: unknown };
    return m.format === "cad.pack" && typeof m.root === "string" && zip[m.root] ? { root: m.root } : null;
  } catch {
    return null;
  }
}

function toDataUrl(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(s)}`;
}

/** Identifiers of the documents of a pack: each one's own (part, assembly) and those its references name. */
function docIds(inner: Record<string, Uint8Array>[]): Set<string> {
  const ids = new Set<string>();
  for (const files of inner) {
    for (const f of ["document.json", "assembly.json"]) {
      try {
        const id = files[f] && (JSON.parse(strFromU8(files[f]!)) as { id?: unknown }).id;
        if (typeof id === "string" && id) ids.add(id);
      } catch {
        // unreadable: left as is
      }
    }
    try {
      const refs = files["references.json"] && (JSON.parse(strFromU8(files["references.json"]!)) as { references?: { id?: unknown }[] }).references;
      for (const r of refs ?? []) if (typeof r.id === "string" && r.id) ids.add(r.id);
    } catch {
      // idem
    }
  }
  return ids;
}

/**
 * Copy of a pack for a template, or for a new use of it: checkpoints removed and, with `fresh`, every document
 * identifier replaced by a new one (two uses of a template never share their documents).
 */
function rewritePack(zip: Record<string, Uint8Array>, fresh: boolean): Record<string, Uint8Array> {
  const docs = Object.keys(zip).filter((p) => p !== MANIFEST && isNativeFile(p) && isSafeEntry(p));
  const inner = new Map(docs.map((p) => [p, unzipSync(zip[p]!)]));
  const map = new Map<string, string>();
  if (fresh) for (const id of docIds([...inner.values()])) map.set(id, newId());
  const out: Record<string, Uint8Array> = { [MANIFEST]: zip[MANIFEST]! };
  for (const [p, files] of inner) {
    const next: Zippable = {};
    for (const [f, data] of Object.entries(files)) {
      if (f.startsWith("checkpoints/")) continue;
      if (f === THUMBNAIL_FILE) next[f] = [data, { level: 0 }];
      else if (map.size && f.endsWith(".json")) {
        let text = strFromU8(data);
        for (const [from, to] of map) text = text.split(`"${from}"`).join(`"${to}"`);
        next[f] = strToU8(text);
      } else next[f] = data;
    }
    out[p] = zipSync(next, { level: 6 });
  }
  return out;
}

async function store(name: string, ext: string, zip: Record<string, Uint8Array>): Promise<void> {
  const clean = rewritePack(zip, false);
  const root = manifestOf(clean)!.root;
  const thumb = unzipSync(clean[root]!)[THUMBNAIL_FILE];
  const tpl: StoredTemplate = { id: newId(), name, ext, thumb: thumb?.length ? toDataUrl(thumb) : undefined, created: Date.now(), data: zipSync(clean, { level: 0 }) };
  await run("readwrite", (s) => s.put(tpl));
  await refresh();
  setMessage(t("tpl.added").replace("{name}", name));
}

// --- Creation ---------------------------------------------------------------------------------------------------

/** Template from an open document, in its current state (unsaved changes included). False if a reference is missing. */
export async function templateFromDoc(id: string): Promise<boolean> {
  const kind = ws.entries.find((e) => e.id === id)?.kind;
  const pack = buildPack(id);
  if (!pack || !kind) return false;
  const zip = unzipSync(pack.data);
  await store(nameOf(id), extname(manifestOf(zip)!.root), zip);
  return true;
}

/**
 * Runs `fn` with documents opened only to be read: those it opens are closed afterwards (those already open stay),
 * and the Home tab, which steps aside when a document opens, comes back.
 */
async function reading<T>(fn: () => Promise<T>): Promise<T> {
  const home = homeActive();
  const before = new Set(ws.entries.map((e) => e.id));
  const active = ws.activeId;
  try {
    return await fn();
  } finally {
    discardDocuments(ws.entries.filter((e) => !before.has(e.id)).map((e) => e.id));
    if (ws.entries.some((e) => e.id === active) && ws.activeId !== active) activate(active);
    if (home) showHome();
  }
}

/** Template from a file (recent document): opened in the background if it is not, then packed with its references. */
export async function templateFromPath(path: string): Promise<void> {
  if (busy()) return;
  setBusy(true);
  try {
    await reading(async () => {
      const id = await openFile(path, { activate: false });
      if (!id) return setMessage(t("tpl.error"));
      await templateFromDoc(id);
    });
  } finally {
    setBusy(false);
  }
}

let seq = 0;

/**
 * Dropped documents that no other dropped document references (by identifier or by file name), read from the files
 * themselves: documents already open elsewhere get new identifiers when read again, which would hide the link.
 */
function headsOf(files: { name: string; data: Uint8Array }[]): string[] {
  const info = files.map((f) => {
    try {
      const inner = unzipSync(f.data);
      const head = inner["document.json"] ?? inner["assembly.json"];
      const id = head && (JSON.parse(strFromU8(head)) as { id?: unknown }).id;
      const own = typeof id === "string" ? [id] : [];
      const refs = inner["references.json"] ? ((JSON.parse(strFromU8(inner["references.json"])) as { references?: { id?: string; path?: string }[] }).references ?? []) : [];
      return { name: f.name, own, refs };
    } catch {
      return { name: f.name, own: [], refs: [] };
    }
  });
  const used = (x: (typeof info)[number]) =>
    info.some((o) => o !== x && o.refs.some((r) => (r.id && x.own.includes(r.id)) || (r.path && basename(r.path).toLowerCase() === x.name.toLowerCase())));
  return info.filter((x) => !used(x)).map((x) => x.name);
}

/**
 * Templates from dropped or picked files: a pack (.zip) is kept as it is; native documents (an assembly with its
 * parts, a part…) are read together, and each one that no other dropped document uses becomes a template.
 */
export async function templatesFromFiles(files: File[]): Promise<void> {
  if (busy() || !files.length) return;
  setBusy(true);
  const base = `§templates/new-${++seq}`;
  try {
    let any = false;
    for (const f of files.filter((f) => extname(f.name) === ".zip")) {
      try {
        const zip = unzipSync(new Uint8Array(await f.arrayBuffer()));
        const m = manifestOf(zip);
        if (!m || !Object.keys(zip).every(isSafeEntry)) throw new Error("pack");
        await store(basename(m.root).replace(/\.[^.]+$/, ""), extname(m.root), zip);
        any = true;
      } catch {
        setMessage(t("tpl.error"));
      }
    }
    const natives = await Promise.all(files.filter((f) => isNativeFile(f.name)).map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
    if (natives.length) {
      for (const f of natives) putMemoryFile(join(base, f.name), f.data);
      await reading(async () => {
        for (const name of headsOf(natives)) {
          const id = await openFile(join(base, name), { activate: false });
          if (!id) setMessage(t("tpl.error"));
          else if (await templateFromDoc(id)) any = true;
        }
      });
    }
    if (!any && !natives.length) setMessage(t("tpl.unsupported"));
  } finally {
    dropMemoryFiles(base);
    setBusy(false);
  }
}

// --- Use --------------------------------------------------------------------------------------------------------

/** New documents from a template: the head document gets a tab, its parts are loaded with it, nothing has a file. */
export async function openTemplate(id: string): Promise<string | null> {
  if (busy()) return null;
  setBusy(true);
  const base = `§templates/open-${++seq}`;
  try {
    const tpl = await run<StoredTemplate | undefined>("readonly", (s) => s.get(id) as IDBRequest<StoredTemplate | undefined>);
    if (!tpl) throw new Error("template");
    const zip = rewritePack(unzipSync(tpl.data), true);
    const m = manifestOf(zip)!;
    for (const [p, data] of Object.entries(zip)) if (p !== MANIFEST && isSafeEntry(p)) putMemoryFile(join(base, p), data);
    const doc = await openFile(join(base, m.root), { activate: false });
    // Detached from the template: the first save asks where to write (parts alongside the assembly).
    for (const e of ws.entries) if (docFile(e.id)?.startsWith(base)) forgetDocFile(e.id);
    if (!doc) throw new Error("open");
    activate(doc);
    return doc;
  } catch {
    setMessage(t("tpl.openError"));
    return null;
  } finally {
    dropMemoryFiles(base);
    setBusy(false);
  }
}
