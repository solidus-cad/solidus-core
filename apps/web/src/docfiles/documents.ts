import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { unwrap } from "solid-js/store";
import { newId, type AssemblyDocument, type PartDocument } from "@solidus-cad/sdk";
import { readMachineArchive } from "@solidus-cad/assembly";
import { setMessage } from "../store.ts";
import {
  activate,
  addPartDocument,
  assemblyDoc,
  canonical,
  finalPartResult,
  hideTab,
  isDirty,
  markSaved,
  openAssemblyBundle,
  partDoc,
  referenceBox,
  refreshAssembly,
  releaseUnusedDocuments,
  remapAssemblyRef,
  replaceFromFile,
  ws,
} from "../workspace.ts";
import { addUnloaded, isUnloadedIn, removeUnloaded, unloadedRefs } from "./unloaded.ts";
import { readCheckpoints, writeCheckpoints } from "../checkpoints.ts";
import { t } from "../i18n.ts";
import { docAtPath, docFile, docFs, FileAccessError, outsideProjectSignal, setDocFile, type FileFilter } from "./fs.ts";
import { basename, dirname, extname, join, relative, safeFileName } from "./path.ts";
import { missingRefs, setMissing, type DocReference } from "./missing.ts";
import { announceWrite, onFileWritten } from "./sync.ts";
import { readThumbnail, thumbnailOf, THUMBNAIL_FILE } from "./thumbnail.ts";
import { prepareShape, readShape, shapeOf, SHAPE_FILE } from "./shape.ts";
import { encodeMeshCache, meshCacheMissing, meshKey, MESH_FILE, readMeshCache, setMeshCacheWritten } from "./meshCache.ts";
import { touchRecent } from "./recent.ts";

/**
 * Documents saved as separate files:
 * - `.vpart` : `document.json` (+ checkpoints) ;
 * - `.vasm`: `assembly.json` + `references.json` (parts and sub-assemblies, by path) + checkpoints;
 * - both: `thumbnail.jpg`, image of the 3D view at the last save (thumbnail.ts), and `shape.brp`, exact shape for
 *   other programs (shape.ts);
 * - `.vpart`: `mesh.bin`, its last display mesh, so that an assembly shows it without recomputing it (meshCache.ts).
 * Modules add their own documents (drawing `.vdrw`, CAM program `.vcam`…) with `registerModuleDoc`.
 * A reference keeps its path relative to the file that contains it, and its absolute path as a fallback.
 * If neither is found, it is flagged (missing.ts) and the user replaces it.
 * Older files, which embedded their parts (`parts/`, `assemblies/`), still open; these parts
 * are written to their own files on the first save.
 */

export const PART_FILTER: FileFilter = { name: "Pièce cadycam", exts: ["vpart"] };
export const ASSEMBLY_FILTER: FileFilter = { name: "Assemblage cadycam", exts: ["vasm"] };

/**
 * Document of a module registered as an assembly: its content in the archive, and path references
 * (`references.json`) to the parts and assemblies it uses.
 */
export interface ModuleDocCodec {
  /** Kind of document (DocKind.kind). */
  kind: string;
  /** Picker filter; its first extension is that of the saved files. */
  filter: FileFilter;
  /** Parts and assemblies used directly. */
  refs(id: string): { id: string; kind: "part" | "assembly" }[];
  /** The document's own files in the archive (without the referenced documents). */
  write(id: string): Record<string, Uint8Array>;
  /**
   * Opens the document of an archive without activating it; `freeId` gives the identifier to assign to it (a new one if
   * is already taken). Returns this identifier. Older files may embed their documents: open them too.
   */
  read(files: Record<string, Uint8Array>, freeId: (id: string | undefined) => string): string;
  /** Re-designates a referenced document (file found under another identifier, or replaced). */
  remap(id: string, from: string, to: string): void;
}

let modules: ModuleDocCodec[] = [];

/** Like registerDocKind: a re-enabled module replaces its previous registration. */
export function registerModuleDoc(codec: ModuleDocCodec): void {
  modules = [...modules.filter((m) => m.kind !== codec.kind), codec];
}

const moduleOf = (kind: string | undefined) => modules.find((m) => m.kind === kind);

/** Formats opened by File › Open: application and module documents. */
export function nativeFilters(): FileFilter[] {
  const own = [PART_FILTER, ASSEMBLY_FILTER, ...modules.map((m) => m.filter)];
  return [{ name: "cadycam", exts: own.flatMap((f) => f.exts) }, ...own];
}

/** Is the file a native document (application or module)? */
export const isNativeFile = (name: string) => nativeFilters()[0]!.exts.some((e) => name.toLowerCase().endsWith(`.${e}`));

type Kind = string;
const BUILTIN: Record<string, FileFilter> = { part: PART_FILTER, assembly: ASSEMBLY_FILTER };
const filterOf = (kind: Kind): FileFilter => BUILTIN[kind] ?? moduleOf(kind)!.filter;
export const extOf = (kind: Kind) => `.${filterOf(kind).exts[0]}`;

/** Is this document kind saved to its own file? */
export const isFileKind = (k: string | undefined): k is Kind => !!k && !!(BUILTIN[k as Kind] || moduleOf(k as Kind));

export const kindOf = (id: string): Kind | undefined => {
  const k = ws.entries.find((e) => e.id === id)?.kind;
  return isFileKind(k) ? k : undefined;
};

/** Does the document save to its own file, with its references (saveDoc)? */
export const isFileDoc = (id: string) => !!kindOf(id);

/** Replaces, in a module document (drawing…), a missing referenced document. */
export function remapRef(owner: string, from: string, to: string): void {
  const k = kindOf(owner);
  if (k && !BUILTIN[k]) moduleOf(k)!.remap(owner, from, to);
}

export const nameOf = (id: string) => ws.entries.find((e) => e.id === id)?.name ?? "document";

interface ReferencesFile {
  format: "cad.references";
  references: DocReference[];
}

function readReferences(files: Record<string, Uint8Array>): DocReference[] {
  const raw = files["references.json"];
  if (!raw) return [];
  const r = JSON.parse(strFromU8(raw)) as ReferencesFile;
  return r.format === "cad.references" && Array.isArray(r.references) ? r.references : [];
}

/** Part of a .vpart archive. */
export function readPartArchive(data: Uint8Array): { doc: PartDocument; files: Record<string, Uint8Array> } {
  const files = unzipSync(data);
  const doc = JSON.parse(strFromU8(files["document.json"]!)) as PartDocument;
  if (doc.format !== "cad.part") throw new Error();
  return { doc, files };
}

/** Documents referenced directly by an assembly or a module document (drawing…). */
export function directRefs(id: string): { id: string; kind: "part" | "assembly" }[] {
  const out = new Map<string, "part" | "assembly">();
  const k = kindOf(id);
  if (k === "assembly") {
    for (const c of assemblyDoc(id)?.components ?? []) {
      if (c.assemblyId) out.set(c.assemblyId, "assembly");
      else if (c.partId) out.set(c.partId, "part");
    }
  } else if (k && k !== "part") {
    for (const r of moduleOf(k)!.refs(id)) out.set(r.id, r.kind);
  }
  return [...out].map(([id, kind]) => ({ id, kind }));
}

/**
 * Missing references of a document still to be resolved: still used, and whose document is not
 * loaded in the meantime (occurrence replaced, or chosen file that is this document, renamed).
 */
export function unresolvedRefs(owner: string): DocReference[] {
  const refs = missingRefs(owner);
  if (!refs.length) return refs;
  const used = new Set(directRefs(owner).map((r) => r.id));
  return refs.filter((r) => used.has(r.id) && !partDoc(r.id) && !assemblyDoc(r.id));
}

// --- Ouverture -------------------------------------------------------------------------------------------

/** Missing references at opening, per document containing them (shown to the user afterwards). */
const pendingMissing = new Map<string, DocReference[]>();

/**
 * Opens a document (and, recursively, those it references). Returns its identifier, null if it is unreadable.
 * Already open from this file: simply found again.
 */
export async function openFile(path: string, opts: { activate?: boolean; skip?: ReadonlySet<string> } = {}): Promise<string | null> {
  // Opened by the user, not already open: an automatic copy of the file may be offered instead (autosaveSession.ts).
  const open = docAtPath(path);
  if (openHook && opts.activate !== false && !(open && ws.entries.some((e) => e.id === open))) {
    const id = await openHook(path);
    if (id) {
      activate(id);
      touchRecent(path, id, nameOf(id));
      return id;
    }
  }
  const id = await opening(() => load(path, new Set(), newReading(opts.skip)), opts);
  if (id && opts.activate !== false) touchRecent(path, id, nameOf(id));
  return id;
}

/** Before a file is opened by the user: returns the document opened in its place, or null to read the file. */
let openHook: ((path: string) => Promise<string | null>) | null = null;
export function setOpenHook(fn: typeof openHook): void {
  openHook = fn;
}

/** Called after each document file written by this window. */
const writeListeners = new Set<(path: string) => void>();
export function onDocWritten(fn: (path: string) => void): void {
  writeListeners.add(fn);
}

/**
 * Imports a native document read from outside the project folder (File › Import): it is not linked to a file, and
 * its path references cannot be followed (reported missing, except for documents already open).
 * Older files, which embed their parts, thus open in full.
 */
export function importNative(name: string, data: Uint8Array): Promise<string | null> {
  return opening(() => loadBytes(data, extname(name), null, new Set(), newReading()), {});
}

async function opening(run: () => Promise<string | null>, opts: { activate?: boolean }): Promise<string | null> {
  pendingMissing.clear();
  try {
    const id = await run();
    if (id && opts.activate !== false) activate(id);
    return id;
  } catch {
    setMessage(t("status.openError"));
    return null;
  } finally {
    for (const [owner, refs] of pendingMissing) setMissing(owner, refs);
    pendingMissing.clear();
  }
}

/**
 * Reopens a document from its content kept by the crash recovery (encodeDoc), without activating it; `path`: its file,
 * from which its relative references are resolved. Its references already open are found again; the others are read
 * from their files. Null if the content is unreadable or its kind unknown (module not loaded).
 */
export function restoreBytes(data: Uint8Array, kind: string, path: string | undefined): Promise<string | null> {
  if (!BUILTIN[kind] && !moduleOf(kind)) return Promise.resolve(null);
  return opening(() => loadBytes(data, extOf(kind), path ?? null, new Set(path ? [path] : []), newReading()), { activate: false });
}

/**
 * Free identifier for a document read: a document open elsewhere (file copy, version without a file)
 * may carry the same one; the file read then receives a new one.
 */
function freeId(id: string | undefined): string {
  return !id || ws.entries.some((e) => e.id === id) ? newId() : id;
}

/**
 * Files being read during one opening, by path: the references of an assembly are read in parallel, and a part used
 * by two sub-assemblies is read only once (the second waits for the first). `waits`: which file waits for which;
 * waiting for a file that (indirectly) waits for us would never end: such a reference is circular.
 */
interface Reading {
  files: Map<string, Promise<string | null>>;
  waits: Map<string, Set<string>>;
  /** References not to read (partial loading, unloaded.ts): kept unloaded by the documents that use them. */
  skip?: ReadonlySet<string>;
}

const newReading = (skip?: ReadonlySet<string>): Reading => ({ files: new Map(), waits: new Map(), ...(skip?.size ? { skip } : {}) });

/** References of an assembly file (Open options: what may be left unloaded). */
export async function fileReferences(path: string): Promise<DocReference[]> {
  return readReferences(unzipSync(await docFs.read(path)));
}

/** Does `from` wait, directly or not, for `to`? */
function waitsFor(reading: Reading, from: string, to: string, seen = new Set<string>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return [...(reading.waits.get(from) ?? [])].some((n) => waitsFor(reading, n, to, seen));
}

/** `ancestors`: files of the branch being opened, the one that references `path` last. */
async function load(path: string, ancestors: Set<string>, reading: Reading): Promise<string | null> {
  // Unfolded folder (`Name.vpart.d`, git): the document's file is `Name.vpart`, read from the folder while it is absent.
  path = path.replace(/(\.(?:vpart|vasm|vdrw|vcam))\.d\/?$/i, "$1");
  const open = docAtPath(path);
  if (open && ws.entries.some((e) => e.id === open)) return open;
  if (ancestors.has(path)) return null; // circular reference
  const from = [...ancestors].pop();
  if (from !== undefined && waitsFor(reading, path, from)) return null; // circular, through another branch
  if (from !== undefined) reading.waits.set(from, (reading.waits.get(from) ?? new Set()).add(path));
  const pending = reading.files.get(path);
  if (pending) return pending;
  const branch = new Set(ancestors).add(path);
  const run = docFs.read(path).then((data) => loadBytes(data, extname(path), path, branch, reading));
  reading.files.set(path, run);
  return run;
}

/** Reads a document; `path` null: imported document, without a file. */
async function loadBytes(data: Uint8Array, ext: string, path: string | null, visiting: Set<string>, reading: Reading): Promise<string | null> {
  if (ext === ".vpart") {
    const { doc, files } = readPartArchive(data);
    const fileId = doc.id;
    doc.id = freeId(doc.id);
    const fresh = !ws.entries.some((e) => e.id === doc.id);
    const id = addPartDocument(doc);
    // Copy of an already open file (new identifier): its checkpoints remain those of the original.
    const own = fresh && fileId === id;
    if (own) readCheckpoints(files, id);
    readThumbnail(files, id);
    readShape(files, id);
    // `own`: the file can be written again as read (checkpoints included) to add its mesh (refreshMeshCaches).
    readMeshCache(files, id, own);
    if (path) setDocFile(id, path);
    return id;
  }
  const files = unzipSync(data);
  const refs = readReferences(files);
  if (ext === ".vasm") {
    const b = readMachineArchive(data);
    const fileId = b.assembly.id;
    b.assembly.id = freeId(b.assembly.id);
    // Older files: embedded parts, opened without a file (written alongside on the next save).
    const fresh = [b.assembly, ...b.parts, ...b.assemblies].map((d) => d.id!).filter((x) => !ws.entries.some((e) => e.id === x));
    const id = openAssemblyBundle(b, { activate: false });
    for (const x of fresh) if (x !== id || id === fileId) readCheckpoints(files, x);
    readThumbnail(files, id);
    if (path) setDocFile(id, path);
    await resolveRefs(id, path, refs, visiting, reading, (from, to) => remapAssemblyRef(id, from, to));
    return id;
  }
  const module = modules.find((m) => `.${m.filter.exts[0]}` === ext);
  if (module) {
    const id = module.read(files, freeId);
    if (path) setDocFile(id, path);
    await resolveRefs(id, path, refs, visiting, reading, (from, to) => module.remap(id, from, to));
    return id;
  }
  throw new Error("format inconnu");
}

/**
 * Opens the referenced documents, all at once (file reads overlap); a document found under another identifier is
 * re-designated in the owner, in the order of the references.
 */
async function resolveRefs(
  owner: string,
  path: string | null,
  refs: DocReference[],
  visiting: Set<string>,
  reading: Reading,
  remap: (from: string, to: string) => void,
): Promise<void> {
  const dir = path === null ? null : dirname(path);
  const open = new Set(ws.entries.map((e) => e.id));
  const find = async (r: DocReference): Promise<string | null> => {
    // Imported document: its folder is unknown, its relative paths point to nothing.
    const candidates = [...(dir === null ? [] : [join(dir, r.path)]), ...(r.absolute ? [r.absolute] : [])];
    for (const c of candidates) {
      if (!(await docFs.exists(c))) continue;
      try {
        const found = await load(c, visiting, reading);
        if (found) return found;
      } catch {
        // unreadable: next candidate
      }
    }
    return null;
  };
  // Already open (other assembly): nothing to read.
  const already = (r: DocReference) => ws.entries.some((e) => e.id === r.id) && !!(partDoc(r.id) || assemblyDoc(r.id));
  // Left unloaded at the opening: kept as is, its box drawn in its place.
  const skipped = (r: DocReference) => !!reading.skip?.has(r.id) && !already(r);
  for (const r of refs) if (skipped(r)) addUnloaded(owner, { ...r, absolute: r.absolute ?? (dir === null ? undefined : join(dir, r.path)) });
  const found = await Promise.all(refs.map((r) => (already(r) || skipped(r) ? Promise.resolve(undefined) : find(r))));
  const missing: DocReference[] = [];
  refs.forEach((r, i) => {
    const f = found[i];
    if (f === undefined) return;
    if (f && kindOf(f) === r.kind) {
      if (!open.has(f) && kindOf(owner) === "assembly") hideTab(f);
      if (f !== r.id) remap(r.id, f);
    } else missing.push({ ...r, absolute: r.absolute ?? (dir === null ? undefined : join(dir, r.path)) });
  });
  if (missing.length) pendingMissing.set(owner, missing);
}

// --- Partial loading -------------------------------------------------------------------------------------

/**
 * Unloads a part or sub-assembly of assembly `owner` (all its occurrences there): its box is drawn in its place, and
 * the document is closed if nothing else uses it. Refused (false) for a document without a file or with unsaved
 * changes, which could not be read back.
 */
export function unloadReference(owner: string, id: string): boolean {
  const file = docFile(id);
  const kind = kindOf(id);
  if (!file || (kind !== "part" && kind !== "assembly")) return (setMessage(t("asm.unloadNoFile")), false);
  if (isDirty(id)) return (setMessage(t("asm.unloadDirty")), false);
  const ownerFile = docFile(owner);
  const box = referenceBox(id);
  addUnloaded(owner, { id, kind, name: nameOf(id), path: ownerFile ? (relative(dirname(ownerFile), file) ?? file) : file, absolute: file, ...(box ? { box } : {}) });
  releaseUnusedDocuments();
  refreshAssembly();
  return true;
}

/** Loads an unloaded reference of `owner` again (Load in the tree). */
export async function loadReference(owner: string, id: string): Promise<boolean> {
  const ref = unloadedRefs(owner).find((r) => r.id === id);
  if (!ref) return false;
  removeUnloaded(owner, id);
  const path = docFile(owner) ?? null;
  await opening(async () => {
    await resolveRefs(owner, path, [{ ...ref }], new Set(path ? [path] : []), newReading(), (from, to) => {
      if (kindOf(owner) === "assembly") remapAssemblyRef(owner, from, to);
      else remapRef(owner, from, to);
    });
    return owner;
  }, { activate: false });
  refreshAssembly();
  return true;
}

/** Loads every unloaded reference of `owner`. */
export async function loadAllReferences(owner: string): Promise<void> {
  for (const r of [...unloadedRefs(owner)]) await loadReference(owner, r.id);
}

// --- Enregistrement ------------------------------------------------------------------------------------------

/**
 * Saves a document to its file; without a file (or `as`), asks where (unless `path` is given). An assembly or a module document saves
 * its modified parts and sub-assemblies first, and writes alongside it those that do not have a file yet.
 * False if the user cancels or if the write fails.
 */
export async function saveDoc(id: string, opts: { as?: boolean; dir?: string; name?: string; path?: string } = {}): Promise<boolean> {
  const kind = kindOf(id);
  if (!kind) return false;
  let path = docFile(id);
  // A path given by the caller (AI tools): written there, nothing asked.
  if ((!path || opts.as) && opts.path) path = extname(opts.path) === extOf(kind) ? opts.path : opts.path + extOf(kind);
  else if (!path || opts.as) {
    const outside = outsideProjectSignal();
    const chosen = await docFs.pickSave(safeFileName(opts.name ?? nameOf(id)) + extOf(kind), filterOf(kind), opts.dir ?? (path ? dirname(path) : undefined));
    if (!chosen) {
      // Never silent: cancelled, or no folder usable (web: the folder was not chosen or not authorised).
      if (outsideProjectSignal() === outside) setMessage(t("file.notSaved").replace("{name}", nameOf(id)));
      return false;
    }
    path = extname(chosen) === extOf(kind) ? chosen : chosen + extOf(kind);
    const other = docAtPath(path);
    if (other && other !== id && ws.entries.some((e) => e.id === other)) {
      setMessage(t("file.openElsewhere").replace("{name}", basename(path)));
      return false;
    }
  }
  try {
    const written: string[] = [];
    await write(id, path, new Set(), written);
    touchRecent(path, id, nameOf(id));
    if (docFs.kind === "snapshot") setMessage(t("file.downloadHint"));
    else setMessage(written.length > 1 ? t("file.savedWithRefs").replace("{n}", String(written.length - 1)) : t("status.saved"));
    // In the background: the save is done, the parts' meshes are an extra.
    if (kind === "assembly") void refreshMeshCaches(id).catch(() => undefined);
    return true;
  } catch (e) {
    setMessage(saveErrorText(e));
    return false;
  }
}

/** Reason of a failed save, in words the user can act on. */
export function saveErrorText(e: unknown): string {
  if (e instanceof FileAccessError) return t(e.code === "no-folder" ? "file.noFolder" : "file.noPermission");
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return t("file.noPermission");
  if (name === "QuotaExceededError") return t("file.quota");
  if (name === "NoModificationAllowedError" || name === "InvalidStateError") return t("file.busy");
  return `${t("file.writeError")} ${(e as Error)?.message ?? ""}`.trim();
}

/** Free path next to a document for a part without a file: "Name.vpart", otherwise "Name (2).vpart"… */
async function freePath(dir: string, name: string, ext: string, taken: Set<string>): Promise<string> {
  const base = safeFileName(name);
  for (let n = 1; ; n++) {
    const p = join(dir, n === 1 ? base + ext : `${base} (${n})${ext}`);
    if (!taken.has(p.toLowerCase()) && !docAtPath(p) && !(await docFs.exists(p))) return p;
  }
}

async function write(id: string, path: string, done: Set<string>, written: string[]): Promise<void> {
  done.add(id);
  const refs: DocReference[] = [];
  if (kindOf(id) !== "part") {
    const dir = dirname(path);
    const taken = new Set<string>();
    for (const r of directRefs(id)) {
      if (!partDoc(r.id) && !assemblyDoc(r.id)) continue; // not found: kept below
      if (isUnloadedIn(id, r.id)) continue; // not loaded: kept below
      let file = docFile(r.id);
      if (!done.has(r.id) && (!file || isDirty(r.id))) {
        file ??= await freePath(dir, nameOf(r.id), extOf(r.kind), taken);
        taken.add(file.toLowerCase());
        await write(r.id, file, done, written);
      }
      file = docFile(r.id) ?? file!;
      const box = referenceBox(r.id);
      refs.push({ id: r.id, kind: r.kind, name: nameOf(r.id), path: relative(dir, file) ?? file, absolute: file, ...(box ? { box } : {}) });
    }
    for (const m of unresolvedRefs(id)) refs.push({ ...m, path: relative(dir, m.absolute ?? m.path) ?? m.path });
    // Unloaded references (partial loading): written back unchanged, still used.
    const used = new Set(directRefs(id).map((r) => r.id));
    for (const u of unloadedRefs(id)) if (used.has(u.id)) refs.push({ ...u, path: relative(dir, u.absolute ?? u.path) ?? u.path });
  }
  const kind = kindOf(id);
  if (kind === "part" || kind === "assembly") await prepareShape(id, kind);
  await docFs.write(path, encodeDoc(id, refs));
  if (kind === "part" && finalPartResult(id)) setMeshCacheWritten(id);
  setDocFile(id, path);
  markSaved([id]);
  written.push(id);
  announceWrite(path);
  for (const fn of writeListeners) fn(path);
}

// --- Files saved by another window ---------------------------------------------------------------------------

/** Reloads one after the other, in the order of the writes (an assembly's parts before the assembly). */
let reloads = Promise.resolve();
onFileWritten((path) => {
  reloads = reloads.then(() => reloadFile(path)).catch((e) => console.warn("rechargement :", path, e));
});

/**
 * A file has been rewritten by another window: the document open from it here takes its new content, unless it has
 * unsaved changes (the user is warned instead). Parts and assemblies are reloaded in place, and an assembly's new
 * references are opened; the other documents (module documents: drawings…) are to be reopened.
 */
export async function reloadFile(path: string): Promise<void> {
  const id = docAtPath(path);
  if (!id || !ws.entries.some((e) => e.id === id)) return;
  const kind = kindOf(id);
  const name = basename(path);
  if (isDirty(id)) return setMessage(t("file.changedElsewhere").replace("{name}", name));
  if (kind !== "part" && kind !== "assembly") return setMessage(t("file.reopenToUpdate").replace("{name}", name));
  const data = await docFs.read(path);
  const files = unzipSync(data);
  const doc = kind === "part" ? readPartArchive(data).doc : readMachineArchive(data).assembly;
  const current = kind === "part" ? partDoc(id) : assemblyDoc(id);
  if (current && canonical({ ...unwrap(current), id }) === canonical({ ...doc, id })) return; // already this content
  const fileId = doc.id;
  replaceFromFile(id, doc);
  if (fileId === id) readCheckpoints(files, id);
  if (kind === "assembly") {
    await opening(async () => {
      await resolveRefs(id, path, readReferences(files), new Set([path]), newReading(), (from, to) => remapAssemblyRef(id, from, to));
      return id;
    }, { activate: false });
  }
  setMessage(t("file.reloaded").replace("{name}", name));
}

/**
 * File content of a document, in its current state; `refs` is ignored for a part. `light`: without the thumbnail, the
 * exact shape and the mesh, which the application computes again (crash recovery snapshots, recovery.ts).
 */
export function encodeDoc(id: string, refs: DocReference[], opts: { light?: boolean } = {}): Uint8Array {
  const kind = kindOf(id)!;
  const files: Record<string, Uint8Array> = {};
  if (kind === "part") {
    files["document.json"] = strToU8(JSON.stringify(unwrap(partDoc(id)!), null, 2));
  } else {
    if (kind === "assembly") files["assembly.json"] = strToU8(JSON.stringify(unwrap(assemblyDoc(id)! as AssemblyDocument), null, 2));
    else Object.assign(files, moduleOf(kind)!.write(id));
    files["references.json"] = strToU8(JSON.stringify({ format: "cad.references", references: refs } satisfies ReferencesFile, null, 2));
  }
  writeCheckpoints(files, id);
  const full = !opts.light && (kind === "part" || kind === "assembly");
  const thumb = full ? thumbnailOf(id) : undefined;
  // Shape computed before the write (prepareShape), if the document has not changed since.
  const shape = full ? shapeOf(id, kind) : undefined;
  if (shape) files[SHAPE_FILE] = shape;
  const mesh = full && kind === "part" ? meshCacheOf(id) : undefined;
  // JPEG already compressed: stored as is. Mesh: floats compress little, fast level.
  return zipSync(
    { ...files, ...(thumb ? { [THUMBNAIL_FILE]: [thumb, { level: 0 }] } : {}), ...(mesh ? { [MESH_FILE]: [mesh, { level: 1 }] } : {}) },
    { level: 6 },
  );
}

/** mesh.bin of a part, from its last complete recompute for its current content (none if it is not known). */
function meshCacheOf(id: string): Uint8Array | undefined {
  const doc = partDoc(id);
  const f = doc ? finalPartResult(id) : undefined;
  return f && doc ? encodeMeshCache(doc, f.result, f.minDeflection) : undefined;
}

/**
 * After an assembly is saved: its parts whose file has no mesh for their content (files written before mesh.bin, or
 * by an older kernel) are written again, unchanged, with their mesh, so that the next opening skips their recompute.
 * Only files this window read in full (checkpoints included) and that have not changed on disk since; on the web,
 * only in a project folder (never as downloads). Failures are ignored: the file stays as it was.
 */
async function refreshMeshCaches(id: string, seen = new Set<string>()): Promise<number> {
  if (docFs.kind === "snapshot" || seen.has(id)) return 0;
  seen.add(id);
  let n = 0;
  for (const r of directRefs(id)) {
    if (r.kind === "assembly") {
      n += await refreshMeshCaches(r.id, seen);
      continue;
    }
    const file = docFile(r.id);
    const doc = partDoc(r.id);
    if (!file || !doc || seen.has(r.id) || isDirty(r.id) || !meshCacheMissing(r.id) || !finalPartResult(r.id)) continue;
    seen.add(r.id);
    try {
      // The file still holds this content (not changed by another program since it was read).
      const onDisk = readPartArchive(await docFs.read(file)).doc;
      if (meshKey(onDisk) !== meshKey(doc)) continue;
      await docFs.write(file, encodeDoc(r.id, []));
      setMeshCacheWritten(r.id);
      announceWrite(file);
      n++;
    } catch (e) {
      console.info("mesh.bin :", file, (e as Error).message);
    }
  }
  return n;
}
