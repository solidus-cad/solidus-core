import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { t } from "../i18n.ts";
import { setMessage } from "../store.ts";
import { redesignMate, ws } from "../workspace.ts";
import { closeConvertReport, convertOccurrence, convertReport, convertRefusal, mateTypeLabel, occurrence, partBodies, sameOccurrences, type ConvertMode } from "./convertSub.ts";
import "../components/RecalcReport.css";
import "./collab.css";

/**
 * Dialog of "Convert to sub-assembly" (part or one part per body, other occurrences of the same part) and the report
 * of the constraints brought to the sub-occurrences, in the style of the recompute report.
 */

const [target, setTarget] = createSignal<string | null>(null);
const [mode, setMode] = createSignal<ConvertMode>("part");
const [all, setAll] = createSignal(true);

export function openConvertDialog(id: string): void {
  setTarget(id);
  setMode("part");
  setAll(true);
}

const close = () => setTarget(null);

export function ConvertDialog() {
  const c = () => occurrence(target() ?? "");
  const bodies = () => (c() ? partBodies(c()!.partId) : []);
  const others = () => (target() ? sameOccurrences(target()!) : []);
  const apply = () => {
    const id = target();
    if (!id) return;
    const r = convertOccurrence(id, { mode: mode(), all: all() });
    close();
    if (typeof r === "string") setMessage(r);
  };
  return (
    <Show when={target() && c()}>
      <div class="dialog-backdrop" onClick={close}>
        <div
          class="dialog convert-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t("cvt.title")}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") close();
          }}
        >
          <h2>{t("cvt.title")}</h2>
          <p>{t("cvt.intro").replace("{name}", c()!.name)}</p>
          <label class="check">
            <input type="radio" name="cvt-mode" checked={mode() === "part"} onChange={() => setMode("part")} />
            {t("cvt.modePart")}
          </label>
          <label class="check" title={bodies().length < 2 ? t("cvt.oneBody") : undefined}>
            <input type="radio" name="cvt-mode" checked={mode() === "bodies"} disabled={bodies().length < 2} onChange={() => setMode("bodies")} />
            {t("cvt.modeBodies").replace("{n}", String(bodies().length))}
          </label>
          <Show when={others().length > 0}>
            <label class="check">
              <input type="checkbox" checked={all()} onChange={(e) => setAll(e.currentTarget.checked)} />
              {t("cvt.all").replace("{n}", String(others().length))}
            </label>
          </Show>
          <p class="field-hint">{t("cvt.hint")}</p>
          <div class="dialog-actions">
            <button class="btn" onClick={close}>
              {t("rep.cancel")}
            </button>
            <button class="btn primary" disabled={!!convertRefusal(target()!)} onClick={apply}>
              {t("cvt.apply")}
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}

export function ConvertReportPanel() {
  const r = () => convertReport();
  const lost = () => r()?.rows.filter((x) => !x.ok) ?? [];
  const done = () => r()?.rows.filter((x) => x.ok) ?? [];
  return (
    <Show when={r() && ws.asm ? r() : undefined}>
      {(rep) => (
        <Portal>
          <div class="recalc-report convert-report" role="dialog" aria-label={t("cvt.reportTitle")} data-testid="convert-report">
            <header>
              <strong>{t(rep().direction === "merge" ? "cvt.mergeTitle" : "cvt.reportTitle")}</strong>
              <span class="rr-count" classList={{ ok: lost().length === 0 }}>
                {rep().name}
              </span>
              <button class="icon-btn" title={t("rr.close")} aria-label={t("rr.close")} onClick={closeConvertReport}>
                ×
              </button>
            </header>
            <div class="rr-body">
              <p class="rr-empty">
                {t("cvt.summary")
                  .replace("{n}", String(done().length))
                  .replace("{lost}", String(lost().length))
                  .replace("{occ}", String(rep().occurrences.length))}
                <Show when={rep().others > 0}> {t("cvt.others").replace("{n}", String(rep().others))}</Show>
              </p>
              <For each={lost()}>
                {(row) => (
                  <section class="rr-entry" data-testid="convert-lost">
                    <div class="rr-head">
                      <span class="rr-icon" aria-hidden="true">
                        !
                      </span>
                      <span class="rr-name">{mateTypeLabel(row.type)}</span>
                      <span class="rr-type">{row.from}</span>
                    </div>
                    <div class="rr-cause">{t("cvt.lostCause")}</div>
                    <div class="rr-fixes">
                      <button class="primary" onClick={() => redesignMate(row.mate)}>
                        {t("mate.redesign")}
                      </button>
                    </div>
                  </section>
                )}
              </For>
              <For each={done()}>
                {(row) => (
                  <section class="rr-entry ok" data-testid="convert-ok">
                    <div class="rr-head">
                      <span class="rr-icon ok" aria-hidden="true">
                        ✓
                      </span>
                      <span class="rr-name">{mateTypeLabel(row.type)}</span>
                    </div>
                    <div class="rr-msg">
                      {row.from} → {row.to}
                    </div>
                  </section>
                )}
              </For>
              <p class="rr-empty">{t("cvt.undoHint")}</p>
            </div>
          </div>
        </Portal>
      )}
    </Show>
  );
}
