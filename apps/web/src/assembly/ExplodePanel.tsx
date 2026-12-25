import { For, Show } from "solid-js";
import type { ExplodeStep } from "@solidus-cad/sdk";
import { t, type TKey } from "../i18n.ts";
import { occurrenceLabel, ws } from "../workspace.ts";
import {
  addExplodeStep,
  deleteExplodeView,
  explodePlayingStep,
  explodeViewId,
  isExploded,
  moveExplodeStep,
  playExplodeView,
  removeExplodeStep,
  renameExplodeView,
  selectExplodeView,
  setStepFromSelection,
  updateExplodeStep,
} from "./explode.ts";

/** Directions offered for a step (assembly frame). */
const DIRS: [string, ExplodeStep["direction"], TKey | null][] = [
  ["radial", "radial", "asm.explode.radial"],
  ["+x", [1, 0, 0], null],
  ["-x", [-1, 0, 0], null],
  ["+y", [0, 1, 0], null],
  ["-y", [0, -1, 0], null],
  ["+z", [0, 0, 1], null],
  ["-z", [0, 0, -1], null],
];

/** Key of a direction (custom vectors: "custom"). */
function dirKey(d: ExplodeStep["direction"]): string {
  if (d === "radial") return "radial";
  const n = Math.hypot(...d) || 1;
  const hit = DIRS.find(([, v]) => v !== "radial" && v.every((x, i) => Math.abs(x - d[i]! / n) < 1e-9));
  return hit?.[0] ?? "custom";
}

/**
 * Steps of the named exploded view shown: occurrences moved, direction, distance, order; played one after the other.
 * Shown under the assembly tree while the exploded view is open.
 */
export function ExplodePanel() {
  const view = () => {
    const id = explodeViewId();
    return isExploded() && id ? ws.asm?.explodedViews?.find((v) => v.id === id) : undefined;
  };
  return (
    <Show when={view()}>
      {(v) => (
        <div class="property-panel explode-panel" data-testid="explode-panel">
          <div class="panel-header">
            <h2>{t("asm.explode.steps")}</h2>
          </div>
          <label class="field">
            <span>{t("prop.name")}</span>
            <input value={v().name} onChange={(e) => renameExplodeView(e.currentTarget.value)} />
          </label>
          <Show when={v().steps.length} fallback={<p class="empty">{t("asm.explode.noStep")}</p>}>
            <ol class="explode-steps" style={{ "list-style": "none", padding: 0, margin: "4px 0", display: "grid", gap: "6px" }}>
              <For each={v().steps}>
                {(s, i) => (
                  <li
                    class="explode-step"
                    classList={{ playing: explodePlayingStep() === i() + 1 }}
                    data-testid="explode-step"
                    style={{ border: "1px solid var(--border, #8884)", "border-radius": "4px", padding: "4px 6px", background: explodePlayingStep() === i() + 1 ? "var(--accent-soft, #3b82f633)" : undefined }}
                  >
                    <div class="explode-step-head" style={{ display: "flex", "align-items": "center", gap: "4px" }}>
                      <strong>{i() + 1}.</strong>
                      <span class="explode-step-parts" style={{ flex: 1, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }} title={s.components.map(occurrenceLabel).join(", ")}>
                        {s.components.map(occurrenceLabel).join(", ") || t("asm.explode.noPart")}
                      </span>
                      <button class="icon-btn" title={t("asm.explode.up")} disabled={i() === 0} onClick={() => moveExplodeStep(s.id, -1)}>
                        ↑
                      </button>
                      <button class="icon-btn" title={t("asm.explode.down")} disabled={i() === v().steps.length - 1} onClick={() => moveExplodeStep(s.id, 1)}>
                        ↓
                      </button>
                      <button class="icon-btn" title={t("asm.explode.removeStep")} onClick={() => removeExplodeStep(s.id)}>
                        ✕
                      </button>
                    </div>
                    <div class="explode-step-row" style={{ display: "flex", "align-items": "center", gap: "4px", "margin-top": "4px" }}>
                      <select
                        aria-label={t("asm.explode.axis")}
                        value={dirKey(s.direction)}
                        onChange={(e) => {
                          const d = DIRS.find(([k]) => k === e.currentTarget.value);
                          if (d) updateExplodeStep(s.id, { direction: d[1] });
                        }}
                      >
                        <For each={DIRS}>{([k, , l]) => <option value={k}>{l ? t(l) : k.toUpperCase()}</option>}</For>
                        <Show when={dirKey(s.direction) === "custom"}>
                          <option value="custom">{t("asm.explode.custom")}</option>
                        </Show>
                      </select>
                      <input
                        type="number"
                        class="explode-step-distance"
                        style={{ width: "5em" }}
                        aria-label={t("asm.explode.distance")}
                        value={s.distance}
                        onChange={(e) => {
                          const d = Number(e.currentTarget.value.replace(",", "."));
                          if (Number.isFinite(d)) updateExplodeStep(s.id, { distance: d });
                        }}
                      />
                      <span class="unit">mm</span>
                      <button class="link-btn" disabled={!ws.selection.length} onClick={() => setStepFromSelection(s.id)}>
                        {t("asm.explode.useSelection")}
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </ol>
          </Show>
          <div class="panel-actions">
            <button class="btn" data-testid="explode-add-step" disabled={!ws.selection.length} title={ws.selection.length ? undefined : t("asm.explode.selectFirst")} onClick={() => addExplodeStep()}>
              + {t("asm.explode.addStep")}
            </button>
            <button class="btn" disabled={!v().steps.length || explodePlayingStep() > 0} onClick={() => void playExplodeView(v().id)}>
              ▶ {t("asm.explode.play")}
            </button>
          </div>
          <div class="panel-actions">
            <button class="btn" onClick={() => selectExplodeView(null)}>
              {t("asm.explode.quick")}
            </button>
            <button class="btn danger" onClick={deleteExplodeView}>
              {t("asm.explode.deleteView")}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}
