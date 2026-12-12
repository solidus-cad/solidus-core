import { createSignal } from "solid-js";
import type { MeshPayload } from "@solidus-cad/sdk";
import type { AsmItem } from "@solidus-cad/viewer";
import { getViewer } from "../store.ts";
import { setExplode, ws } from "../workspace.ts";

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

/** Animates the displayed distance toward `to` (300 ms), then calls `done`. */
function animate(to: number, done?: () => void): void {
  cancelAnimationFrame(frame);
  const from = shown;
  const t0 = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / 300);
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
  // First opening: offsets computed once to know the size of the assembly, travel = its half-size.
  if (distance() <= 0) {
    setExplode(apply);
    setDistanceRaw(Math.round(reach()));
  }
  animate(distance());
}

export function setExplodeDistance(d: number): void {
  if (!Number.isFinite(d)) return;
  setDistanceRaw(Math.max(0, d));
  if (!isExploded()) return;
  cancelAnimationFrame(frame);
  shown = distance();
  setExplode(apply);
}

export function setExplodeTrails(on: boolean): void {
  setTrailsRaw(on);
  localStorage.setItem("cad.explode.trails", on ? "1" : "0");
  if (isExploded()) setExplode(apply);
}

export function setExplodeAxis(a: ExplodeAxis): void {
  setAxisRaw(a);
  if (isExploded()) setExplode(apply);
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
