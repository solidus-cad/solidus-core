import { createMemo, createSignal, For, Show } from "solid-js";
import { t, type TKey } from "../i18n.ts";
import { setMessage } from "../store.ts";
import { saveBlob } from "../files.ts";
import { nameOf, openFile } from "../docfiles/documents.ts";
import { docFs } from "../docfiles/fs.ts";
import { extname, safeFileName } from "../docfiles/path.ts";
import { batchItems, canExportDrawings, runBatch, type BatchItem, type BatchKind, type BatchResult } from "../exchange/batch.ts";
import { ws } from "../workspace.ts";

/** Document whose batch export is being chosen (File › Export › Batch export…). */
const [root, setRoot] = createSignal<string | null>(null);

export function openBatchExport(id: string): void {
  setRoot(id);
}

const SECTIONS: { kind: BatchKind; title: TKey }[] = [
  { kind: "step", title: "batch.step" },
  { kind: "dxf", title: "batch.dxf" },
  { kind: "pdf", title: "batch.pdf" },
];

/** Writes the zip: a chosen file on the desktop, a download (or save picker) on the web. False if cancelled. */
async function writeZip(data: Uint8Array, name: string): Promise<boolean> {
  try {
    if (docFs.kind === "desktop") {
      const path = await docFs.pickSave(name, { name: "Zip", exts: ["zip"] });
      if (!path) return false;
      await docFs.write(extname(path) === ".zip" ? path : `${path}.zip`, data);
    } else await saveBlob(data, name, "application/zip", ".zip");
    return true;
  } catch (e) {
    if ((e as DOMException).name === "AbortError") return false;
    throw e;
  }
}

export function BatchExportDialog() {
  return (
    <Show when={root()} keyed>
      {(id) => <Dialog id={id} close={() => setRoot(null)} />}
    </Show>
  );
}

function Dialog(props: { id: string; close: () => void }) {
  // Recomputed when a drawing is opened from the dialog (new entry in the workspace).
  const items = createMemo(() => {
    void ws.entries.length;
    return batchItems(props.id);
  });
  /** Unchecked items (all checked by default, also those added later). */
  const [off, setOff] = createSignal<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = createSignal<string | null>(null);
  const [result, setResult] = createSignal<BatchResult | null>(null);
  const chosen = () => items().filter((i) => !off().has(i.key));
  const of = (kind: BatchKind) => items().filter((i) => i.kind === kind);
  const toggle = (keys: string[], on: boolean) =>
    setOff((s) => {
      const n = new Set(s);
      for (const k of keys) on ? n.delete(k) : n.add(k);
      return n;
    });
  const busy = () => progress() !== null;
  const close = () => !busy() && props.close();

  const addDrawing = async () => {
    const path = await docFs.pickOpen([{ name: t("batch.drawingFilter"), exts: ["vdrw"] }]);
    if (path) await openFile(path, { activate: false });
  };

  const run = async () => {
    const list = chosen();
    setResult(null);
    setProgress(t("batch.progress").replace("{i}", "0").replace("{n}", String(list.length)));
    try {
      const r = await runBatch(props.id, list, (i, n) => setProgress(t("batch.progress").replace("{i}", String(i)).replace("{n}", String(n))));
      setProgress(null);
      if (r.zip && !(await writeZip(r.zip, `${safeFileName(nameOf(props.id))}-export.zip`))) return;
      if (r.zip) setMessage(t("batch.done").replace("{n}", String(r.written)));
      if (r.failed.length) setResult(r);
      else props.close();
    } catch (e) {
      setProgress(null);
      setMessage(`${t("file.writeError")} ${(e as Error).message ?? ""}`.trim());
    }
  };

  const label = (i: BatchItem) => (i.whole ? `${i.label} (${t("batch.whole")})` : i.count && i.count > 1 ? `${i.label} ×${i.count}` : i.label);

  return (
    <div class="dialog-backdrop" onClick={close}>
      <div
        class="dialog batch-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("batch.title").replace("{name}", nameOf(props.id))}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") close();
        }}
      >
        <h2>{t("batch.title").replace("{name}", nameOf(props.id))}</h2>
        <For each={SECTIONS.filter((s) => s.kind !== "pdf" || canExportDrawings())}>
          {(s) => {
            const list = () => of(s.kind);
            const allOn = () => list().length > 0 && list().every((i) => !off().has(i.key));
            return (
              <section class="batch-section">
                <label class="check batch-head">
                  <input type="checkbox" checked={allOn()} disabled={!list().length || busy()} onChange={(e) => toggle(list().map((i) => i.key), e.currentTarget.checked)} />
                  {t(s.title)}
                </label>
                <div class="batch-list">
                  <For each={list()} fallback={<div class="batch-empty">{t(s.kind === "pdf" ? "batch.noDrawing" : s.kind === "dxf" ? "batch.noSheet" : "batch.none")}</div>}>
                    {(i) => (
                      <label class="check">
                        <input type="checkbox" checked={!off().has(i.key)} disabled={busy()} onChange={(e) => toggle([i.key], e.currentTarget.checked)} />
                        {label(i)}
                      </label>
                    )}
                  </For>
                </div>
                <Show when={s.kind === "pdf"}>
                  <button class="btn batch-add" disabled={busy()} onClick={() => void addDrawing()}>
                    {t("batch.addDrawing")}
                  </button>
                </Show>
              </section>
            );
          }}
        </For>
        <Show when={result()}>
          {(r) => (
            <div class="batch-failed" role="alert">
              <div>{t("batch.failed")}</div>
              <ul>
                <For each={r().failed}>
                  {(f) => (
                    <li>
                      {f.item.kind.toUpperCase()} {f.item.label} — {f.message}
                    </li>
                  )}
                </For>
              </ul>
            </div>
          )}
        </Show>
        <div class="dialog-actions">
          <Show when={progress()}>
            <span class="batch-progress" aria-live="polite">
              {progress()}
            </span>
          </Show>
          <button class="btn" disabled={busy()} onClick={close}>
            {t(result() ? "ws.close" : "ws.cancel")}
          </button>
          <button class="btn primary" disabled={busy() || !chosen().length} onClick={() => void run()}>
            {t("batch.export").replace("{n}", String(chosen().length))}
          </button>
        </div>
      </div>
    </div>
  );
}
