import { normOpacity, type AssemblyDocument, type PartDocument } from "@solidus-cad/sdk";
import type { Leaf } from "./flex.ts";

/**
 * Opacity drawn for a leaf: that of the occurrence (outermost on its path), otherwise that of the part; skeletons keep
 * their own display. Transparent occurrences chosen by the user stay pickable in the view.
 */
export function occurrenceOpacity(l: Pick<Leaf, "opacity" | "skeleton">, doc: Pick<PartDocument, "appearance"> | undefined): { opacity?: number; pickable?: boolean } {
  if (l.skeleton) return {};
  const o = normOpacity(l.opacity ?? doc?.appearance.opacity);
  return o === undefined ? {} : { opacity: o, pickable: true };
}

/**
 * Value written on an occurrence for a requested opacity: undefined (null asked) to take the part's again, 1 to stay
 * opaque over a transparent part, otherwise the normalized fraction.
 */
export function occurrenceOpacityValue(opacity: number | null): number | undefined {
  return opacity == null ? undefined : (normOpacity(opacity) ?? 1);
}

/** Sets the opacity of top-level occurrences (skeletons left out); false if nothing would change. */
export function applyOccurrenceOpacity(a: AssemblyDocument, ids: readonly string[], opacity: number | null, dryRun = false): boolean {
  const o = occurrenceOpacityValue(opacity);
  const targets = a.components.filter((c) => ids.includes(c.id) && !c.skeleton && c.opacity !== o);
  if (dryRun || !targets.length) return targets.length > 0;
  for (const c of targets) {
    if (o === undefined) delete c.opacity;
    else c.opacity = o;
  }
  return true;
}
