/**
 * Placement of the bubble of the « Working together » guided tour (ProjectTour.tsx), kept apart to be tested: next to
 * its target without covering it, always inside the window.
 */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const GAP = 12;
const MARGIN = 8;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)));

/**
 * Top left corner of a bubble of size `w` × `h`.
 * - No target: centred in `area` (the central area of the application).
 * - Target in the right half (Project tab, right band): to its left, at its height.
 * - Otherwise: below it, above it when there is no room below; a tall target (more than half the window): over its top.
 */
export function placeBubble(target: Box | null, area: Box, vw: number, vh: number, w: number, h: number): { left: number; top: number } {
  const x = (v: number) => clamp(v, MARGIN, vw - w - MARGIN);
  const y = (v: number) => clamp(v, MARGIN, vh - h - MARGIN);
  if (!target) return { left: x(area.left + area.width / 2 - w / 2), top: y(area.top + area.height / 2 - h / 2) };
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  if (target.left + target.width / 2 > vw / 2 && target.left - w - GAP >= MARGIN) return { left: target.left - w - GAP, top: y(target.top) };
  const left = x(target.left + target.width / 2 - w / 2);
  if (bottom + GAP + h <= vh - MARGIN) return { left, top: bottom + GAP };
  if (target.top - GAP - h >= MARGIN) return { left, top: target.top - GAP - h };
  // No room above or below (tall target): beside it if possible, else over its top.
  if (right + GAP + w <= vw - MARGIN) return { left: right + GAP, top: y(target.top) };
  return { left, top: y(target.top + GAP) };
}

/** The bubble may be offered by itself: never to automated browsers (end-to-end tests) unless a test asks for it. */
export function mayOffer(store: Pick<Storage, "getItem"> | null, webdriver: boolean, seenKey: string, testKey: string): boolean {
  try {
    if (webdriver && store?.getItem(testKey) !== "1") return false;
    return store?.getItem(seenKey) !== "1";
  } catch {
    return false;
  }
}
