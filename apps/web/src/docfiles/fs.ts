import { createSignal } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { invokeDesktop, isDesktop } from "../desktop.ts";
import { t } from "../i18n.ts";
import { basename, dirname, join, normalize, samePath } from "./path.ts";

/**
 * Document files (parts, assemblies, drawings). An assembly or a drawing references its parts
 * by their path: it must therefore read and write neighbouring files, which the browser only allows in
 * a folder chosen by the user.
 * - desktop: real paths, read and written by the Rust backend (apps/desktop/src-tauri/src/files.rs);
 * - web (Chrome, Edge): project folder opened with the File System Access API; paths relative to its root;
 * - web without this API (Firefox, Safari): project folder read in full at the user's choice (`webkitdirectory`);
 *   a save downloads the file, to be put back in the folder. Or, once chosen (projects), the browser's own storage
 *   (origin private file system): real reads and writes, kept from one session to the next (`useBrowserStorage`).
 */

export interface FileFilter {
  name: string;
  /** Extensions without the dot. */
  exts: string[];
}

export interface DocFs {
  /** `storage`: the browser's own storage, used instead of a snapshot (browsers without File System Access). */
  kind: "desktop" | "folder" | "snapshot" | "storage";
  /** Project folder name (web); null until one is chosen. Always null on the desktop. */
  rootName: () => string | null;
  /** Web: chooses (or re-authorises) the project folder; true if it is usable. Desktop: always true. */
  ensureRoot: (force?: boolean) => Promise<boolean>;
  pickOpen: (filters: FileFilter[]) => Promise<string | null>;
  pickSave: (suggestedName: string, filter: FileFilter, dir?: string) => Promise<string | null>;
  read: (path: string) => Promise<Uint8Array>;
  write: (path: string, data: Uint8Array) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
  /** Folder where a pack is extracted ("": project folder root); null if the user cancels. `name`: name of the pack. */
  pickExtractDir: (name: string) => Promise<string | null>;
  /** Writes an extracted file: like `write`, but the snapshot keeps it without downloading it. */
  install: (path: string, data: Uint8Array) => Promise<void>;
  /** Removes a file of an unfolded document (`Name.vpart.d/…`); absent where files cannot be removed (snapshot). */
  remove?: (path: string) => Promise<void>;
  /**
   * Web: is the folder kept from the last session readable without asking (restored, permission granted)? Resolves
   * once the folder is restored. Absent (desktop, snapshot): always.
   */
  accessible?: () => Promise<boolean>;
}

/** Error of a file operation with a reason the interface can explain (`no-folder`, `permission`). */
export class FileAccessError extends Error {
  constructor(readonly code: "no-folder" | "permission") {
    super(code);
  }
}

// --- Bureau -------------------------------------------------------------------------------------------

const desktopFs: DocFs = {
  kind: "desktop",
  rootName: () => null,
  ensureRoot: async () => true,
  pickOpen: async (filters) => {
    const p = await invokeDesktop<string | null>("fs_pick_open", { filters });
    return p ? normalize(p) : null;
  },
  pickSave: async (suggestedName, filter, dir) => {
    const p = await invokeDesktop<string | null>("fs_pick_save", { name: suggestedName, dir: dir ?? null, filters: [filter] });
    return p ? normalize(p) : null;
  },
  read: async (path) => new Uint8Array(await invokeDesktop<ArrayBuffer>("fs_read", { path })),
  // Raw binary body (no JSON); the path is passed in a header.
  write: async (path, data) => void (await invokeDesktop("fs_write", data, { headers: { "x-path": encodeURIComponent(path) } })),
  exists: (path) => invokeDesktop<boolean>("fs_exists", { path }),
  pickExtractDir: async () => {
    const p = await invokeDesktop<string | null>("fs_pick_dir");
    return p ? normalize(p) : null;
  },
  install: (path, data) => desktopFs.write(path, data),
  remove: (path) => invokeDesktop<void>("fs_remove", { path }),
};

// --- Web : File System Access API ---------------------------------------------------------------------

type PermissionHandle = FileSystemHandle & {
  queryPermission(o: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission(o: { mode: "readwrite" }): Promise<PermissionState>;
};
type FsaWindow = {
  showDirectoryPicker?: (o?: { id?: string; mode?: "readwrite"; startIn?: FileSystemHandle }) => Promise<FileSystemDirectoryHandle>;
  showOpenFilePicker?: (o?: { startIn?: FileSystemHandle; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o?: { startIn?: FileSystemHandle; suggestedName?: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
};
const fsa = globalThis as unknown as FsaWindow;

const [rootLabel, setRootLabel] = createSignal<string | null>(null);

/** The project folder is kept from one session to the next (IndexedDB); permission is requested again on first access. */
const DB = "cad.project";
function idb<T>(op: (s: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore("kv");
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const req = op(open.result.transaction("kv", mode).objectStore("kv"));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      };
    } catch {
      resolve(undefined);
    }
  });
}

let root: FileSystemDirectoryHandle | null = null;
let rootGranted = false;
const restored = idb<FileSystemDirectoryHandle>((s) => s.get("root") as IDBRequest<FileSystemDirectoryHandle>, "readonly").then((h) => {
  if (h && !root) {
    root = h;
    setRootLabel(h.name);
  }
});

const accept = (filters: FileFilter[]) => filters.map((f) => ({ description: f.name, accept: { "application/octet-stream": f.exts.map((e) => `.${e}`) } }));

async function dirHandle(path: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  let d = root!;
  for (const seg of normalize(path).split("/").filter(Boolean)) {
    if (seg === "..") throw new Error("outside");
    d = await d.getDirectoryHandle(seg, { create });
  }
  return d;
}

async function fileHandle(path: string, create: boolean): Promise<FileSystemFileHandle> {
  const p = normalize(path);
  return (await dirHandle(dirname(p), create)).getFileHandle(basename(p), { create });
}

/** Path of a file picked in the picker, relative to the project folder; null if it is outside. */
async function inRoot(h: FileSystemHandle): Promise<string | null> {
  const segs = await root!.resolve(h);
  return segs ? segs.join("/") : null;
}

/** Permission on the project folder, asked again if needed (needs a user gesture in the browser); never opens a picker. */
async function granted(): Promise<boolean> {
  await restored;
  if (!root) return false;
  if (rootGranted) return true;
  const h = root as unknown as PermissionHandle;
  try {
    if ((await h.queryPermission({ mode: "readwrite" })) === "granted" || (await h.requestPermission({ mode: "readwrite" })) === "granted") rootGranted = true;
  } catch {
    // requestPermission without a user gesture: refused, the caller explains
  }
  return rootGranted;
}
async function usable(): Promise<void> {
  if (!(await granted())) throw new FileAccessError(root ? "permission" : "no-folder");
}

const [rootChanges, setRootChanges] = createSignal(0);
/**
 * Incremented when another project folder is chosen: the open documents of the previous folder are detached from
 * their files (their paths would point into the new folder), so that their next save asks where.
 */
export { rootChanges };

const [outside, setOutside] = createSignal(0);
/** Incremented when the user picks a file outside the project folder (message shown by the UI). */
export { outside as outsideProjectSignal };

const folderFs: DocFs = {
  kind: "folder",
  rootName: rootLabel,
  ensureRoot: async (force) => {
    await restored;
    if (root && !force) {
      if (rootGranted) return true;
      const h = root as unknown as PermissionHandle;
      if ((await h.queryPermission({ mode: "readwrite" })) === "granted" || (await h.requestPermission({ mode: "readwrite" })) === "granted") {
        rootGranted = true;
        return true;
      }
    }
    try {
      const h = await fsa.showDirectoryPicker!({ id: "cad-project", mode: "readwrite", startIn: root ?? undefined });
      const before = root;
      if (before && !(await before.isSameEntry(h).catch(() => false)) && Object.keys(files).length) {
        setFiles(produce((f) => void Object.keys(f).forEach((k) => delete f[k])));
        setRootChanges((n) => n + 1);
      }
      root = h;
      rootGranted = true;
      setRootLabel(h.name);
      await idb((s) => s.put(h, "root"), "readwrite");
      return true;
    } catch {
      return false;
    }
  },
  pickOpen: async (filters) => {
    if (!(await folderFs.ensureRoot())) return null;
    try {
      const [h] = await fsa.showOpenFilePicker!({ startIn: root!, types: accept(filters) });
      const p = h ? await inRoot(h) : null;
      if (h && !p) setOutside((n) => n + 1);
      return p;
    } catch {
      return null;
    }
  },
  pickSave: async (suggestedName, filter, dir) => {
    if (!(await folderFs.ensureRoot())) return null;
    let startIn: FileSystemHandle = root!;
    try {
      if (dir) startIn = await dirHandle(dir, false);
    } catch {
      // folder gone: project root
    }
    try {
      const h = await fsa.showSaveFilePicker!({ startIn, suggestedName, types: accept([filter]) });
      const p = await inRoot(h);
      if (!p) setOutside((n) => n + 1);
      return p;
    } catch {
      return null;
    }
  },
  read: async (path) => {
    await usable();
    return new Uint8Array(await (await (await fileHandle(path, false)).getFile()).arrayBuffer());
  },
  write: async (path, data) => {
    await usable();
    const w = await (await fileHandle(path, true)).createWritable();
    await w.write(data as BlobPart);
    await w.close();
  },
  exists: async (path) => {
    try {
      await usable();
      await fileHandle(path, false);
      return true;
    } catch {
      return false;
    }
  },
  pickExtractDir: async () => ((await folderFs.ensureRoot()) ? "" : null),
  install: (path, data) => folderFs.write(path, data),
  accessible: async () => {
    await restored;
    if (!root) return false;
    if (rootGranted) return true;
    try {
      rootGranted = (await (root as unknown as PermissionHandle).queryPermission({ mode: "readwrite" })) === "granted";
    } catch {
      rootGranted = false;
    }
    return rootGranted;
  },
  remove: async (path) => {
    const p = normalize(path);
    try {
      await (await dirHandle(dirname(p), false)).removeEntry(basename(p));
    } catch {
      // already gone
    }
  },
};

// --- Web without File System Access: snapshot of the folder ------------------------------------------------

/** Files of the project folder read at once (path relative to its root → content). Saves are recorded there. */
const snapshot = new Map<string, Blob>();

function pickFolder(): Promise<boolean> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = () => {
      const files = [...(input.files ?? [])];
      if (!files.length) return resolve(false);
      snapshot.clear();
      // webkitRelativePath starts with the name of the chosen folder: removed.
      for (const f of files) snapshot.set(normalize(f.webkitRelativePath.split("/").slice(1).join("/")), f);
      setRootLabel(files[0]!.webkitRelativePath.split("/")[0] ?? "");
      resolve(true);
    };
    input.oncancel = () => resolve(false);
    input.click();
  });
}

/** Choice of a file in the project folder (snapshot): provided by the UI (docfiles/SnapshotPicker.tsx). */
let listPicker: ((paths: string[], mode: "open" | "save", suggested?: string) => Promise<string | null>) | null = null;
export function setSnapshotPicker(fn: typeof listPicker): void {
  listPicker = fn;
}

function download(path: string, data: Uint8Array): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data as BlobPart]));
  a.download = basename(path);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// --- Web without File System Access: the browser's own storage (origin private file system) ----------------------

/**
 * Firefox and Safari cannot write to a folder of the disk, but they have a private storage of their own for each
 * site. Online projects (and local ones, to be shared) live there: `cadycam/` of that storage is then the working
 * folder, kept from one session to the next. Chosen once (`useBrowserStorage`), remembered in localStorage; choosing a
 * folder of the disk again (snapshot) leaves it.
 */
const STORAGE_KEY = "cad.fs.storage";
let storageRoot: FileSystemDirectoryHandle | null = null;
const [storageOn, setStorageOn] = createSignal(false);

/** Can this browser keep projects in its own storage (web without File System Access)? */
export const browserStorageSupported = (): boolean =>
  !isDesktop && !fsa.showDirectoryPicker && typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";

const openStorage = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("cadycam", { create: true });
const storageLabel = () => t("file.browserStorage");

const storageRestored: Promise<void> = (async () => {
  if (!browserStorageSupported()) return;
  try {
    if (localStorage.getItem(STORAGE_KEY) !== "1") return;
    storageRoot = await openStorage();
    setStorageOn(true);
    setRootLabel(storageLabel());
  } catch (e) {
    console.warn("browser storage:", e);
    storageRoot = null;
    setStorageOn(false);
  }
})();

/** Detaches the open documents from their files (another working folder is chosen; see `rootChanges`). */
function detachOpenDocuments(): void {
  if (!Object.keys(files).length) return;
  setFiles(produce((f) => void Object.keys(f).forEach((k) => delete f[k])));
  setRootChanges((n) => n + 1);
}

/** Uses the browser's own storage as working folder (true), or false where it is not available. */
export async function useBrowserStorage(): Promise<boolean> {
  if (!browserStorageSupported()) return false;
  await storageRestored;
  if (storageRoot) return true;
  try {
    storageRoot = await openStorage();
  } catch {
    return false;
  }
  detachOpenDocuments();
  snapshot.clear();
  setStorageOn(true);
  setRootLabel(storageLabel());
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // private mode: for this session only
  }
  // Asks the browser not to clear this storage when space runs low (may be refused: nothing to do then).
  void navigator.storage.persist?.().catch(() => undefined);
  return true;
}

function leaveStorage(): void {
  if (!storageRoot) return;
  storageRoot = null;
  setStorageOn(false);
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // private mode
  }
}

async function storageDir(path: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  let d = storageRoot!;
  for (const seg of normalize(path).split("/").filter(Boolean)) {
    if (seg === "..") throw new Error("outside");
    d = await d.getDirectoryHandle(seg, { create });
  }
  return d;
}
async function storageFile(path: string, create: boolean): Promise<FileSystemFileHandle> {
  const p = normalize(path);
  return (await storageDir(dirname(p), create)).getFileHandle(basename(p), { create });
}

/** Safari before `createWritable`: the file is written by a small worker (`createSyncAccessHandle`, workers only). */
const WRITER = `onmessage=async(e)=>{try{let d=await navigator.storage.getDirectory();const s=e.data.segs;for(let i=0;i<s.length-1;i++)d=await d.getDirectoryHandle(s[i],{create:true});const h=await(await d.getFileHandle(s[s.length-1],{create:true})).createSyncAccessHandle();h.truncate(0);h.write(e.data.data,{at:0});h.flush();h.close();postMessage(null)}catch(x){postMessage(String(x))}}`;
function writeInWorker(path: string, data: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([WRITER], { type: "text/javascript" }));
    const w = new Worker(url);
    w.onmessage = (e) => {
      w.terminate();
      URL.revokeObjectURL(url);
      if (e.data === null) resolve();
      else reject(new Error(String(e.data)));
    };
    w.onerror = (e) => {
      w.terminate();
      URL.revokeObjectURL(url);
      reject(new Error(e.message));
    };
    w.postMessage({ segs: ["cadycam", ...normalize(path).split("/").filter(Boolean)], data });
  });
}

async function storageWrite(path: string, data: Uint8Array): Promise<void> {
  const h = await storageFile(path, true);
  const writable = (h as FileSystemFileHandle & { createWritable?: () => Promise<FileSystemWritableFileStream> }).createWritable;
  if (!writable) return writeInWorker(path, data);
  const w = await writable.call(h);
  await w.write(data as BlobPart);
  await w.close();
}

type Entries = { entries(): AsyncIterable<[string, FileSystemHandle]> };
/** Files of the storage (paths), without the project data (`.cadycam/`). */
async function storageFiles(d: FileSystemDirectoryHandle = storageRoot!, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of (d as unknown as Entries).entries()) {
    if (name === ".cadycam" || name.endsWith(".d")) continue;
    const p = prefix ? `${prefix}/${name}` : name;
    if (h.kind === "directory") out.push(...(await storageFiles(h as FileSystemDirectoryHandle, p)));
    else out.push(p);
  }
  return out;
}

/** Folders of the storage holding a project (`<folder>/.cadycam/`), for « Open project » in this browser. */
export async function storageProjects(): Promise<string[]> {
  await storageRestored;
  if (!browserStorageSupported()) return [];
  // Read even while a folder of the disk is the working folder (the storage is then used again to open one).
  const base = storageRoot ?? (await openStorage().catch(() => null));
  if (!base) return [];
  const out: string[] = [];
  const walk = async (d: FileSystemDirectoryHandle, prefix: string, depth: number): Promise<void> => {
    for await (const [name, h] of (d as unknown as Entries).entries()) {
      if (h.kind !== "directory") continue;
      if (name === ".cadycam") out.push(prefix);
      else if (depth < 3 && !name.endsWith(".d")) await walk(h as FileSystemDirectoryHandle, prefix ? `${prefix}/${name}` : name, depth + 1);
    }
  };
  await walk(base, "", 0);
  return out.sort();
}

/** A choice among `paths` in the list picker of the snapshot (storage projects, …); null if cancelled. */
export const pickFromList = (paths: string[]): Promise<string | null> => (listPicker ? listPicker(paths, "open") : Promise.resolve(null));

const filtered = (paths: string[], exts: string[]) => paths.filter((p) => exts.some((e) => p.toLowerCase().endsWith(`.${e}`))).sort();

const snapshotFs: DocFs = {
  kind: "snapshot",
  rootName: rootLabel,
  ensureRoot: async (force) => {
    await storageRestored;
    if (!force && (storageRoot || rootLabel() !== null)) return true;
    const had = storageRoot !== null;
    if (!(await pickFolder())) return false;
    if (had) {
      leaveStorage();
      detachOpenDocuments();
    }
    return true;
  },
  pickOpen: async (filters) => {
    if (!(await snapshotFs.ensureRoot())) return null;
    const exts = filters.flatMap((f) => f.exts);
    const paths = filtered(storageRoot ? await storageFiles() : [...snapshot.keys()], exts);
    return listPicker ? listPicker(paths, "open") : null;
  },
  pickSave: async (suggestedName, filter, dir) => {
    if (!(await snapshotFs.ensureRoot())) return null;
    const paths = filtered(storageRoot ? await storageFiles() : [...snapshot.keys()], filter.exts);
    return listPicker ? listPicker(paths, "save", join(dir ?? "", suggestedName)) : join(dir ?? "", suggestedName);
  },
  read: async (path) => {
    await storageRestored;
    if (storageRoot) return new Uint8Array(await (await (await storageFile(path, false)).getFile()).arrayBuffer());
    const key = [...snapshot.keys()].find((k) => samePath(k, path));
    if (!key) throw new Error("introuvable");
    return new Uint8Array(await snapshot.get(key)!.arrayBuffer());
  },
  write: async (path, data) => {
    await storageRestored;
    if (storageRoot) return storageWrite(path, data);
    snapshot.set(normalize(path), new Blob([data as BlobPart]));
    download(path, data);
  },
  exists: async (path) => {
    await storageRestored;
    if (!storageRoot) return [...snapshot.keys()].some((k) => samePath(k, path));
    try {
      await storageFile(path, false);
      return true;
    } catch {
      return false;
    }
  },
  pickExtractDir: async (name) => {
    if (rootLabel() === null) setRootLabel(name);
    return "";
  },
  install: async (path, data) => {
    await storageRestored;
    if (storageRoot) return storageWrite(path, data);
    snapshot.set(normalize(path), new Blob([data as BlobPart]));
  },
  remove: async (path) => {
    await storageRestored;
    if (!storageRoot) return void snapshot.delete(normalize(path));
    const p = normalize(path);
    try {
      await (await storageDir(dirname(p), false)).removeEntry(basename(p));
    } catch {
      // already gone
    }
  },
};

const platformFs: DocFs = isDesktop ? desktopFs : fsa.showDirectoryPicker ? folderFs : snapshotFs;

/** Resolves once the working folder of the last session is known (web: restored from IndexedDB / localStorage). */
export const fsReady = (): Promise<void> => (platformFs === folderFs ? restored : storageRestored);

// --- Files held in memory (example assemblies) -----------------------------------------------------------

/**
 * Files read before the platform's: an example opens from here without a project folder, then its documents are
 * detached from these paths (see docfiles/examples.ts), so nothing is ever written to them.
 */
const memory = new Map<string, Uint8Array>();
const inMemory = (path: string) => [...memory.keys()].find((k) => samePath(k, path));

export function putMemoryFile(path: string, data: Uint8Array): void {
  memory.set(normalize(path), data);
}

export function dropMemoryFiles(prefix: string): void {
  for (const k of [...memory.keys()]) if (k.startsWith(normalize(prefix))) memory.delete(k);
}

// --- Unfolded documents (git) ----------------------------------------------------------------------------------

/**
 * Reader of unfolded documents (`Name.vpart.d/`, a folder of JSON kept in git; provided by the Project module):
 * returns the archive of a document path (`Name.vpart.d`, or `Name.vpart` when only its unfolded folder is there),
 * null when there is none. A document then opens from its folder like from its file.
 */
let unfolded: ((path: string) => Promise<Uint8Array | null>) | null = null;
/** Is the file itself on disk (not its unfolded folder)? */
export const fileOnDisk = (path: string): Promise<boolean> => platformFs.exists(path).catch(() => false);

export function setUnfoldedReader(fn: typeof unfolded): void {
  unfolded = fn;
}

async function readAny(path: string): Promise<Uint8Array> {
  if (unfolded && (/\.d\/?$/i.test(path) || !(await platformFs.exists(path).catch(() => false)))) {
    const data = await unfolded(path).catch(() => null);
    if (data) return data;
  }
  return platformFs.read(path);
}

export const docFs: DocFs = {
  ...platformFs,
  get kind() {
    return platformFs === snapshotFs && storageOn() ? "storage" : platformFs.kind;
  },
  read: (path) => {
    const k = inMemory(path);
    return k ? Promise.resolve(memory.get(k)!) : readAny(path);
  },
  exists: async (path) => {
    if (inMemory(path) || (await platformFs.exists(path))) return true;
    return !!unfolded && /\.(vpart|vasm|vdrw|vcam)(\.d)?\/?$/i.test(path) && (await unfolded(path).catch(() => null)) !== null;
  },
};

// --- File of each open document ----------------------------------------------------------------------

const [files, setFiles] = createStore<Record<string, string>>({});

/** File of an open document (path), or undefined if it has never been saved or opened from a file. */
export const docFile = (id: string): string | undefined => files[id];

export function setDocFile(id: string, path: string): void {
  setFiles(id, normalize(path));
}

export function forgetDocFile(id: string): void {
  setFiles(produce((f) => void delete f[id]));
}

/** Document opened from this file, if any. */
export function docAtPath(path: string): string | undefined {
  return Object.entries(files).find(([, p]) => samePath(p, path))?.[0];
}
