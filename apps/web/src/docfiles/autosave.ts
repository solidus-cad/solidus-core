import type { RecoveryStorage } from "./recovery.ts";

/**
 * Automatic save of the documents that have a file, at an interval chosen by the user (default 5 min, 0 = off).
 * The copy goes to the application's own storage (IndexedDB base `cad.recovery`, keys `autosave/<path>`), on the
 * desktop as on the web: the user's files are never rewritten behind their back (the file stays as last saved, the
 * undo history is untouched) and nothing is left next to them. One copy per file, the latest; it is removed as soon as
 * the file is saved, or the document closed or saved elsewhere. When a file is opened while a copy of it is still
 * there (unexpected close not covered by the crash recovery), the user is offered the automatic version.
 *
 * This file holds the logic, on an injectable storage and host (tested without a browser); autosaveSession.ts wires it.
 */

export interface AutosaveDoc {
  id: string;
  kind: string;
  name: string;
  /** File of the document. */
  path: string;
  dirty: boolean;
}

/** Copy kept for one file. */
export interface AutosaveEntry {
  path: string;
  kind: string;
  name: string;
  /** Time of the copy (ms since epoch). */
  at: number;
  data: Uint8Array;
}

export interface AutosaveHost {
  /** Documents of the window that have a file. */
  list(): AutosaveDoc[];
  /** Changes whenever the document's content changes. */
  signature(id: string): string;
  /** File content (light). */
  encode(id: string): Uint8Array;
}

export const autosaveKey = (path: string) => `autosave/${path}`;

/** Default interval, in minutes. */
export const DEFAULT_MINUTES = 5;

/** Interval read from the preference: a positive number of minutes, 0 = off, default otherwise. */
export function parseMinutes(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === "") return DEFAULT_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MINUTES;
  return Math.min(n, 24 * 60);
}

/** What one automatic save did. */
export interface AutosaveRun {
  saved: string[];
  /** Documents whose copy could not be written, with the reason. */
  failed: { id: string; error: string }[];
}

/** Copy written for a document: its signature then, and when. */
interface Written {
  path: string;
  sig: string;
  at: number;
}

export class AutoSaver {
  private written = new Map<string, Written>();
  private running: Promise<unknown> = Promise.resolve();

  constructor(
    private store: RecoveryStorage,
    private host: AutosaveHost,
    private now: () => number = Date.now,
    /** Lets the interface breathe between two documents. */
    private yieldNow: () => Promise<void> = () => Promise.resolve(),
  ) {}

  /** Writes a copy of each modified document whose content changed since its last copy. One run at a time. */
  save(): Promise<AutosaveRun> {
    const run = this.running.then(() => this.run());
    this.running = run.catch(() => undefined);
    return run;
  }

  private async run(): Promise<AutosaveRun> {
    const out: AutosaveRun = { saved: [], failed: [] };
    await this.tidy();
    for (const d of this.host.list()) {
      if (!d.dirty) continue;
      try {
        const sig = this.host.signature(d.id);
        const w = this.written.get(d.id);
        if (w && w.sig === sig && w.path === d.path) continue;
        const at = this.now();
        const entry: AutosaveEntry = { path: d.path, kind: d.kind, name: d.name, at, data: this.host.encode(d.id) };
        await this.store.set(autosaveKey(d.path), entry);
        this.written.set(d.id, { path: d.path, sig, at });
        out.saved.push(d.id);
      } catch (e) {
        out.failed.push({ id: d.id, error: e instanceof Error ? e.message : String(e) });
      }
      await this.yieldNow();
    }
    return out;
  }

  /**
   * Removes the copies that no longer have a reason to be: document saved (not modified any more), closed, or now
   * saved to another file. Cheap (no encoding): called often.
   */
  tidy(): Promise<void> {
    if (!this.written.size) return Promise.resolve();
    const docs = new Map(this.host.list().map((d) => [d.id, d]));
    const drop: string[] = [];
    for (const [id, w] of this.written) {
      const d = docs.get(id);
      if (d && d.dirty && d.path === w.path) continue;
      drop.push(w.path);
      this.written.delete(id);
    }
    return drop.length ? this.store.delete(drop.map(autosaveKey)) : Promise.resolve();
  }

  /** The file has just been written: its copy is obsolete. */
  async saved(path: string): Promise<void> {
    for (const [id, w] of this.written) if (w.path === path) this.written.delete(id);
    await this.store.delete([autosaveKey(path)]);
  }

  /** Copy kept for a file, if any (left by an earlier session too). */
  async latest(path: string): Promise<AutosaveEntry | undefined> {
    return this.store.get<AutosaveEntry>(autosaveKey(path));
  }

  /** Forgets the copy of a file (the user chose the file itself). */
  forget(path: string): Promise<void> {
    return this.saved(path);
  }

  /** Time of the copy of a document if it matches `sig` (its current content), else undefined. */
  savedAt(id: string, sig: string): number | undefined {
    const w = this.written.get(id);
    return w && w.sig === sig ? w.at : undefined;
  }

  /** Has the document a copy (whatever its content since)? */
  has(id: string): boolean {
    return this.written.has(id);
  }
}

export type AutosaveStatus =
  | { kind: "none" }
  | { kind: "modified" }
  | { kind: "saving" }
  | { kind: "saved"; at: number }
  | { kind: "error"; error: string };

/** Status shown for the active document. */
export function statusOf(o: {
  dirty: boolean;
  /** The document has a file (otherwise there is nothing to save automatically). */
  hasFile: boolean;
  enabled: boolean;
  saving: boolean;
  error?: string;
  /** Time of a copy matching the current content. */
  savedAt?: number;
}): AutosaveStatus {
  if (!o.dirty) return { kind: "none" };
  if (!o.hasFile || !o.enabled) return { kind: "modified" };
  if (o.saving) return { kind: "saving" };
  if (o.error !== undefined) return { kind: "error", error: o.error };
  if (o.savedAt !== undefined) return { kind: "saved", at: o.savedAt };
  return { kind: "modified" };
}

/** "HH:MM" of a time, local. */
export function hhmm(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
