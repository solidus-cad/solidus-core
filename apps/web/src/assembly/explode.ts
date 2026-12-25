import { createSignal } from "solid-js";
import { newId, type ExplodedView, type ExplodeStep, type MeshPayload } from "@solidus-cad/sdk";
import type { AsmItem } from "@solidus-cad/viewer";
import { explodedMatrices, explodeView, type ExplodePart } from "@solidus-cad/assembly";
import { t } from "../i18n.ts";
import { getViewer } from "../store.ts";
import { assemblyDoc, commitAsm, flattenAssembly, meshOf, setExplode, ws } from "../workspace.ts";

/**
 * Exploded view of the active assembly: each part moves away from the center of the assembly (or from the fixed
 * part), along the line from that center to its own center (radial) or along one axis. Display only: the document,
 * the mates and the positions are not modified. `distance` is the travel of the farthest part (mm), the others move
 * in proportion, so the order of the parts is kept.
 */

export type ExplodeAxis = "radial" | "x" | "y" | "z";

const [exploded, setExploded] = createSignal<string | null>(null);
const [distance, setDistanceRaw] = createSignal(0);
const [axis, setAxisRaw] = createSignal<ExplodeAxis>("radial");
/** Trail lines (assembled position → exploded position), remembered between sessions. */
const [trails, setTrailsRaw] = createSignal(localStorage.getItem("cad.explode.trails") !== "0");
/** Half-size of the assembly seen at the last display (mm), for the range of the slider. */
const [reach, setReach] = createSignal(100);

/** Named exploded view shown (`AssemblyDocument.explodedViews`); null: the one-click exploded view. */
const [viewId, setViewIdRaw] = createSignal<string | null>(null);
/** Step played (1-based) while a named view is animated, for the panel. */
const [playing, setPlaying] = createSignal(0);

export { viewId as explodeViewId, playing as explodePlayingStep };
export const explodeTrailsShown = (): boolean => (currentView() ? currentView()!.trails !== false : trails());
export { trails as explodeTrails, axis as explodeAxis, distance as explodeDistance, reach as explodeReach };

/** True if the exploded view is shown for the active assembly. */
export const isExploded = (): boolean => !!exploded() && exploded() === ws.activeId;

/** Distance displayed (animated toward `distance` when the view is opened or closed). */
let shown = 0;
let frame = 0;

const centers = new WeakMap<MeshPayload, [number, number, number]>();

/** Center of the bounding box of a mesh, in the frame of its part. */
function meshCenter(m: MeshPayload): [number, number, number] {
  let c = centers.get(m);
  if (c) return c;
  const p = m.positions;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k]!;
      if (v < lo[k]!) lo[k] = v;
      if (v > hi[k]!) hi[k] = v;
    }
  }
  c = Number.isFinite(lo[0]) ? [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2] : [0, 0, 0];
  centers.set(m, c);
  return c;
}

/** Point of the part frame placed by a column-major 4×4 matrix. */
const place = (m: number[], [x, y, z]: [number, number, number]): [number, number, number] => [
  m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
  m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
  m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
];

/** Offsets of the parts (by key) for a travel `d` of the farthest one. */
export function explodeOffsets(items: AsmItem[], d: number, ax: ExplodeAxis, fixed: (key: string) => boolean): Map<string, [number, number, number]> {
  const parts = items.filter((i) => i.mesh && !i.hidden).map((i) => ({ key: i.key, c: place(i.matrix, meshCenter(i.mesh!)) }));
  const out = new Map<string, [number, number, number]>();
  if (parts.length < 2) return out;
  // Origin: center of the fixed parts if any (they stay in place), otherwise center of the box of the part centers.
  const base = parts.filter((p) => fixed(p.key));
  const from = base.length ? base : parts;
  const lo = [0, 1, 2].map((k) => Math.min(...from.map((p) => p.c[k]!)));
  const hi = [0, 1, 2].map((k) => Math.max(...from.map((p) => p.c[k]!)));
  const o = [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2);
  const keep = ax === "radial" ? [1, 1, 1] : [ax === "x" ? 1 : 0, ax === "y" ? 1 : 0, ax === "z" ? 1 : 0];
  const dirs = parts.map((p) => ({ key: p.key, v: [0, 1, 2].map((k) => (p.c[k]! - o[k]!) * keep[k]!) as [number, number, number] }));
  const far = Math.max(...dirs.map((x) => Math.hypot(...x.v)));
  setReach(Math.max(1, Math.max(...[0, 1, 2].map((k) => Math.max(...parts.map((p) => p.c[k]!)) - Math.min(...parts.map((p) => p.c[k]!)))) / 2));
  if (far < 1e-6) return out;
  for (const x of dirs) {
    if (fixed(x.key)) continue;
    const k = d / far;
    out.set(x.key, [x.v[0] * k, x.v[1] * k, x.v[2] * k]);
  }
  return out;
}

const isFixedKey = (key: string): boolean => !!ws.asm?.components.find((c) => c.id === key.split("/")[0])?.fixed;

function apply(items: AsmItem[]): boolean {
  if (exploded() !== ws.activeId) {
    getViewer()?.setTrailLines([]);
    return false;
  }
  const named = currentView();
  if (named) return applyNamed(items, named);
  const offs = explodeOffsets(items, shown, axis(), isFixedKey);
  const segs: [[number, number, number], [number, number, number]][] = [];
  for (const it of items) {
    const o = offs.get(it.key);
    if (!o) continue;
    // Trail: from the center of the part in place to its center once moved.
    if (trails() && it.mesh && Math.hypot(...o) > 1e-3) {
      const a = place(it.matrix, meshCenter(it.mesh));
      segs.push([a, [a[0] + o[0], a[1] + o[1], a[2] + o[2]]]);
    }
    it.matrix = [...it.matrix];
    it.matrix[12]! += o[0];
    it.matrix[13]! += o[1];
    it.matrix[14]! += o[2];
  }
  // Dashes in proportion to the assembly, so they read the same on a watch and on a machine frame.
  getViewer()?.setTrailLines(segs, Math.max(0.5, reach() / 40));
  return true;
}

/** Named view shown, if it still exists in the active assembly. */
function currentView(): ExplodedView | null {
  const id = viewId();
  return (id && ws.asm?.explodedViews?.find((v) => v.id === id)) || null;
}

/** Parts displayed with their center (assembly frame), for the steps. */
function displayedParts(items: AsmItem[]): ExplodePart[] {
  return items.filter((i) => i.mesh && !i.hidden).map((i) => ({ key: i.key, center: place(i.matrix, meshCenter(i.mesh!)) }));
}

/** Named view: steps played up to `shown` (0 … number of steps). */
function applyNamed(items: AsmItem[], view: ExplodedView): boolean {
  const parts = displayedParts(items);
  if (parts.length) {
    const lo = [0, 1, 2].map((k) => Math.min(...parts.map((p) => p.center[k]!)));
    const hi = [0, 1, 2].map((k) => Math.max(...parts.map((p) => p.center[k]!)));
    setReach(Math.max(1, Math.max(...[0, 1, 2].map((k) => hi[k]! - lo[k]!)) / 2));
  }
  const r = explodeView(view, parts, shown);
  const segs: [[number, number, number], [number, number, number]][] = [];
  if (view.trails !== false) for (const path of r.trails.values()) for (let i = 1; i < path.length; i++) segs.push([path[i - 1]!, path[i]!]);
  for (const it of items) {
    const o = r.offsets.get(it.key);
    if (!o) continue;
    it.matrix = [...it.matrix];
    it.matrix[12]! += o[0];
    it.matrix[13]! += o[1];
    it.matrix[14]! += o[2];
  }
  getViewer()?.setTrailLines(segs, Math.max(0.5, reach() / 40));
  return true;
}

/** Animates the displayed distance toward `to` (`ms` milliseconds, 300 by default), then calls `done`. */
function animate(to: number, done?: () => void, ms = 300): void {
  cancelAnimationFrame(frame);
  const from = shown;
  const t0 = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / ms);
    shown = from + (to - from) * (1 - (1 - k) ** 3);
    setExplode(apply);
    if (k < 1) frame = requestAnimationFrame(step);
    else done?.();
  };
  frame = requestAnimationFrame(step);
}

/** Opens or closes the exploded view of the active assembly. */
export function toggleExplode(): void {
  if (isExploded()) {
    animate(0, () => {
      setExploded(null);
      setExplode(null);
      getViewer()?.setTrailLines([]);
    });
    return;
  }
  if (!ws.asm || !ws.activeId) return;
  setExploded(ws.activeId);
  shown = 0;
  const named = currentView();
  if (named) {
    animate(named.steps.length);
    return;
  }
  // First opening: offsets computed once to know the size of the assembly, travel = its half-size.
  if (distance() <= 0) {
    setExplode(apply);
    setDistanceRaw(Math.round(reach()));
  }
  animate(distance());
}

export function setExplodeDistance(d: number): void {
  if (!Number.isFinite(d) || currentView()) return;
  setDistanceRaw(Math.max(0, d));
  if (!isExploded()) return;
  cancelAnimationFrame(frame);
  shown = distance();
  setExplode(apply);
}

export function setExplodeTrails(on: boolean): void {
  const named = currentView();
  if (named) {
    editView((v) => {
      if (on) delete v.trails;
      else v.trails = false;
    });
    return;
  }
  setTrailsRaw(on);
  localStorage.setItem("cad.explode.trails", on ? "1" : "0");
  if (isExploded()) setExplode(apply);
}

export function setExplodeAxis(a: ExplodeAxis): void {
  setAxisRaw(a);
  if (isExploded()) setExplode(apply);
}

/**
 * Exploded view of the active assembly shown at a fraction (0 … 1) of its travel, without animation (films of the
 * studio, posed frame by frame): 0 closes it. Named view shown: fraction of its steps.
 */
export function setExplodeFraction(f: number): void {
  if (!ws.asm || !ws.activeId) return;
  cancelAnimationFrame(frame);
  if (f <= 0) return resetExplode();
  if (exploded() !== ws.activeId) {
    setExploded(ws.activeId);
    shown = 0;
    if (!currentView() && distance() <= 0) {
      setExplode(apply);
      setDistanceRaw(Math.round(reach()));
    }
  }
  const named = currentView();
  shown = Math.min(1, f) * (named ? named.steps.length : distance());
  setExplode(apply);
}

/** Fraction of the travel shown (0: closed). */
export function explodeFraction(): number {
  if (!isExploded()) return 0;
  const named = currentView();
  const full = named ? named.steps.length : distance();
  return full > 0 ? Math.min(1, shown / full) : 0;
}

/** Closes the exploded view without animation (document changed, workbench left). */
export function resetExplode(): void {
  if (!exploded()) return;
  cancelAnimationFrame(frame);
  shown = 0;
  setExploded(null);
  setExplode(null);
  getViewer()?.setTrailLines([]);
}

// --- Named exploded views (steps) ----------------------------------------------------------

/** Shows a named view (null: the one-click exploded view), fully exploded if the exploded view is open. */
export function selectExplodeView(id: string | null): void {
  setViewIdRaw(id);
  if (!isExploded()) return;
  cancelAnimationFrame(frame);
  const v = currentView();
  shown = v ? v.steps.length : distance();
  setExplode(apply);
}

/** Changes the named view shown, in one undoable step (display refreshed by the commit). */
function editView(mutate: (v: ExplodedView) => void): void {
  const id = viewId();
  if (!id) return;
  commitAsm((a) => {
    const v = a.explodedViews?.find((x) => x.id === id);
    if (v) mutate(v);
  });
  const v = currentView();
  if (v && isExploded()) {
    // Steps edited: shown fully exploded.
    cancelAnimationFrame(frame);
    shown = v.steps.length;
    setExplode(apply);
  }
}

/** New named exploded view (empty), shown and open. */
export function newExplodeView(): void {
  if (!ws.asm) return;
  const n = (ws.asm.explodedViews?.length ?? 0) + 1;
  const view: ExplodedView = { id: newId(), name: `${t("asm.explode.viewName")} ${n}`, steps: [] };
  commitAsm((a) => {
    (a.explodedViews ??= []).push(view);
  });
  setViewIdRaw(view.id);
  if (!isExploded()) {
    setExploded(ws.activeId);
    shown = 0;
  }
  setExplode(apply);
}

export function renameExplodeView(name: string): void {
  const n = name.trim();
  if (n) editView((v) => (v.name = n));
}

/** Deletes the named view shown; back to the one-click exploded view. */
export function deleteExplodeView(): void {
  const id = viewId();
  if (!id) return;
  commitAsm((a) => {
    a.explodedViews = a.explodedViews?.filter((v) => v.id !== id);
    if (!a.explodedViews?.length) delete a.explodedViews;
  });
  selectExplodeView(null);
}

/** Selected occurrences (paths), for a new step. */
const selectedPaths = (): string[] => [...ws.selection];

/** Adds a step moving the selected occurrences (default: along +Z, half the size of the assembly). */
export function addExplodeStep(): boolean {
  const comps = selectedPaths();
  if (!comps.length || !viewId()) return false;
  const step: ExplodeStep = { id: newId(), components: comps, direction: [0, 0, 1], distance: Math.max(10, Math.round(reach())) };
  editView((v) => v.steps.push(step));
  return true;
}

export function updateExplodeStep(id: string, patch: Partial<Omit<ExplodeStep, "id">>): void {
  editView((v) => {
    const s = v.steps.find((x) => x.id === id);
    if (s) Object.assign(s, patch);
  });
}

/** Step occurrences replaced by the selection. */
export function setStepFromSelection(id: string): void {
  const comps = selectedPaths();
  if (comps.length) updateExplodeStep(id, { components: comps });
}

export function removeExplodeStep(id: string): void {
  editView((v) => (v.steps = v.steps.filter((s) => s.id !== id)));
}

/** Moves a step up (-1) or down (+1) in the order. */
export function moveExplodeStep(id: string, delta: number): void {
  editView((v) => {
    const i = v.steps.findIndex((s) => s.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= v.steps.length) return;
    const [s] = v.steps.splice(i, 1);
    v.steps.splice(j, 0, s!);
  });
}

/** Occurrences of a step that still exist in the assembly (paths). */
export const stepExists = (path: string): boolean => !!ws.asm?.components.some((c) => c.id === path.split("/")[0]);

/**
 * Plays the steps of a named view one after the other (`reverse`: from exploded to assembled, the assembly order).
 * Usable from the Motion workbench. Resolves when done.
 */
export function playExplodeView(id = viewId(), reverse = false): Promise<void> {
  const v = id ? ws.asm?.explodedViews?.find((x) => x.id === id) : undefined;
  if (!v || !ws.activeId) return Promise.resolve();
  setViewIdRaw(v.id);
  setExploded(ws.activeId);
  const n = v.steps.length;
  shown = reverse ? n : 0;
  setExplode(apply);
  return new Promise((resolve) => {
    let i = 0;
    const next = () => {
      if (i >= n || viewId() !== v.id || !isExploded()) {
        setPlaying(0);
        // Played back to the assembled state: the exploded view is closed.
        if (reverse && i >= n) resetExplode();
        resolve();
        return;
      }
      const target = reverse ? n - i - 1 : i + 1;
      setPlaying(reverse ? n - i : i + 1);
      i++;
      animate(target, next, 600);
    };
    next();
  });
}

/**
 * Parts of an assembly placed as in its named exploded view `viewId` (all steps played), for the views of a drawing:
 * same result as `flattenAssembly`, with the exploded offsets in the matrices. Parts whose mesh is not computed yet
 * use their origin as center (radial steps only depend on it).
 */
export function flattenExploded(asmId: string, viewId: string | undefined): ReturnType<typeof flattenAssembly> {
  const flat = flattenAssembly(asmId);
  const r = explodedOf(asmId, viewId, flat);
  return flat && r ? explodedMatrices(flat, r.offsets) : flat;
}

/** Steps of the named view `viewId` played on the flattened assembly (null: no such view). */
function explodedOf(asmId: string, viewId: string | undefined, flat: ReturnType<typeof flattenAssembly>): ReturnType<typeof explodeView> | null {
  const view = viewId ? assemblyDoc(asmId)?.explodedViews?.find((v) => v.id === viewId) : undefined;
  if (!flat || !view) return null;
  const parts = flat.map((l) => {
    const m = meshOf(l.partId);
    return { key: l.key, center: place(l.matrix, m ? meshCenter(m) : [0, 0, 0]) };
  });
  return explodeView(view, parts);
}

/**
 * Trail lines of the named exploded view `viewId` (assembly frame), by occurrence path: center of the part at the
 * assembled position, then after each step that moves it. Empty if the view hides its trails or does not exist.
 */
export function explodedTrails(asmId: string, viewId: string | undefined): Map<string, [number, number, number][]> {
  const view = viewId ? assemblyDoc(asmId)?.explodedViews?.find((v) => v.id === viewId) : undefined;
  if (!view || view.trails === false) return new Map();
  return explodedOf(asmId, viewId, flattenAssembly(asmId))?.trails ?? new Map();
}

/** Named exploded views of an assembly (id, name), for the choices of the drawing and Motion workbenches. */
export const explodedViewsOf = (asmId: string): { id: string; name: string }[] => (assemblyDoc(asmId)?.explodedViews ?? []).map((v) => ({ id: v.id, name: v.name }));
