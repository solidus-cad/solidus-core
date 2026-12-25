import type { ExplodedView, ExplodeStep, Matrix4 } from "@solidus-cad/sdk";

/**
 * Exploded views made of steps: each step moves a set of occurrences by a distance along a direction (or away from
 * the center of the assembly), after the previous steps. Pure functions: the application gives the centers of the
 * displayed parts (assembly frame) and applies the offsets to the displayed matrices only.
 */

type V3 = [number, number, number];

/** Part displayed: occurrence path and center of its bounding box at the assembled position (assembly frame). */
export interface ExplodePart {
  key: string;
  center: V3;
}

/** Result of an exploded view at a given progress. */
export interface ExplodeResult {
  /** Offset of each moved part (assembly frame, mm). */
  offsets: Map<string, V3>;
  /** Trail of each moved part: center at the assembled position, then after each step that moved it. */
  trails: Map<string, V3[]>;
}

/** True if step path `path` moves the part `key` (same occurrence or a part below it). */
export const stepMoves = (path: string, key: string): boolean => key === path || key.startsWith(`${path}/`);

/** True if the step moves the part. */
export const stepTouches = (s: ExplodeStep, key: string): boolean => s.components.some((p) => stepMoves(p, key));

/** Unit direction of a step for a part (radial: from `origin` to the part center; null if undefined). */
function stepDir(s: ExplodeStep, center: V3, origin: V3): V3 | null {
  const v: V3 = s.direction === "radial" ? [center[0] - origin[0], center[1] - origin[1], center[2] - origin[2]] : [...s.direction];
  const n = Math.hypot(...v);
  return n > 1e-9 ? [v[0] / n, v[1] / n, v[2] / n] : null;
}

/** Center of the box of the part centers (origin of the radial steps). */
export function partsOrigin(parts: ExplodePart[]): V3 {
  if (!parts.length) return [0, 0, 0];
  const lo = [0, 1, 2].map((k) => Math.min(...parts.map((p) => p.center[k]!)));
  const hi = [0, 1, 2].map((k) => Math.max(...parts.map((p) => p.center[k]!)));
  return [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2) as V3;
}

/**
 * Offsets of the parts for an exploded view at `progress` (0 = assembled, n = all n steps played; a fractional value
 * plays the step in progress partly, for the animation). Steps play in their order and add up.
 */
export function explodeView(view: Pick<ExplodedView, "steps">, parts: ExplodePart[], progress = view.steps.length): ExplodeResult {
  const origin = partsOrigin(parts);
  const offsets = new Map<string, V3>();
  const trails = new Map<string, V3[]>();
  view.steps.forEach((s, i) => {
    const k = Math.max(0, Math.min(1, progress - i));
    if (k <= 0 || !Number.isFinite(s.distance)) return;
    for (const p of parts) {
      if (!stepTouches(s, p.key)) continue;
      const d = stepDir(s, p.center, origin);
      if (!d) continue;
      const o = offsets.get(p.key) ?? [0, 0, 0];
      const t = s.distance * k;
      const next: V3 = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
      offsets.set(p.key, next);
      const path = trails.get(p.key) ?? [[...p.center] as V3];
      path.push([p.center[0] + next[0], p.center[1] + next[1], p.center[2] + next[2]]);
      trails.set(p.key, path);
    }
  });
  return { offsets, trails };
}

/** Offsets applied to occurrence matrices (column-major), for the views of a drawing or a Motion replay. */
export function explodedMatrices<T extends { key: string; matrix: Matrix4 }>(items: T[], offsets: Map<string, V3>): T[] {
  return items.map((it) => {
    const o = offsets.get(it.key);
    if (!o) return it;
    const m = [...it.matrix];
    m[12] = m[12]! + o[0];
    m[13] = m[13]! + o[1];
    m[14] = m[14]! + o[2];
    return { ...it, matrix: m };
  });
}

/** Steps of a view still valid in the assembly: paths of occurrences that no longer exist are dropped. */
export function pruneExplodeSteps(view: ExplodedView, exists: (path: string) => boolean): ExplodedView {
  return { ...view, steps: view.steps.map((s) => ({ ...s, components: s.components.filter(exists) })) };
}
