import { createEffect, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t, tx, type TKey } from "../i18n.ts";
import { FINISHES, MIN_OPACITY, type CustomProperty, type Finish, type TextProperty } from "@solidus-cad/sdk";
import { clearPartialColors, faceColorOf, setColor, setDocName, setFaceColor, setFeatureColor, setCustomProperties, setFinish, setOpacity, setProperty, state } from "../store.ts";
import { activate, activeKind, canDropInto, closeDocument, draggedDoc, dropInto, setDraggedDoc, partDoc, setOccurrenceColor, setOccurrenceOpacity, ws, type DocEntry } from "../workspace.ts";
import { insertFromFile } from "../files.ts";
import { readOnly } from "../edition.ts";
import { COLOR_SWATCHES } from "./colorPick.ts";
import { contributions, docKind, rightTabRequest } from "../host.ts";
import { TipsPane } from "./TipsPane.tsx";
import { panels } from "./PanelToggle.tsx";

const actIcon = (body: string) =>
  `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;
/** Insert into the active assembly; open the document. */
const INSERT_ICON = actIcon('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M12 8v8M8 12h8"/>');
const OPEN_ICON = actIcon('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>');

const icon = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

const TAB_ICONS: Record<string, string> = {
  "right.tips": icon('<path d="M9 18h6M10 21h4"/><path d="M12 3a6.5 6.5 0 0 0-4 11.6c.7.6 1 1.3 1 2.4h6c0-1.1.3-1.8 1-2.4A6.5 6.5 0 0 0 12 3z"/>'),
  "right.documents": icon('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>'),
  "right.properties": icon('<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>'),
  "right.appearance": icon('<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2-.6-1.2.2-2.5 1.5-2.5H17a4 4 0 0 0 4-4C21 6.5 17 3 12 3z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
};

/** Built-in tabs and their position (`order` of the tabs contributed by modules: library 10, AI 50…). */
const CORE_TABS: [TKey, number][] = [
  ["right.tips", 0],
  ["right.documents", 20],
  ["right.properties", 30],
  ["right.appearance", 40],
];
const tabs = (): { id: string; icon: string; label: () => string; badge?: () => number | null }[] =>
  [
    ...CORE_TABS.map(([k, order]) => ({ id: k as string, icon: TAB_ICONS[k]!, label: () => t(k), order })),
    ...contributions("rightTabs").map((c) => ({ ...c, order: c.order ?? 100 })),
  ].sort((a, b) => a.order - b.order);
type Legend = { tab: string; icon: string; label: () => string; text: () => string };
const CORE_LEGEND: [TKey, TKey][] = [
  ["right.documents", "tip.legend.documents"],
  ["right.properties", "tip.legend.properties"],
  ["right.appearance", "tip.legend.appearance"],
];
const legends = (): Legend[] => [
  ...CORE_LEGEND.map(([k, text]) => ({ tab: k as string, icon: TAB_ICONS[k]!, label: () => t(k), text: () => t(text) })),
  ...contributions("rightTabs")
    .filter((c) => c.legend)
    .map((c) => ({ tab: c.id, icon: c.icon, label: c.label, text: c.legend! })),
];
const moduleTab = (id: string) => contributions("rightTabs").find((c) => c.id === id);
const PROPS: { key: TextProperty; label: TKey }[] = [
  { key: "reference", label: "doc.reference" },
  { key: "designation", label: "doc.designation" },
  { key: "author", label: "doc.author" },
  { key: "revision", label: "doc.revision" },
];

const swatches = COLOR_SWATCHES;

/** Top-level occurrences selected in the assembly (those an occurrence color applies to). */
const colorableOccurrences = () => (ws.asm?.components ?? []).filter((c) => ws.selection.includes(c.id) && !c.skeleton);

/** Features whose faces can have a colour: those producing a body (neither sketch nor plane). */
const NOT_COLORABLE = new Set(["sketch", "sketch3d", "plane", "derive"]);

/** Feature selected in the tree, if it creates faces. */
const coloredFeature = () => {
  const f = state.doc.features.find((x) => x.id === state.activeFeatureId);
  return f && !NOT_COLORABLE.has(f.type) ? f : undefined;
};

/** Swatches, free colour picker and, if applicable, reset to the part colour. */
function ColorChoice(props: { value: string; onPick: (color: string) => void; onReset?: () => void }) {
  return (
    <>
      <div class="swatches">
        <For each={swatches}>
          {(c) => <button class="swatch" classList={{ active: props.value === c }} style={{ background: c }} aria-label={c} onClick={() => props.onPick(c)} />}
        </For>
      </div>
      <input type="color" value={props.value} onChange={(e) => props.onPick(e.currentTarget.value)} />
      <Show when={props.onReset}>
        <button class="link-btn" onClick={() => props.onReset?.()}>
          {t("color.usePart")}
        </button>
      </Show>
    </>
  );
}

/**
 * Opacity in percent: slider by steps of 5 %, and a number field for any value; from 5 % (MIN_OPACITY: hiding is what
 * the visibility is for) to 100 %. Applied when released (one history entry).
 */
function OpacityChoice(props: { value: number; onPick: (opacity: number) => void; onReset?: () => void }) {
  const min = Math.round(MIN_OPACITY * 100);
  const pct = () => Math.round(props.value * 100);
  const pick = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(n)) return;
    props.onPick(Math.min(100, Math.max(min, Math.round(n))) / 100);
  };
  return (
    <>
      <span class="label">{t("right.opacity")}</span>
      <div class="opacity-choice">
        <input type="range" min={min} max={100} step={5} value={pct()} aria-label={t("right.opacity")} data-testid="opacity-range" onChange={(e) => pick(e.currentTarget.value)} />
        <input type="number" min={min} max={100} step={1} value={pct()} aria-label={`${t("right.opacity")} (%)`} data-testid="opacity-value" onChange={(e) => pick(e.currentTarget.value)} />
        <span>%</span>
      </div>
      <Show when={props.onReset}>
        <button class="link-btn" onClick={() => props.onReset?.()}>
          {t("opacity.usePart")}
        </button>
      </Show>
    </>
  );
}

const WIDTHS_KEY = "cad.rightWidths";
function loadWidths(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(WIDTHS_KEY) || "{}") as Record<string, number>;
  } catch {
    return {};
  }
}
function saveWidths(w: Record<string, number>): void {
  try {
    localStorage.setItem(WIDTHS_KEY, JSON.stringify(w));
  } catch {
    // private mode
  }
}

export function RightPanel() {
  const [tab, setTab] = createSignal<string>("right.tips");
  const draw = () => {
    const all = legends();
    return all[Math.floor(Math.random() * all.length)]!;
  };
  // Tab presented by the tips pane: a new one each time the pane opens.
  const [presented, setPresented] = createSignal(draw());
  const tabEls: Partial<Record<string, HTMLElement>> = {};
  const openTab = (k: string) => {
    if (k === "right.tips") setPresented(draw());
    setTab(k);
  };
  // Tab asked by a module (showRightTab).
  createEffect(on(rightTabRequest, (r) => r && moduleTab(r.id) && openTab(r.id), { defer: true }));
  // A drawing is laid out from the other documents (parts, assemblies to drop on the sheet): Documents comes up when one
  // becomes the displayed document; the user may then pick another tab.
  createEffect(on(activeKind, (kind, prev) => {
    if (kind === "drawing" && prev !== "drawing") openTab("right.documents");
  }));
  // The chat and the screenshots need room: panel widened while those tabs are open. The user may widen any tab by its
  // left edge (kept per tab).
  const [widths, setWidths] = createSignal<Record<string, number>>(loadWidths());
  const defaultWidth = () => moduleTab(tab())?.width ?? (tab() === "right.tips" ? "300px" : "250px");
  createEffect(() => {
    const w = widths()[tab()];
    document.documentElement.style.setProperty("--right-w", w ? `${w}px` : defaultWidth());
  });
  const startResize = (e: PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const aside = el.parentElement!;
    const right = aside.getBoundingClientRect().right;
    const rtl = getComputedStyle(aside).direction === "rtl";
    const left = aside.getBoundingClientRect().left;
    const move = (ev: PointerEvent) => {
      const w = Math.round(Math.min(Math.max(rtl ? ev.clientX - left : right - ev.clientX, 220), Math.min(760, window.innerWidth * 0.6)));
      setWidths((all) => ({ ...all, [tab()]: w }));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      saveWidths(widths());
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  const resetWidth = () => {
    setWidths((all) => {
      const { [tab()]: _gone, ...rest } = all;
      saveWidths(rest);
      return rest;
    });
  };
  onCleanup(() => document.documentElement.style.removeProperty("--right-w"));
  const [dropOver, setDropOver] = createSignal<string | null>(null);

  return (
    <aside class="side right" {...panels.right.hover}>
      <div class="side-resize" role="separator" aria-orientation="vertical" title={t("right.resize")} onPointerDown={startResize} onDblClick={resetWidth} />
      <div class="side-tabs" role="tablist">
        <For each={tabs()}>
          {(entry) => {
            const k = entry.id;
            return (
            <button
              ref={(el) => (tabEls[k] = el)}
              role="tab"
              class="icon-tab"
              classList={{ active: tab() === k, presented: tab() === "right.tips" && presented().tab === k }}
              title={entry.label()}
              aria-label={entry.label()}
              onClick={() => openTab(k)}
            >
              <span class="tab-ico" innerHTML={entry.icon} />
              <Show when={entry.badge?.()}>{(n) => <span class="tab-badge">{n()}</span>}</Show>
              <Show when={tab() === k}>
                <span class="tab-label">{entry.label()}</span>
              </Show>
            </button>
            );
          }}
        </For>
      </div>
      <div class="side-body" classList={{ [moduleTab(tab())?.bodyClass ?? "module-tab-body"]: !!moduleTab(tab())?.bodyClass }}>
        <Switch>
          <Match when={tab() === "right.tips"}>
            <TipsPane legend={presented()} anchor={tabEls[presented().tab]!} onOpen={openTab} />
          </Match>
          <Match when={tab() === "right.documents"}>
            <div class="docs-pane">
              {/* What can be done here: insert into the open assembly (files, STEP) and drag documents onto each other. */}
              <Show
                when={activeKind() === "assembly" && !readOnly()}
                fallback={<p class="docs-hint">{t("docs.hintNoAsm")}</p>}
              >
                <button class="btn primary docs-insert" title={t("docs.insertFileTip")} onClick={() => void insertFromFile()}>
                  <span class="docs-insert-ico" innerHTML={INSERT_ICON} />
                  {t("docs.insertFile")}
                </button>
                <p class="docs-hint">{t("docs.hintAsm")}</p>
              </Show>
              <Show when={ws.entries.length} fallback={<p class="docs-hint">{t("docs.empty")}</p>}>
                <For each={docGroups()}>
                  {(g) => (
                    <section class="docs-group">
                      <h4 class="docs-group-title">
                        {t(g.title)} <span class="docs-count">{g.entries.length}</span>
                      </h4>
                      <ul class="doc-list" classList={{ dragging: !!draggedDoc() }}>
                        <For each={g.entries}>{(e) => <DocRow entry={e} dropOver={dropOver()} setDropOver={setDropOver} />}</For>
                      </ul>
                    </section>
                  )}
                </For>
              </Show>
            </div>
          </Match>
          <Match when={tab() === "right.properties"}>
            <Show when={activeKind() === "part"}>
            <label class="field doc-rename">
              <span>{t("prop.name")}</span>
              <input value={state.doc.name} onChange={(e) => setDocName(e.currentTarget.value)} />
            </label>
            <For each={PROPS}>
              {(p) => (
                <label class="field">
                  <span>{t(p.label)}</span>
                  <input value={state.doc.properties?.[p.key] ?? ""} onChange={(e) => setProperty(p.key, e.currentTarget.value.trim())} />
                </label>
              )}
            </For>
            <CustomProperties />
            </Show>
          </Match>
          <Match when={moduleTab(tab())}>{(m) => <Dynamic component={m().component} />}</Match>
          <Match when={tab() === "right.appearance"}>
            <div class="appearance">
              <Show when={activeKind() === "assembly"}>
                <Show when={colorableOccurrences().length > 0} fallback={<p class="appearance-hint">{t("asm.colorHint")}</p>}>
                  <span class="label">{t("asm.colorOf").replace("{n}", String(colorableOccurrences().length))}</span>
                  <ColorChoice
                    value={colorableOccurrences()[0]!.color ?? partDoc(colorableOccurrences()[0]!.partId)?.appearance.color ?? "#8fa8c8"}
                    onPick={(c) => setOccurrenceColor(colorableOccurrences().map((o) => o.id), c)}
                    onReset={colorableOccurrences().some((o) => o.color) ? () => setOccurrenceColor(colorableOccurrences().map((o) => o.id), null) : undefined}
                  />
                  <OpacityChoice
                    value={colorableOccurrences()[0]!.opacity ?? partDoc(colorableOccurrences()[0]!.partId)?.appearance.opacity ?? 1}
                    onPick={(o) => setOccurrenceOpacity(colorableOccurrences().map((c) => c.id), o)}
                    onReset={colorableOccurrences().some((o) => o.opacity != null) ? () => setOccurrenceOpacity(colorableOccurrences().map((o) => o.id), null) : undefined}
                  />
                </Show>
              </Show>
              <Show when={activeKind() === "part"}>
                <span class="label">{t("right.color")}</span>
                <ColorChoice value={state.doc.appearance.color} onPick={setColor} />
                <OpacityChoice value={state.doc.appearance.opacity ?? 1} onPick={setOpacity} />
              </Show>
              <Show when={activeKind() === "part"}>
                <span class="label">{t("right.finish")}</span>
                <select
                  aria-label={t("right.finish")}
                  value={state.doc.appearance.finish ?? ""}
                  onChange={(e) => setFinish((e.currentTarget.value || null) as Finish | null)}
                >
                  <option value="">{t("finish.none")}</option>
                  <For each={FINISHES}>{(f) => <option value={f.id}>{tx(f.label)}</option>}</For>
                </select>
                <Show
                  when={state.selection.length > 0 || coloredFeature()}
                  fallback={<p class="appearance-hint">{t("color.hint")}</p>}
                >
                  <Show when={state.selection.length > 0}>
                    <span class="label">{t("color.selFaces").replace("{n}", String(state.selection.length))}</span>
                    <ColorChoice
                      value={faceColorOf(state.selection[0]!.index) ?? state.doc.appearance.color}
                      onPick={(c) => setFaceColor(state.selection.map((f) => f.index), c)}
                      onReset={state.selection.some((f) => faceColorOf(f.index)) ? () => setFaceColor(state.selection.map((f) => f.index), null) : undefined}
                    />
                  </Show>
                  <Show when={coloredFeature()}>
                    {(f) => (
                      <>
                        <span class="label">{t("color.ofFeature").replace("{name}", f().name)}</span>
                        <ColorChoice
                          value={state.doc.appearance.features?.[f().id] ?? state.doc.appearance.color}
                          onPick={(c) => setFeatureColor(f().id, c)}
                          onReset={state.doc.appearance.features?.[f().id] ? () => setFeatureColor(f().id, null) : undefined}
                        />
                      </>
                    )}
                  </Show>
                </Show>
                <Show when={state.doc.appearance.faces?.length || Object.keys(state.doc.appearance.features ?? {}).length}>
                  <p class="appearance-hint">
                    {t("color.partial")
                      .replace("{faces}", String(state.doc.appearance.faces?.length ?? 0))
                      .replace("{features}", String(Object.keys(state.doc.appearance.features ?? {}).length))}
                  </p>
                  <button class="link-btn" onClick={clearPartialColors}>
                    {t("color.clearAll")}
                  </button>
                </Show>
              </Show>
            </div>
          </Match>
        </Switch>
      </div>
    </aside>
  );
}

/** Characteristics of the part: label / value pairs, editable (filled by the modules that generate the part). */
/** Open documents grouped by kind: assemblies (where parts are dropped), parts, then drawings and module documents. */
function docGroups(): { title: TKey; entries: DocEntry[] }[] {
  const all = ws.entries;
  return [
    { title: "docs.assemblies" as TKey, entries: all.filter((e) => e.kind === "assembly") },
    { title: "docs.parts" as TKey, entries: all.filter((e) => e.kind === "part") },
    { title: "docs.others" as TKey, entries: all.filter((e) => e.kind !== "part" && e.kind !== "assembly") },
  ].filter((g) => g.entries.length);
}

/**
 * One open document: its name is dragged onto an assembly or a drawing (the rows that accept it are outlined while
 * dragging); the buttons insert it into the active assembly, open it, close it.
 */
function DocRow(props: { entry: DocEntry; dropOver: string | null; setDropOver: (id: string | null) => void }) {
  const e = props.entry;
  const accepts = () => {
    const dragged = draggedDoc();
    if (!dragged || dragged === e.id) return false;
    return !!docKind(e.kind)?.acceptsDrop?.(dragged) || canDropInto(dragged, e.id);
  };
  const kindLabel = () => (e.kind === "part" ? t("ws.part") : e.kind === "assembly" ? t("ws.assembly") : (docKind(e.kind)?.label() ?? ""));
  return (
    <li
      classList={{ active: e.id === ws.activeId, "drop-target": props.dropOver === e.id, "drop-ok": accepts() }}
      onDragOver={(ev) => {
        if (!accepts()) return;
        ev.preventDefault();
        ev.dataTransfer!.dropEffect = "copy";
        props.setDropOver(e.id);
      }}
      onDragLeave={() => props.dropOver === e.id && props.setDropOver(null)}
      onDrop={(ev) => {
        ev.preventDefault();
        props.setDropOver(null);
        const id = draggedDoc();
        if (!id) return;
        // On a module document (drawing): it receives the dragged document (a view of it).
        const k = docKind(e.kind);
        if (k?.drop && k.acceptsDrop?.(id)) k.drop(e.id, id);
        else dropInto(id, e.id);
      }}
    >
      {/* The name is only dragged (into an assembly, a drawing...): opening goes through its own button. */}
      <div
        class="doc-entry"
        title={`${kindLabel()} — ${t("ws.dragHint")}`}
        draggable={e.kind === "part" || e.kind === "assembly"}
        onDragStart={(ev) => {
          ev.dataTransfer!.effectAllowed = "copy";
          ev.dataTransfer!.setData("text/plain", e.name);
          setDraggedDoc(e.id);
        }}
        onDragEnd={() => {
          setDraggedDoc(null);
          props.setDropOver(null);
        }}
      >
        <Show when={e.kind === "part" || e.kind === "assembly"}>
          <span class="doc-grip" aria-hidden="true">
            ⠿
          </span>
        </Show>
        <span class="doc-kind">{e.kind === "part" ? "◇" : e.kind === "assembly" ? "⧉" : (docKind(e.kind)?.icon ?? "▭")}</span>
        <span class="doc-name">{e.name}</span>
        <Show when={e.id === ws.activeId}>
          <span class="doc-current">{t("docs.current")}</span>
        </Show>
      </div>
      <Show when={(e.kind === "part" || e.kind === "assembly") && activeKind() === "assembly" && e.id !== ws.activeId}>
        <button
          class="icon-btn doc-act"
          disabled={!canDropInto(e.id, ws.activeId)}
          title={t("ws.insertHere")}
          aria-label={t("ws.insertHere")}
          onClick={() => dropInto(e.id, ws.activeId)}
          innerHTML={INSERT_ICON}
        />
      </Show>
      <button class="icon-btn doc-act" disabled={e.id === ws.activeId} title={t("ws.open")} aria-label={t("ws.open")} onClick={() => activate(e.id)} innerHTML={OPEN_ICON} />
      <button class="icon-btn" title={t("ws.close")} aria-label={t("ws.close")} onClick={() => void closeDocument(e.id)}>
        ×
      </button>
    </li>
  );
}

function CustomProperties() {
  const rows = (): CustomProperty[] => state.doc.properties?.custom ?? [];
  const change = (i: number, patch: Partial<CustomProperty>) => setCustomProperties(rows().map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const [draft, setDraft] = createSignal(false);
  return (
    <div class="custom-props" aria-label={t("doc.custom")}>
      <span class="label">{t("doc.custom")}</span>
      <For each={rows()}>
        {(r, i) => (
          <div class="custom-prop">
            <div class="custom-prop-head">
              <input class="custom-prop-label" aria-label={t("doc.customLabel")} value={r.label} onChange={(e) => change(i(), { label: e.currentTarget.value })} />
              <button class="icon-btn" title={t("doc.customRemove")} aria-label={t("doc.customRemove")} onClick={() => setCustomProperties(rows().filter((_, j) => j !== i()))}>
                ×
              </button>
            </div>
            <input aria-label={t("doc.customValue")} value={r.value} onChange={(e) => change(i(), { value: e.currentTarget.value })} />
          </div>
        )}
      </For>
      <Show
        when={draft()}
        fallback={
          <button class="link-btn" onClick={() => setDraft(true)}>
            {t("doc.customAdd")}
          </button>
        }
      >
        <div class="custom-props-new">
          <input
            aria-label={t("doc.customLabel")}
            placeholder={t("doc.customLabel")}
            ref={(el) => queueMicrotask(() => el.focus())}
            onChange={(e) => {
              const label = e.currentTarget.value.trim();
              setDraft(false);
              if (label) setCustomProperties([...rows(), { label, value: "" }]);
            }}
            onBlur={() => setDraft(false)}
          />
        </div>
      </Show>
    </div>
  );
}
