import { createSignal, untrack } from "solid-js";
import { canonical, docContent, isDirty, markUnsaved, ws } from "../workspace.ts";
import { setMessage } from "../store.ts";
import { t } from "../i18n.ts";
import { ask } from "../components/Dialog.tsx";
import { isFileKind, onDocWritten, restoreBytes, setOpenHook } from "./documents.ts";
import { docFile } from "./fs.ts";
import { basename } from "./path.ts";
import { idbStorage } from "./recovery.ts";
import { encodeLight, previewIds } from "./recoverySession.ts";
import { AutoSaver, hhmm, parseMinutes, statusOf, type AutosaveDoc, type AutosaveHost, type AutosaveStatus } from "./autosave.ts";

/** Automatic save wired to the application (logic: autosave.ts). */

const KEY = "cad.autosaveMinutes";
/** Copies removed (document saved, closed…) this often; cheap. */
const TIDY_PERIOD = 2000;

const readPref = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};

const [minutes, setMinutesSignal] = createSignal(parseMinutes(readPref()));
/** Interval of the automatic save in minutes, 0 = off (preference, all windows). */
export { minutes as autosaveMinutes };

export function setAutosaveMinutes(m: number): void {
  setMinutesSignal(m);
  try {
    localStorage.setItem(KEY, String(m));
  } catch {
    /* storage unavailable */
  }
  schedule();
}

const [saving, setSaving] = createSignal(false);
/** Last failure per document (cleared by its next successful copy). */
const [errors, setErrors] = createSignal<Record<string, string>>({});
/** Bumped after each run: the status reads the saver's state again. */
const [rev, setRev] = createSignal(0);

const host: AutosaveHost = {
  list() {
    const skip = previewIds();
    const out: AutosaveDoc[] = [];
    for (const e of ws.entries) {
      const path = docFile(e.id);
      if (!path || !isFileKind(e.kind) || skip.has(e.id)) continue;
      out.push({ id: e.id, kind: e.kind, name: e.name, path, dirty: isDirty(e.id) });
    }
    return out;
  },
  signature: (id) => canonical(docContent(id) ?? null),
  encode: encodeLight,
};

let saver: AutoSaver | null = null;
let timer = 0;

/** Runs an automatic save now. */
export async function autosaveNow(): Promise<void> {
  if (!saver || saving()) return;
  setSaving(true);
  try {
    const r = await saver.save();
    setErrors((prev) => {
      const next = { ...prev };
      for (const id of r.saved) delete next[id];
      for (const f of r.failed) next[f.id] = f.error;
      return next;
    });
    if (r.failed.length) console.warn("sauvegarde auto :", r.failed);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setErrors(Object.fromEntries(host.list().filter((d) => d.dirty).map((d) => [d.id, msg])));
  } finally {
    setSaving(false);
    setRev((n) => n + 1);
  }
}

function schedule(): void {
  clearTimeout(timer);
  const m = minutes();
  if (!saver || m <= 0) return;
  timer = window.setTimeout(() => void autosaveNow().finally(schedule), m * 60_000);
}

/** Status of a document for the status bar. Reactive: modified state, run state, and a periodic tick. */
export function autosaveStatus(id: string | undefined): AutosaveStatus {
  void rev();
  if (!id) return { kind: "none" };
  const dirty = isDirty(id);
  // Content compared at each tidy tick (not at every change: a large document is costly to serialise).
  const sig = dirty && saver?.has(id) ? untrack(() => canonical(docContent(id) ?? null)) : undefined;
  return statusOf({
    dirty,
    hasFile: !!docFile(id) && !!saver,
    enabled: minutes() > 0,
    saving: saving(),
    error: errors()[id],
    savedAt: sig === undefined ? undefined : saver!.savedAt(id, sig),
  });
}

/** Clicked error: tells what failed, and tries again. */
export function retryAutosave(id: string | undefined): void {
  const err = id ? errors()[id] : undefined;
  if (err) setMessage(`${t("autosave.failed")} ${err}`);
  void autosaveNow();
}

/** A file opened by the user while an automatic copy of it remains: offers that version. */
async function offerCopy(path: string): Promise<string | null> {
  const entry = await saver?.latest(path).catch(() => undefined);
  if (!entry) return null;
  const d = new Date(entry.at);
  const when = `${d.toLocaleDateString()} ${hhmm(entry.at)}`;
  const choice = await ask(
    t("autosave.foundTitle"),
    t("autosave.foundText").replace("{name}", basename(path)).replace("{when}", when),
    [
      { id: "auto", label: t("autosave.openAuto"), primary: true },
      { id: "file", label: t("autosave.openFile") },
    ],
    "file",
  );
  if (choice !== "auto") {
    await saver?.forget(path).catch(() => undefined);
    return null;
  }
  const id = await restoreBytes(entry.data, entry.kind, path);
  if (!id) return null;
  markUnsaved([id]);
  setMessage(t("autosave.restored").replace("{time}", hhmm(entry.at)));
  return id;
}

/** Starts the automatic save (all windows: copies are kept by file path). */
export function installAutosave(): void {
  if (typeof indexedDB === "undefined") return;
  saver = new AutoSaver(idbStorage(), host, Date.now, () => new Promise((r) => setTimeout(r, 0)));
  setOpenHook(offerCopy);
  onDocWritten((path) => {
    void saver?.saved(path).catch(() => undefined);
    setRev((n) => n + 1);
  });
  window.setInterval(() => {
    void saver?.tidy().catch(() => undefined);
    setRev((n) => n + 1);
  }, TIDY_PERIOD);
  schedule();
}
