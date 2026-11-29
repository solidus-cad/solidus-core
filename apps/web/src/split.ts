/**
 * Split view: the 3D area divided into 2 to 4 cells, each showing an open part or assembly.
 * The active cell holds the real viewport (editing, ribbon, tree follow it); the others are previews
 * (orbit, zoom): a click makes them active. Only the layout is remembered (`cad.splitLayout`).
 */
import { createEffect, createRoot, createSignal, untrack } from "solid-js";
import type { CameraState, Viewer } from "@solidus-cad/viewer";
import { getViewer } from "./store.ts";
import { activate, onActivate, setPreviewDocs, ws } from "./workspace.ts";

export type SplitLayout = "single" | "2v" | "2h" | "3" | "4";
export const LAYOUTS: SplitLayout[] = ["single", "2v", "2h", "3", "4"];

const KEY = "cad.splitLayout";

export const cellCount = (l: SplitLayout): number => (l === "single" ? 1 : l === "3" ? 3 : l === "4" ? 4 : 2);

function readLayout(): SplitLayout {
  try {
    const v = localStorage.getItem(KEY) as SplitLayout | null;
    return v && LAYOUTS.includes(v) ? v : "single";
  } catch {
    return "single";
  }
}

const [layout, setLayoutSignal] = createSignal<SplitLayout>(readLayout());
/** Document shown by each cell (null: none chosen). */
const [cells, setCells] = createSignal<(string | null)[]>([]);
/** Cell holding the real viewport. */
const [activeCell, setActiveCell] = createSignal(0);
export { activeCell, cells, layout };

/** Documents a cell can show. */
export const viewable = () => ws.entries.filter((e) => !e.background && (e.kind === "part" || e.kind === "assembly"));
const isViewable = (id: string | null | undefined) => !!id && viewable().some((e) => e.id === id);

/** Viewers of the preview cells, and the camera to give back to a cell when it becomes a preview again. */
const previews = new Map<number, Viewer>();
const cameras = new Map<number, CameraState>();

export function registerPreview(i: number, v: Viewer | null): void {
  if (v) previews.set(i, v);
  else previews.delete(i);
}

/** Camera kept for this cell (taken once). */
export function takeCellCamera(i: number): CameraState | undefined {
  const c = cameras.get(i);
  cameras.delete(i);
  return c;
}

/** Fills `n` cells: the active document in the active cell, the others kept, then the next open documents. */
function fill(n: number, current: (string | null)[], active: number): (string | null)[] {
  const out = Array.from({ length: n }, (_, i) => (isViewable(current[i]) ? current[i]! : null));
  const id = ws.activeId;
  if (isViewable(id)) {
    const at = out.indexOf(id);
    if (at >= 0 && at !== active) out[at] = null;
    out[active] = id;
  }
  const free = viewable()
    .map((e) => e.id)
    .filter((x) => !out.includes(x));
  for (let i = 0; i < n; i++) if (!out[i]) out[i] = free.shift() ?? null;
  return out;
}

export function setLayout(l: SplitLayout): void {
  const n = cellCount(l);
  const active = Math.min(activeCell(), n - 1);
  cameras.clear();
  setActiveCell(active);
  setCells(fill(n, cells(), active));
  setLayoutSignal(l);
  // Cells resized: each view is reframed once the grid is laid out.
  setTimeout(() => {
    getViewer()?.fit();
    for (const v of previews.values()) v.fit();
  }, 60);
  try {
    if (l === "single") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, l);
  } catch {
    /* storage unavailable */
  }
}

/** Click in a preview cell: it becomes the active one (its document is activated, its camera kept). */
export function focusCell(i: number): void {
  const id = cells()[i];
  if (i === activeCell() || !id) return;
  activate(id);
}

/** Document chosen for a cell; already shown in another cell: the two cells swap. */
export function assignCell(i: number, id: string): void {
  const list = [...cells()];
  const j = list.indexOf(id);
  if (j === i) return;
  if (j >= 0) list[j] = list[i] ?? null;
  list[i] = id;
  // The active document moves: the real viewport follows it.
  if (j === activeCell()) {
    cameras.delete(i);
    setActiveCell(i);
  } else if (i === activeCell()) {
    setCells(list);
    return activate(id);
  }
  setCells(list);
}

createRoot(() => {
  setCells(fill(cellCount(layout()), [], 0));
  setPreviewDocs(() => (layout() === "single" ? [] : cells().filter((_, i) => i !== activeCell())));

  // Document change (tab, cell click, closing): the active cell is the one showing the target, otherwise the target
  // replaces the document of the active cell. Each camera follows its document.
  onActivate((_from, to) => {
    if (layout() === "single" || !isViewable(to)) return;
    const main = getViewer();
    const list = [...cells()];
    const j = list.indexOf(to);
    const here = activeCell();
    if (j === here) return;
    // Document not shown yet: an empty cell takes it, otherwise it replaces that of the active cell.
    if (j < 0) {
      const k = list.indexOf(null);
      if (k < 0) {
        list[here] = to;
        return void setCells(list);
      }
      list[k] = to;
      setCells(list);
      const mine = main?.cameraState();
      if (mine && list[here]) cameras.set(here, mine);
      return void setActiveCell(k);
    }
    const next = previews.get(j)?.cameraState();
    const mine = main?.cameraState();
    if (mine) cameras.set(here, mine);
    setActiveCell(j);
    return () => {
      if (next) getViewer()?.setCameraState(next);
    };
  });

  // Safety: the active cell always names the active document (one opened before its tab existed, for example).
  createEffect(() => {
    const id = ws.activeId;
    if (layout() === "single" || !isViewable(id)) return;
    untrack(() => {
      const list = [...cells()];
      const here = activeCell();
      if (list[here] === id) return;
      const j = list.indexOf(id);
      if (j >= 0) return void setActiveCell(j);
      list[here] = id;
      setCells(list);
    });
  });

  // Closed documents: their cells are emptied.
  createEffect(() => {
    void ws.entries.length;
    untrack(() => {
      const list = cells();
      if (list.some((id) => id && !isViewable(id))) setCells(list.map((id) => (isViewable(id) ? id : null)));
    });
  });
});
