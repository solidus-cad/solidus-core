import { createStore } from "solid-js/store";
import type { SketchData } from "@solidus-cad/sdk";
import { diagnoseSketch, itemElements, sketchEntityNames, type SketchDiagnosis, type SketchSolver, type SolveResult } from "@solidus-cad/sketch";
import { t, type TKey } from "../i18n.ts";
import { parameterScope } from "../store.ts";
import { decodeLen, unitLabel } from "../units.ts";

/**
 * Constraint diagnosis of the sketch being edited: why it is over-constrained (minimal sets of conflicting or redundant
 * constraints), and which points can still move. Computed when the solve reports an over-constrained sketch, or on
 * demand (click on the degrees of freedom), never during a drag.
 */
export const [diag, setDiag] = createStore<{
  result: SketchDiagnosis | null;
  /** Free points shown in the view (arrows). */
  showFree: boolean;
  /** Constraint or dimension hovered in the diagnosis list: highlighted in the view. */
  hover: string | null;
}>({ result: null, showFree: false, hover: null });

let last: { solver: SketchSolver; sketch: SketchData; solved: SolveResult } | null = null;

function run(reuse: boolean): void {
  if (!last) return;
  try {
    setDiag("result", diagnoseSketch(last.solver, last.sketch, { scope: parameterScope(), solved: reuse ? last.solved : undefined }));
  } catch (e) {
    console.warn("sketch diagnosis", e);
    setDiag("result", null);
  }
}

/** After a solve (not a drag): diagnosis if the sketch is over-constrained or the free points are shown. */
export function onSolved(solver: SketchSolver, sketch: SketchData, solved: SolveResult): void {
  const over = !solved.ok || solved.conflicting.length > 0 || solved.redundant.length > 0;
  // Copy: the store sketch changes in place, the diagnosis on demand must see the solved state.
  last = { solver, sketch: JSON.parse(JSON.stringify(sketch)) as SketchData, solved };
  if (over || diag.showFree) run(true);
  else setDiag("result", null);
}

/** Shows or hides the free points (click on "N degrees of freedom"). */
export function toggleFreePoints(): void {
  const on = !diag.showFree;
  setDiag("showFree", on);
  if (on) run(false);
  else if (!diag.result?.groups.length) setDiag("result", null);
}

export function resetDiagnosis(): void {
  last = null;
  setDiag({ result: null, showFree: false, hover: null });
}

/** Elements and items of the diagnosis to highlight in the view: those of all the groups, or of the hovered item. */
export function diagnosisHighlight(sketch: SketchData): { items: Set<string>; elements: Set<string> } {
  const r = diag.result;
  const items = new Set<string>(diag.hover ? [diag.hover] : (r?.groups.flatMap((g) => g.items) ?? []).concat(r?.unsatisfiable ?? []));
  const elements = new Set<string>();
  for (const id of items) for (const e of itemElements(sketch, id)) elements.add(e);
  return { items, elements };
}

const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);

/** Plain-language label of a constraint or a dimension: "Distance 40 between L1 and L3", "Horizontal on L2". */
export function describeItem(sketch: SketchData, id: string, names = sketchEntityNames(sketch)): string {
  const n = (e: string | undefined) => (e ? (names.get(e) ?? e) : "");
  const c = sketch.constraints.find((k) => k.id === id);
  if (c) {
    const key = `sk.dg.c.${c.type}` as TKey;
    if (c.type === "fix") return fill(t(key), { a: n(c.point) });
    if (c.type === "symmetric") return fill(t(key), { a: n(c.a), b: n(c.b), c: n(c.axis) });
    if ("point" in c) return fill(t(key), { a: n(c.point), b: n(c.curve) });
    return fill(t(key), { a: n(c.a), b: "b" in c ? n(c.b) : "" });
  }
  const d = sketch.dimensions.find((k) => k.id === id);
  if (!d) return id;
  const v = d.type === "angle" ? `${d.value}°` : d.type === "radius" || d.type === "diameter" ? `${decodeLen(d.value)}` : `${decodeLen(d.value)} ${unitLabel()}`;
  const single = !d.b;
  const key: Record<string, TKey> = {
    distance: single ? "sk.dg.d.length" : "sk.dg.d.distance",
    horizontalDistance: single ? "sk.dg.d.hLength" : "sk.dg.d.hDistance",
    verticalDistance: single ? "sk.dg.d.vLength" : "sk.dg.d.vDistance",
    radius: "sk.dg.d.radius",
    diameter: "sk.dg.d.diameter",
    angle: "sk.dg.d.angle",
  };
  return fill(t(key[d.type]!), { v, a: n(d.a), b: n(d.b) });
}
