/**
 * Crash recovery of all the documents open in a window (tabs, and documents loaded for an assembly), not only the
 * active part. Every few seconds, while at least one document has unsaved changes, each document that saves to a file
 * is kept in IndexedDB (base `cad.recovery`) as its file content without thumbnail, shape or mesh (encodeDoc light),
 * rewritten only when it changed, with a manifest: kind, name, file, tab hidden or not, modified or not, active, order.
 * Nothing modified any more (everything saved, or the window closed properly): the base is emptied. At the next start,
 * if the window's marker is there (recoveryKey.ts), the documents are reopened (recoverySession.ts).
 *
 * This file holds the logic, on an injectable storage and host (tested without a browser).
 */

export interface RecoveryEntry {
  id: string;
  kind: string;
  name: string;
  /** File of the document, if it has one. */
  path?: string;
  /** Loaded for an assembly, without a tab. */
  background: boolean;
  /** Differs from its file (or has no file and is not blank). */
  dirty: boolean;
  active: boolean;
  /** Rank of the tab. */
  order: number;
  /** Documents it references (part and assembly identifiers): reopened before it. */
  refs: string[];
}

/** Key-value storage of the recovery base. */
export interface RecoveryStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(keys: string[]): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

/** What the recovery needs from the application. */
export interface RecoveryHost {
  /** Documents of the window to keep, in tab order. */
  list(): RecoveryEntry[];
  /** Changes whenever the document's content changes. */
  signature(id: string): string;
  /** File content (light). */
  encode(id: string): Uint8Array;
  /** Marker read synchronously at the next start. */
  mark(on: boolean): void;
}

const manifestKey = (win: string) => `${win}/manifest`;
const docKey = (win: string, id: string) => `${win}/doc/${id}`;

/** Order of reopening: parts, then assemblies (a sub-assembly before those that use it), then module documents. */
export function restoreOrder(entries: RecoveryEntry[]): RecoveryEntry[] {
  const rank = (e: RecoveryEntry) => (e.kind === "part" ? 0 : e.kind === "assembly" ? 1 : 2);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const out: RecoveryEntry[] = [];
  const done = new Set<string>();
  const visit = (e: RecoveryEntry, path: Set<string>) => {
    if (done.has(e.id) || path.has(e.id)) return;
    path.add(e.id);
    for (const r of e.refs) {
      const d = byId.get(r);
      if (d && d.kind === "assembly" && e.kind === "assembly") visit(d, path);
    }
    done.add(e.id);
    out.push(e);
  };
  const sorted = [...entries].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
  for (const e of sorted.filter((x) => x.kind === "part")) visit(e, new Set());
  for (const e of sorted.filter((x) => x.kind === "assembly")) visit(e, new Set());
  for (const e of sorted.filter((x) => rank(x) === 2)) visit(e, new Set());
  return out;
}

/** Keeps the documents of one window. */
export class Recorder {
  /** Signature of each document last written. */
  private written = new Map<string, string>();
  private manifest = "";
  private running: Promise<void> = Promise.resolve();
  /** Window closed properly: nothing is written any more (until `reopen`). */
  private closed = false;
  /** First write of the session: what an earlier session left in the base is removed. */
  private fresh = true;

  constructor(
    private store: RecoveryStorage,
    private win: string,
    private host: RecoveryHost,
  ) {}

  /** Writes what changed since the last time; empties the base if no document is modified. One at a time. */
  snapshot(): Promise<void> {
    this.running = this.running.then(() => this.run()).catch((e) => console.warn("récupération :", e));
    return this.running;
  }

  private async run(): Promise<void> {
    if (this.closed) return;
    if (this.fresh) {
      this.fresh = false;
      await this.wipe();
    }
    const list = this.host.list();
    if (!list.some((e) => e.dirty)) {
      if (this.manifest !== "" || this.written.size) await this.wipe();
      return;
    }
    const ids = new Set(list.map((e) => e.id));
    for (const e of list) {
      const sig = this.host.signature(e.id);
      if (this.written.get(e.id) === sig) continue;
      await this.store.set(docKey(this.win, e.id), this.host.encode(e.id));
      this.written.set(e.id, sig);
    }
    const stale = [...this.written.keys()].filter((id) => !ids.has(id));
    if (stale.length) {
      await this.store.delete(stale.map((id) => docKey(this.win, id)));
      for (const id of stale) this.written.delete(id);
    }
    const manifest = JSON.stringify(list);
    if (manifest !== this.manifest) {
      await this.store.set(manifestKey(this.win), list);
      this.manifest = manifest;
    }
    this.host.mark(true);
  }

  private async wipe(): Promise<void> {
    this.host.mark(false);
    this.written.clear();
    this.manifest = "";
    await this.store.delete(await this.store.keys(`${this.win}/`));
  }

  /** Proper close: the base is emptied and stays so. */
  close(): Promise<void> {
    this.closed = true;
    this.host.mark(false);
    this.running = this.running.then(() => this.wipe()).catch((e) => console.warn("récupération :", e));
    return this.running;
  }

  /** The window lives on after all (page shown again from the back-forward cache). */
  reopen(): void {
    this.closed = false;
  }

  /** Documents kept by the previous session, in reopening order, with their content (missing ones left out). */
  async read(): Promise<{ entry: RecoveryEntry; data: Uint8Array }[]> {
    const list = (await this.store.get<RecoveryEntry[]>(manifestKey(this.win))) ?? [];
    const out: { entry: RecoveryEntry; data: Uint8Array }[] = [];
    for (const entry of restoreOrder(list)) {
      const data = await this.store.get<Uint8Array>(docKey(this.win, entry.id));
      if (data) out.push({ entry, data });
    }
    return out;
  }
}

/** Memory storage (tests, browsers without IndexedDB). */
export function memoryStorage(): RecoveryStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(k: string) => map.get(k) as T | undefined,
    set: async (k, v) => void map.set(k, structuredClone(v)),
    delete: async (keys) => keys.forEach((k) => map.delete(k)),
    keys: async (prefix) => [...map.keys()].filter((k) => k.startsWith(prefix)),
  };
}

/** IndexedDB storage: base `name`, one object store `kv`. */
export function idbStorage(name = "cad.recovery"): RecoveryStorage {
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => void req.result.createObjectStore("kv");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        db = null;
        reject(req.error);
      };
    }));
  const tx = async <T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
    const d = await open();
    return new Promise<T | undefined>((resolve, reject) => {
      const t = d.transaction("kv", mode);
      const req = run(t.objectStore("kv"));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  return {
    get: <T>(k: string) => tx<T>("readonly", (s) => s.get(k) as IDBRequest<T>),
    set: async (k, v) => void (await tx("readwrite", (s) => void s.put(v, k))),
    delete: async (keys) => void (keys.length ? await tx("readwrite", (s) => keys.forEach((k) => s.delete(k))) : undefined),
    keys: async (prefix) => ((await tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys())) ?? []).map(String).filter((k) => k.startsWith(prefix)),
  };
}
