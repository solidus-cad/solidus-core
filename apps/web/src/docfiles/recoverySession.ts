import { produce } from "solid-js/store";
import { AUTOSAVE_KEY, loadAutosave, setMessage, state } from "../store.ts";
import { activate, addPartDocument, canonical, closeDocument, docContent, isDirty, markSaved, markUnsaved, setWs, ws } from "../workspace.ts";
import { t } from "../i18n.ts";
import { directRefs, encodeDoc, extOf, isFileKind, nameOf, restoreBytes, unresolvedRefs } from "./documents.ts";
import { docFile } from "./fs.ts";
import { dirname, relative } from "./path.ts";
import type { DocReference } from "./missing.ts";
import { hasRecoveryMarker, recoveryWindow, setRecoveryMarker } from "./recoveryKey.ts";
import { idbStorage, Recorder, type RecoveryEntry, type RecoveryHost } from "./recovery.ts";

/** Crash recovery wired to the application (logic: recovery.ts). */

const PERIOD = 3000;

/** Documents of version preview tabs: copies, not kept. */
export const previewIds = (): Set<string> => new Set(Object.entries(ws.previews).flatMap(([id, p]) => [id, ...p.docs]));

/** File content of a document without thumbnail, shape or mesh (crash recovery, autosave copies). */
export function encodeLight(id: string): Uint8Array {
  // References as saveDoc writes them; those without a file are kept in the base too (found again by identifier).
  const file = docFile(id);
  const dir = file ? dirname(file) : null;
  const refs: DocReference[] = directRefs(id).map((r) => {
    const f = docFile(r.id);
    const path = f ? ((dir && relative(dir, f)) ?? f) : nameOf(r.id) + extOf(r.kind);
    return { id: r.id, kind: r.kind, name: nameOf(r.id), path, absolute: f };
  });
  for (const m of unresolvedRefs(id)) refs.push(m);
  return encodeDoc(id, refs, { light: true });
}

const host: RecoveryHost = {
  list() {
    const skip = previewIds();
    return ws.entries
      .filter((e) => isFileKind(e.kind) && !skip.has(e.id))
      .map(
        (e, order): RecoveryEntry => ({
          id: e.id,
          kind: e.kind,
          name: e.name,
          path: docFile(e.id),
          background: !!e.background,
          dirty: isDirty(e.id),
          active: e.id === ws.activeId,
          order,
          refs: e.kind === "part" ? [] : directRefs(e.id).map((r) => r.id),
        }),
      );
  },
  signature: (id) => canonical(docContent(id) ?? null),
  encode: encodeLight,
  mark: setRecoveryMarker,
};

let recorder: Recorder | null = null;

/** Empties the recovery base (proper close of the window), and the autosave of the active part. */
export async function clearRecovery(): Promise<void> {
  if (recoveryWindow === "main") {
    try {
      localStorage.removeItem(AUTOSAVE_KEY);
    } catch {
      /* storage unavailable */
    }
  }
  setRecoveryMarker(false);
  await recorder?.close();
}

const anyDirty = () => ws.entries.some((e) => isDirty(e.id));

function kernelReady(): Promise<void> {
  return new Promise((resolve) => {
    const check = () => (state.kernel !== "loading" ? resolve() : void setTimeout(check, 100));
    check();
  });
}

/** Reopens the documents of the previous session. Number of documents reopened. */
async function restore(rec: Recorder): Promise<number> {
  let kept: Awaited<ReturnType<Recorder["read"]>> = [];
  try {
    kept = await rec.read();
  } catch (e) {
    console.warn("récupération :", e);
  }
  const before = ws.entries.map((e) => e.id);
  const ids = new Map<string, string>();
  for (const { entry, data } of kept) {
    try {
      const id = await restoreBytes(data, entry.kind, entry.path);
      if (id) ids.set(entry.id, id);
    } catch (e) {
      console.warn("récupération :", entry.name, e);
    }
  }
  let activeId: string | undefined;
  if (ids.size) {
    const entries = kept.map((k) => k.entry).filter((e) => ids.has(e.id));
    const rank = new Map(entries.map((e) => [ids.get(e.id)!, e.order]));
    for (const e of entries) {
      const id = ids.get(e.id)!;
      setWs("entries", (x) => x.id === id, "background", e.background || undefined);
      if (e.active) activeId = id;
    }
    // Tabs in their former order, after those already there.
    setWs(
      "entries",
      produce((list) => void list.sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1))),
    );
    markSaved(entries.filter((e) => !e.dirty).map((e) => ids.get(e.id)!));
    markUnsaved(entries.filter((e) => e.dirty).map((e) => ids.get(e.id)!));
  } else {
    // Empty base (or unreadable): the autosave of the active part, if any.
    const doc = loadAutosave();
    if (!doc) return 0;
    const id = addPartDocument(doc);
    markUnsaved([id]);
    ids.set(id, id);
    activeId = id;
  }
  // The blank part the window started on steps aside (unless it was used meanwhile).
  for (const id of before) {
    if (![...ids.values()].includes(id) && !isDirty(id) && !docFile(id)) await closeDocument(id);
  }
  activeId ??= ws.entries.find((e) => [...ids.values()].includes(e.id) && !e.background)?.id;
  if (activeId) activate(activeId);
  setMessage(t("status.recovered"));
  return ids.size;
}

/**
 * Starts the recovery once the modules (`ready`) and the kernel are ready: reopens the previous session's documents
 * if its marker is there, then keeps the documents every few seconds and when the page is hidden.
 */
export function installRecovery(ready: Promise<unknown>): void {
  const win = recoveryWindow;
  if (!win || typeof indexedDB === "undefined") return;
  const rec = (recorder = new Recorder(idbStorage(), win, host));
  void (async () => {
    await ready.catch(() => undefined);
    await kernelReady();
    if (hasRecoveryMarker()) await restore(rec).catch((e) => console.warn("récupération :", e));
    const tick = () => void rec.snapshot();
    window.setInterval(tick, PERIOD);
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && tick());
    window.addEventListener("pagehide", tick);
    window.addEventListener("pageshow", (e) => e.persisted && rec.reopen());
    // Closed with nothing modified: nothing to bring back.
    window.addEventListener("beforeunload", () => void (anyDirty() ? tick() : clearRecovery()));
    tick();
  })();
}
