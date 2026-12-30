import { createSignal, onCleanup, Show } from "solid-js";
import { t } from "../i18n.ts";
import { clearPoints, closeMeasure, distance, measure, openMeasure } from "../measure.ts";
import { selectionSummary } from "../selectionInfo.ts";
import { fmtLen } from "../units.ts";

/**
 * Measure of the viewer mode: what is tapped (faces, edges, occurrences: the summary of the status bar,
 * selectionInfo.ts), or the distance between two points picked on the model (Measure tool, distance).
 */

type Mode = "selection" | "distance";
const [mode, setModeSignal] = createSignal<Mode>("selection");

function setMode(m: Mode): void {
  setModeSignal(m);
  if (m === "distance") openMeasure("distance");
  else closeMeasure();
}

export function ViewerMeasure() {
  // Back in Distance mode when the tab opens again.
  if (mode() === "distance" && !measure.on) openMeasure("distance");
  onCleanup(() => closeMeasure());
  const fmt = (mm: number) => fmtLen(mm, { unit: true });

  return (
    <div class="vw-measure">
      <div class="vw-segmented" role="tablist">
        <button role="tab" aria-selected={mode() === "selection"} classList={{ active: mode() === "selection" }} onClick={() => setMode("selection")}>
          {t("vw.mSelection")}
        </button>
        <button role="tab" aria-selected={mode() === "distance"} classList={{ active: mode() === "distance" }} onClick={() => setMode("distance")}>
          {t("vw.mDistance")}
        </button>
      </div>
      <Show
        when={mode() === "distance"}
        fallback={
          <Show when={selectionSummary()} fallback={<p class="vw-hint">{t("vw.mTapHint")}</p>}>
            {(s) => <p class="vw-result">{s()}</p>}
          </Show>
        }
      >
        <Show
          when={distance()}
          fallback={<p class="vw-hint">{measure.points.length ? t("vw.mSecondPoint") : t("vw.mFirstPoint")}</p>}
        >
          {(d) => (
            <div class="vw-result">
              <strong>{fmt(d().d)}</strong>
              <span class="vw-deltas">
                ΔX {fmt(Math.abs(d().delta[0]))} · ΔY {fmt(Math.abs(d().delta[1]))} · ΔZ {fmt(Math.abs(d().delta[2]))}
              </span>
            </div>
          )}
        </Show>
        <div class="vw-actions">
          <button class="btn" disabled={!measure.points.length} onClick={clearPoints}>
            {t("vw.mClear")}
          </button>
        </div>
      </Show>
    </div>
  );
}
