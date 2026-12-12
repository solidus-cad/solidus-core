import { createSignal, onCleanup, Show } from "solid-js";
import { t, type TKey } from "../i18n.ts";

/**
 * Progress of a long import (STEP assembly): a bar at the bottom of the 3D view, with the step under way and the
 * count. The window stays usable; the bar can be closed, the import goes on.
 */

export interface ImportProgressState {
  /** File being imported. */
  file: string;
  /** i18n key of the step: reading, splitting into parts, computing the parts. */
  step: TKey;
  done: number;
  total: number;
}

const [progress, setProgress] = createSignal<ImportProgressState | null>(null);
let stopWatch: (() => void) | null = null;

export function setImportProgress(p: ImportProgressState | null): void {
  if (!p) stopWatch?.();
  setProgress(p);
}

/**
 * Last step: the bar follows `ready()` (number of parts computed) until all are, or until the user closes it.
 * Calls the previous watch off.
 */
export function watchImportProgress(file: string, step: TKey, total: number, ready: () => number): void {
  stopWatch?.();
  const tick = () => {
    const done = Math.min(total, ready());
    setProgress({ file, step, done, total });
    if (done >= total) stop();
  };
  const timer = setInterval(tick, 250);
  // Nothing more after 30 minutes (parts that never compute: the kernel stopped, the documents were closed).
  const limit = setTimeout(() => stop(), 30 * 60 * 1000);
  const stop = () => {
    clearInterval(timer);
    clearTimeout(limit);
    if (stopWatch === stop) stopWatch = null;
    // The full bar stays visible a moment.
    setTimeout(() => progress()?.file === file && !stopWatch && setProgress(null), 800);
  };
  stopWatch = stop;
  tick();
}

/** Lets the browser draw (progress bar) between two slices of synchronous work. */
export const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export function ImportProgress() {
  onCleanup(() => stopWatch?.());
  return (
    <Show when={progress()}>
      {(p) => (
        <div class="import-progress" role="progressbar" aria-valuemin={0} aria-valuemax={p().total} aria-valuenow={p().done}>
          <div class="import-progress-text">
            <span class="import-progress-file">{p().file}</span>
            <span>{t(p().step)}</span>
            <Show when={p().total > 0}>
              <span class="import-progress-count">
                {p().done} / {p().total}
              </span>
            </Show>
            <button class="import-progress-close" title={t("ws.close")} aria-label={t("ws.close")} onClick={() => setImportProgress(null)}>
              ×
            </button>
          </div>
          <div class="import-progress-track">
            <div class="import-progress-bar" classList={{ indeterminate: p().total <= 0 }} style={{ width: p().total > 0 ? `${(100 * p().done) / p().total}%` : "30%" }} />
          </div>
        </div>
      )}
    </Show>
  );
}
