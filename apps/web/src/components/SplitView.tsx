import { createEffect, createRoot, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { fluidMotion } from "../fluid.ts";
import { faceColorsOf, hideBodies, Viewer } from "@solidus-cad/viewer";
import { t } from "../i18n.ts";
import { theme } from "../theme.ts";
import { onPartRecomputed, state } from "../store.ts";
import { activeKind, meshOf, notePartMesh, partDoc, partFaceColors, previewAssemblyItems, ws } from "../workspace.ts";
import { activeCell, assignCell, cellCount, cells, focusCell, layout, LAYOUTS, registerPreview, setLayout, takeCellCamera, viewable, type SplitLayout } from "../split.ts";
import { openContextMenu } from "./ContextMenu.tsx";
import { Viewport } from "./Viewport.tsx";

/** Cell areas of each layout (CSS grid). */
const AREAS: Record<SplitLayout, string> = {
  single: '"c0"',
  "2v": '"c0 c1"',
  "2h": '"c0" "c1"',
  "3": '"c0 c1" "c0 c2"',
  "4": '"c0 c1" "c2 c3"',
};

// Active part recomputed: the cells showing it (assemblies) follow, a little later (typing in a field).
const [rev, setRev] = createSignal(0);
createRoot(() => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  onPartRecomputed((r) => {
    if (layout() === "single" || activeKind() !== "part" || state.editing || !state.doc.id) return;
    notePartMesh(state.doc.id, state.doc, r);
    clearTimeout(timer);
    timer = setTimeout(() => setRev((n) => n + 1), 250);
  });
});

/** Cube of the view, top right of each cell: a click there turns the view, it does not activate the cell. */
const CUBE = 136;

/** Menu of the documents a cell can show. */
function pickDocument(e: MouseEvent, i: number): void {
  openContextMenu(
    e,
    viewable().map((d) => ({ label: `${d.kind === "assembly" ? "▣" : "◆"} ${d.name}${cells()[i] === d.id ? " ✓" : ""}`, run: () => assignCell(i, d.id) })),
  );
}

function PreviewCell(props: { index: number }) {
  let el!: HTMLDivElement;
  const [tick, setTick] = createSignal(0);
  const passive = () => layout() !== "single" && activeCell() !== props.index;
  const docId = () => cells()[props.index] ?? null;
  const entry = () => ws.entries.find((e) => e.id === docId());

  onMount(() => {
    const v = new Viewer(el);
    registerPreview(props.index, v);
    createEffect(() => v.setDark(theme() === "dark"));
    createEffect(() => v.setDisplayMode(state.displayMode));
    createEffect(() => v.setGridVisible(state.gridVisible));
    createEffect(() => v.setRealistic(state.realistic));
    createEffect(() => v.setFluidMotion(fluidMotion()));
    // Same preference: levels of detail of the parts small on screen (heavy assemblies).
    createEffect(() => v.setLevelOfDetail(fluidMotion()));
    createEffect(() =>
      v.setViewCubeLabels({ front: t("cube.front"), back: t("cube.back"), top: t("cube.top"), bottom: t("cube.bottom"), left: t("cube.left"), right: t("cube.right") }),
    );
    // Document of the cell (when it is a preview): its mesh or its occurrences; reframed the first time.
    let framed: string | null = null;
    const bump = () => setTick((n) => n + 1);
    createEffect(() => {
      const id = docId();
      const kind = entry()?.kind;
      const on = passive();
      void ws.activeId;
      void rev();
      void tick();
      untrack(() => {
        if (!on || !id || !kind) {
          v.setMesh(null);
          v.setAssembly(null);
          framed = null;
          return;
        }
        let shown = false;
        if (kind === "assembly") {
          v.setMesh(null);
          const items = previewAssemblyItems(id, bump);
          v.setAssembly(items);
          shown = items.length > 0;
        } else {
          const doc = partDoc(id);
          const full = meshOf(id, bump);
          v.setAssembly(null);
          if (doc) {
            v.setColor(doc.appearance.color);
            v.setFinish(doc.appearance.finish ?? null);
            v.setOpacity(doc.appearance.opacity ?? 1);
          }
          // Hidden bodies: left out (face colors computed again on the filtered mesh).
          const hidden = new Set(Object.entries(doc?.bodies ?? {}).flatMap(([b, d]) => (d.hidden ? [b] : [])));
          const mesh = full && hidden.size ? hideBodies(full, hidden) : full;
          v.setMesh(mesh);
          v.setFaceColors(mesh && doc ? (mesh === full ? (partFaceColors(id) ?? []) : faceColorsOf(mesh, doc.appearance, undefined, doc.bodies)) : []);
          shown = !!mesh;
        }
        if (framed === id || !shown) return;
        framed = id;
        // Cell left by the real viewport: it keeps the camera the document had.
        const cam = takeCellCamera(props.index);
        if (cam) v.setCameraState(cam);
        else v.fit();
      });
    });
    onCleanup(() => {
      registerPreview(props.index, null);
      v.dispose();
    });
  });

  // Click without dragging (outside the cube): the cell becomes the active one.
  let down: { x: number; y: number } | null = null;
  const onUp = (e: PointerEvent) => {
    const start = down;
    down = null;
    if (!start || e.button !== 0 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
    const r = el.getBoundingClientRect();
    if (e.clientX > r.right - CUBE && e.clientY < r.top + CUBE) return;
    focusCell(props.index);
  };

  return (
    <div class="split-cell preview" classList={{ hidden: !passive() }} style={{ "grid-area": `c${props.index}` }}>
      <div class="viewport">
        <div class="canvas-host" ref={el} onPointerDown={(e) => (down = { x: e.clientX, y: e.clientY })} onPointerUp={onUp} />
        <Show
          when={entry()}
          fallback={
            <button class="split-empty" onClick={(e) => pickDocument(e, props.index)}>
              {t("split.pick")}
            </button>
          }
        >
          {(d) => (
            <button class="split-label" title={t("split.pick")} onClick={(e) => pickDocument(e, props.index)}>
              {d().name} ▾
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}

/** Small drawing of a layout (menu and button). */
function LayoutIcon(props: { layout: SplitLayout }) {
  const rects: Record<SplitLayout, [number, number, number, number][]> = {
    single: [[3, 5, 18, 14]],
    "2v": [
      [3, 5, 8.5, 14],
      [12.5, 5, 8.5, 14],
    ],
    "2h": [
      [3, 5, 18, 6.5],
      [3, 12.5, 18, 6.5],
    ],
    "3": [
      [3, 5, 8.5, 14],
      [12.5, 5, 8.5, 6.5],
      [12.5, 12.5, 8.5, 6.5],
    ],
    "4": [
      [3, 5, 8.5, 6.5],
      [12.5, 5, 8.5, 6.5],
      [3, 12.5, 8.5, 6.5],
      [12.5, 12.5, 8.5, 6.5],
    ],
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
      <For each={rects[props.layout]}>{([x, y, w, h]) => <rect x={x} y={y} width={w} height={h} rx="1" />}</For>
    </svg>
  );
}

/** Button top right of the 3D view (left of the cube): layout of the cells. */
function LayoutPicker() {
  const open = (e: MouseEvent) =>
    openContextMenu(
      e,
      LAYOUTS.map((l) => ({ label: `${t(`split.${l}`)}${layout() === l ? " ✓" : ""}`, run: () => setLayout(l) })),
    );
  return (
    <button class="layout-picker" title={t("split.layout")} aria-haspopup="menu" onClick={open}>
      <LayoutIcon layout={layout()} />
    </button>
  );
}

/** 3D area: the viewport alone, or split into 2 to 4 cells (the viewport in the active one, previews elsewhere). */
export function SplitView() {
  const indices = () => Array.from({ length: cellCount(layout()) }, (_, i) => i);
  return (
    <div class="split-grid" classList={{ split: layout() !== "single" }} style={{ "grid-template-areas": AREAS[layout()] }}>
      {/* A single viewport, never unmounted: only its grid area changes. */}
      <div class="split-cell active" style={{ "grid-area": `c${layout() === "single" ? 0 : activeCell()}` }}>
        <Viewport />
        <LayoutPicker />
      </div>
      <For each={indices().slice(layout() === "single" ? 1 : 0)}>{(i) => <PreviewCell index={i} />}</For>
    </div>
  );
}
