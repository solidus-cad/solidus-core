import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { canSignIn, contributions, libraryAccess, requestSignIn } from "../host.ts";
import { t } from "../i18n.ts";
import { getViewer, setMessage, state } from "../store.ts";
import { setDocLockSource } from "../edition.ts";
import { activate, activeKind, ws } from "../workspace.ts";
import { Viewport } from "../components/Viewport.tsx";
import { ContextMenu } from "../components/ContextMenu.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { FilesUi } from "../docfiles/FilesUi.tsx";
import { commentsRequest, setCommentsRequest, setPinning } from "../comments3d.ts";
import { closeMeasure } from "../measure.ts";
import { resetViewerVisibility, ViewerTree } from "./ViewerTree.tsx";
import { ViewerComments } from "./ViewerComments.tsx";
import { ViewerMeasure } from "./ViewerMeasure.tsx";
import { ViewerDrawings } from "./ViewerDrawings.tsx";
import { openViewerTab, viewerTab } from "./tabs.ts";
import { inCapacitor, viewerMode } from "./mode.ts";
import { InstallBanner } from "./InstallBanner.tsx";
import "./viewer.css";

/**
 * Layout of the viewer mode (viewer/mode.ts): full-screen 3D view (or drawing sheet), a top bar with the document
 * shown, and a bottom bar whose tabs open a sheet over the lower part of the view: tree, comments, measure, drawings,
 * and the tabs of the modules (Motion, Projects). Nothing in it edits a document.
 */

interface Tab {
  id: string;
  order: number;
  icon: string;
  label: () => string;
  when: () => boolean;
  component: Component;
}

const ICONS = {
  tree: '<path d="M5 5h6M5 12h6M5 19h6M9 5v14"/><rect x="13" y="3" width="7" height="4" rx="1"/><rect x="13" y="10" width="7" height="4" rx="1"/><rect x="13" y="17" width="7" height="4" rx="1"/>',
  comments: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  measure: '<path d="M3 17 17 3l4 4L7 21z"/><path d="m7 13 2 2M10 10l2 2M13 7l2 2"/>',
  drawings: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><rect x="9" y="9" width="6" height="6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

const modelShown = () => activeKind() === "part" || activeKind() === "assembly";

// Every document is read-only in the viewer mode: the edit commands left reachable are refused with this reason.
if (viewerMode())
  setDocLockSource(
    () => t("vw.readOnly"),
    (reason) => setMessage(reason),
  );

const BUILTIN: Tab[] = [
  { id: "tree", order: 10, icon: ICONS.tree, label: () => t("vw.tree"), when: modelShown, component: ViewerTree },
  { id: "comments", order: 20, icon: ICONS.comments, label: () => t("vw.comments"), when: modelShown, component: ViewerComments },
  { id: "measure", order: 30, icon: ICONS.measure, label: () => t("vw.measure"), when: modelShown, component: ViewerMeasure },
  { id: "drawings", order: 50, icon: ICONS.drawings, label: () => t("vw.drawings"), when: () => ws.entries.some((e) => e.kind === "drawing"), component: ViewerDrawings },
];

const openTab = viewerTab;
const setOpenTab = openViewerTab;

/** Nothing opened yet: the blank part the application starts with. */
const empty = () => activeKind() === "part" && !state.doc.features.length && ws.entries.filter((e) => !e.background).length <= 1;

const Icon = (p: { svg: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" innerHTML={p.svg} />;

export function ViewerApp() {
  const tabs = createMemo(() =>
    [...BUILTIN, ...contributions("viewerTabs").map((c) => ({ ...c, order: c.order ?? 100 }))].sort((a, b) => a.order - b.order),
  );
  const shownTabs = () => tabs().filter((x) => x.when());
  const current = () => shownTabs().find((x) => x.id === openTab());
  // A tab that no longer applies (drawing shown: no tree) closes.
  createEffect(() => {
    if (openTab() && !current()) setOpenTab(null);
  });
  // Another document shown: the visibility chosen in the tree was for the previous one.
  createEffect(on(() => ws.activeId, () => resetViewerVisibility(), { defer: true }));
  // Leaving the Measure tab ends the measurement.
  createEffect(on(openTab, (id, prev) => prev === "measure" && id !== "measure" && closeMeasure(), { defer: true }));
  // Pin placed on the model (comments3d.ts), or pin tapped: the Comments tab opens.
  createEffect(() => {
    if (!commentsRequest()) return;
    setOpenTab("comments");
  });
  onCleanup(() => setCommentsRequest(null));

  const centerView = createMemo(() =>
    contributions("centerViews")
      .filter((c) => c.when())
      .reduce<{ component: Component; priority?: number } | undefined>((best, c) => (!best || (c.priority ?? 0) > (best.priority ?? 0) ? c : best), undefined),
  );
  const docs = () => ws.entries.filter((e) => !e.background || e.id === ws.activeId);

  // Messages of the application (opening, errors, comment sent…): a toast for a few seconds.
  const [toast, setToast] = createSignal("");
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      () => state.message,
      (m) => {
        clearTimeout(toastTimer);
        setToast(m ?? "");
        if (m) toastTimer = setTimeout(() => setToast(""), 4000);
      },
      { defer: true },
    ),
  );

  const toggle = (id: string) => {
    setPinning(null);
    setOpenTab(openTab() === id ? null : id);
  };

  return (
    <div class="app viewer-app" classList={{ "vw-sheet-open": !!current(), "vw-empty": empty() }}>
      <header class="vw-top">
        <span class="vw-brand">cadycam</span>
        <Show when={!empty()}>
          <select class="vw-doc" aria-label={t("vw.document")} value={ws.activeId} onChange={(e) => activate(e.currentTarget.value)}>
            <For each={docs()}>{(d) => <option value={d.id}>{d.name}</option>}</For>
          </select>
          <Show when={modelShown()}>
            <button class="vw-icon-btn" title={t("vw.fit")} aria-label={t("vw.fit")} onClick={() => getViewer()?.fit()}>
              <Icon svg={ICONS.fit} />
            </button>
          </Show>
        </Show>
      </header>
      <main class="vw-stage">
        <div class="center vw-center" classList={{ hidden: !!centerView() }}>
          <Viewport />
        </div>
        <Show when={centerView()}>{(c) => <Dynamic component={c().component} />}</Show>
        <Show when={empty()}>
          <div class="vw-landing">
            <div class="vw-landing-logo">cadycam</div>
            <p>{t("vw.landing")}</p>
            <Show when={canSignIn() && !libraryAccess()?.accessToken()}>
              <button class="btn primary vw-big" onClick={() => requestSignIn()}>
                {t("vw.signIn")}
              </button>
            </Show>
            <Show when={shownTabs().some((x) => x.id === "projects")}>
              <button class="btn vw-big" classList={{ primary: !canSignIn() || !!libraryAccess()?.accessToken() }} onClick={() => setOpenTab("projects")}>
                {t("vw.myProjects")}
              </button>
            </Show>
          </div>
        </Show>
      </main>
      <Show when={current()}>
        {(tab) => (
          <section class="vw-sheet" role="dialog" aria-label={tab().label()}>
            <div class="vw-sheet-head">
              <span class="vw-sheet-title">{tab().label()}</span>
              <button class="vw-icon-btn" title={t("vw.close")} aria-label={t("vw.close")} onClick={() => setOpenTab(null)}>
                <Icon svg={ICONS.close} />
              </button>
            </div>
            <div class="vw-sheet-body">
              <Dynamic component={tab().component} />
            </div>
          </section>
        )}
      </Show>
      <InstallBanner capacitor={inCapacitor()} />
      <Show when={toast()}>
        <div class="vw-toast" role="status">
          {toast()}
        </div>
      </Show>
      <nav class="vw-bar" aria-label={t("vw.tabs")}>
        <For each={shownTabs()}>
          {(tab) => (
            <button class="vw-tab" classList={{ active: openTab() === tab.id }} aria-pressed={openTab() === tab.id} data-tab={tab.id} onClick={() => toggle(tab.id)}>
              <Icon svg={tab.icon} />
              <span>{tab.label()}</span>
            </button>
          )}
        </For>
      </nav>
      <ContextMenu />
      <Dialog />
      <FilesUi />
      <For each={contributions("dialogs")}>{(d) => <Dynamic component={d.component} />}</For>
    </div>
  );
}

