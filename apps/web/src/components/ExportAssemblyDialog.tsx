import { createSignal, Show } from "solid-js";
import { t } from "../i18n.ts";
import { exportAs, exportAssemblyAs } from "../files.ts";
import { pmiNotes } from "../pmi.ts";
import type { FileExportFormat as Format } from "../store.ts";

const FORMAT_NAMES: Partial<Record<Format, string>> = { fcstd: "FreeCAD", sc: "SolidCraft", "3dm": "Rhino", usd: "OpenUSD" };

const [format, setFormat] = createSignal<Format | null>(null);
/** Export of the active part (STEP with its 3D dimensions), not of the assembly. */
const [ofPart, setOfPart] = createSignal(false);
/** Remembered from one export to the next. */
const [visibleOnly, setVisibleOnly] = createSignal(true);
/** 3D dimensions written in the STEP (AP242 PMI); remembered between sessions. */
const PMI_KEY = "cad.stepPmi";
const [withPmi, setWithPmiSignal] = createSignal(localStorage.getItem(PMI_KEY) !== "0");
const setWithPmi = (on: boolean) => {
  setWithPmiSignal(on);
  localStorage.setItem(PMI_KEY, on ? "1" : "0");
};

/** Asks which parts of the assembly to export (and, in STEP, whether to write its 3D dimensions). */
export function openAssemblyExport(f: Format): void {
  setOfPart(false);
  setFormat(f);
}

/** STEP export of a part that has 3D dimensions: asks whether to write them (AP242 PMI). */
export function openPartExport(f: Format): void {
  setOfPart(true);
  setFormat(f);
}

export function ExportAssemblyDialog() {
  const close = () => setFormat(null);
  return (
    <Show when={format()}>
      {(f) => (
        <div class="dialog-backdrop" onClick={close}>
          <div
            class="dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <h2>{t(ofPart() ? "exp.partTitle" : "asm.exportTitle").replace("{f}", FORMAT_NAMES[f()] ?? f().toUpperCase())}</h2>
            <Show when={!ofPart()}>
              <label class="field">
                <input type="checkbox" checked={visibleOnly()} onChange={(e) => setVisibleOnly(e.currentTarget.checked)} />
                <span>{t("asm.exportVisibleOnly")}</span>
              </label>
            </Show>
            <Show when={f() === "step" && pmiNotes().length > 0}>
              <label class="field" title={t("exp.pmiTip")}>
                <input type="checkbox" data-testid="export-pmi" checked={withPmi()} onChange={(e) => setWithPmi(e.currentTarget.checked)} />
                <span>{t("exp.pmi").replace("{n}", String(pmiNotes().length))}</span>
              </label>
            </Show>
            <div class="dialog-actions">
              <button class="btn" onClick={close}>
                {t("ws.cancel")}
              </button>
              <button
                class="btn primary"
                ref={(el) => queueMicrotask(() => el.focus())}
                onClick={() => {
                  // Read before closing: the accessor of <Show> is stale once unmounted.
                  const chosen = f();
                  const pmi = chosen === "step" && pmiNotes().length > 0 && withPmi();
                  close();
                  if (ofPart()) void exportAs(chosen, { pmi });
                  else void exportAssemblyAs(chosen, visibleOnly(), { pmi });
                }}
              >
                {t("asm.exportDo")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
