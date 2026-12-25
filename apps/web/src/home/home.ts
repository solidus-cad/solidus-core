import { createEffect, createRoot, createSignal, on } from "solid-js";
import { wasRecovered } from "../store.ts";
import type { HomeAction } from "@solidus-cad/sdk";
import { emit } from "../events.ts";
import { ws } from "../workspace.ts";

/**
 * Home tab: shown over the work area at each opening of the application (documents, examples, account), reached again
 * from its icon at the start of the document tabs or File › Home. Opening or activating a document leaves it.
 */

/** Icon of the Home tab (house). */
export const HOME_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>';

const OPENINGS_KEY = "cad.home.openings";
const LATER_KEY = "cad.home.later";
/** Under automation (end-to-end tests) the Home tab stays closed, unless a test asks for it. */
const TEST_KEY = "cad.home.test";
/** From this opening on, the Home tab asks nothing more and shows a tip in place of the account card. */
export const LATE_OPENING = 6;

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage unavailable: valid for this session only */
  }
};

const automated = navigator.webdriver && read(TEST_KEY) !== "1";

/** Number of this opening of the application on this computer (1 for the first one). */
export const opening: number = (() => {
  const n = (Number(read(OPENINGS_KEY)) || 0) + 1;
  if (!automated) write(OPENINGS_KEY, String(n));
  return n;
})();

// Unsaved work brought back from the autosave: its documents come first.
const [active, setActive] = createSignal(!automated && !wasRecovered);
export const homeActive = active;
export const showHome = (): void => void setActive(true);
export const hideHome = (): void => void setActive(false);

/** Way to start chosen on the Home tab (anonymous funnel of the audience measurement, see the telemetry module). */
export const homeEvent = (action: HomeAction): void => emit({ type: "home", action });

// Home tab shown; at the first opening, once more as "first" (first contact).
createRoot(() =>
  createEffect(() => {
    if (!active()) return;
    homeEvent("shown");
    if (opening === 1) homeEvent("first");
  }),
);

// A document opened or activated (tab, recent file, example, file association, deep link): the Home tab steps aside.
createRoot(() =>
  createEffect(
    on(
      () => [ws.activeId, ws.entries.length],
      () => hideHome(),
      { defer: true },
    ),
  ),
);

/** Questions put off with "Later": id → opening when it was put off (asked again at a later opening). */
const later = (): Record<string, number> => {
  try {
    return JSON.parse(read(LATER_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
};
const [laterNow, setLaterNow] = createSignal(later());
/** Answered during this session (its `pending()` may only change later, after a sign-in for instance). */
const [answered, setAnswered] = createSignal<string[]>([]);

export const postponedNow = (id: string): boolean => laterNow()[id] === opening || answered().includes(id);
export function postpone(id: string): void {
  const next = { ...laterNow(), [id]: opening };
  setLaterNow(next);
  write(LATER_KEY, JSON.stringify(next));
}
export const markAnswered = (id: string): void => void setAnswered((a) => [...a, id]);
