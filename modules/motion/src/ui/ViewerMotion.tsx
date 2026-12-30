import { For, onCleanup, Show } from "solid-js";
import { t } from "../texts.ts";
import { ws } from "@app/workspace.ts";
import { frameCount } from "./engine.ts";
import { finishMotion, ms, seek, setSpeed, studies, study, togglePlay, viewStudy } from "./session.ts";

const SPEEDS = [0.25, 0.5, 1, 2];

/**
 * Motion tab of the viewer mode (phone): the studies of the assembly, play / pause, scrubbing and speed. Read-only:
 * nothing of the study can be changed here. The assembly returns to its modeling position when the tab closes.
 */
export function ViewerMotion() {
  const first = studies()[0];
  if (first && !ws.motion) viewStudy(first.id);
  onCleanup(finishMotion);
  const s = () => study();
  const fmt = (x: number) => `${x.toFixed(2)} s`;
  return (
    <div class="vw-motion">
      <Show when={studies().length} fallback={<p class="vw-hint">{t("mot.vwNone")}</p>}>
        <Show when={studies().length > 1}>
          <ul class="vw-list">
            <For each={studies()}>
              {(x) => (
                <li class="vw-row" classList={{ active: x.id === ws.motion?.studyId }}>
                  <button class="vw-row-name" onClick={() => viewStudy(x.id)}>
                    <span class="vw-row-icon">▶</span>
                    {x.name}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={s()}>
          {(st) => (
            <>
              <div class="vw-motion-controls">
                <button class="vw-play" aria-label={ms.playing ? t("mot.pause") : t("mot.play")} title={ms.playing ? t("mot.pause") : t("mot.play")} onClick={togglePlay}>
                  {ms.playing ? "❚❚" : "▶"}
                </button>
                <input
                  type="range"
                  min={0}
                  max={st().duration}
                  step={1 / Math.max(1, st().fps)}
                  value={ms.time}
                  aria-label={t("mot.timeline")}
                  onInput={(e) => seek(Number(e.currentTarget.value))}
                />
                <span class="vw-time">
                  {fmt(ms.time)} / {fmt(st().duration)}
                </span>
              </div>
              <div class="vw-segmented" role="group" aria-label={t("mot.speed")}>
                <For each={SPEEDS}>
                  {(k) => (
                    <button classList={{ active: ms.speed === k }} aria-pressed={ms.speed === k} onClick={() => setSpeed(k)}>
                      ×{k}
                    </button>
                  )}
                </For>
              </div>
              <Show when={ms.baking}>
                <p class="vw-hint">
                  {t("mot.vwComputing").replace("{n}", String(ms.baked)).replace("{total}", String(frameCount(st())))}
                </p>
              </Show>
              <p class="vw-hint">{t("mot.vwReadOnly")}</p>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
