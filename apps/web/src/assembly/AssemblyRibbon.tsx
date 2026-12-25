import { createSignal, For, Show, type JSX } from "solid-js";
import { t, type TKey } from "../i18n.ts";
import { activateAsmConfiguration, canPasteComponents, checkInterferences, deleteAsmConfiguration, newAsmConfiguration, renameAsmConfiguration, copySelection, copyToClipboard, cutToClipboard, pasteFromClipboard, deleteSelection, groupSelection, insertSkeleton, mateTypeAllowed, pickComponent, rebuildAssembly, redoAsm, returnToSelection, setGizmo, setWs, startMate, undoAsm, updateComponent, ws } from "../workspace.ts";
import { startSketch3D } from "../sketch3d/session.ts";
import type { MateType } from "@solidus-cad/sdk";
import { hasModuleAction, runModuleAction } from "../host.ts";
import { asmPlanes, beginAsmPlane, cancelAsmPlane } from "./planes.ts";
import { planeFeature } from "@solidus-cad/bench-part";
import { shortcutTitle } from "../keymap/keymap.ts";
import { previewUrl } from "../components/HoverPreview.tsx";
import { registerActions, type ShortcutAction } from "../keymap/registry.ts";
import { asmPattern, beginPattern, cancelPattern, editingPattern, PATTERN_KINDS } from "./patternEdit.ts";
import { PATTERN_ICONS } from "./patternIcons.ts";
import { FIXED_ICON, MATE_ICONS } from "./mateIcons.ts";
import { explodeAxis, explodeDistance, explodeReach, explodeTrailsShown, explodeViewId, isExploded, newExplodeView, selectExplodeView, setExplodeAxis, setExplodeDistance, setExplodeTrails, toggleExplode, type ExplodeAxis } from "./explode.ts";

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

interface Btn {
  label: TKey;
  icon: string;
  run: () => void;
  active?: () => boolean;
  needsSelection?: boolean;
  enabled?: () => boolean;
  /** Button shown only when true (feature provided by a module). */
  visible?: () => boolean;
  /** Action from the shortcut registry (shown in the tooltip). */
  action?: string;
}

const toggleFixed = () => {
  const sel = ws.asm?.components.filter((c) => ws.selection.includes(c.id)) ?? [];
  const fix = !sel.every((c) => c.fixed);
  for (const c of sel) updateComponent(c.id, { fixed: fix });
};

/** Selection button: ends the command in progress (manipulator, constraint, pattern, plane). */
const backToSelection = () => {
  if (asmPattern.edit) cancelPattern();
  if (asmPlanes.edit) cancelAsmPlane();
  returnToSelection();
};
const selecting = () => ws.gizmo === "none" && !ws.mateDraft && !asmPattern.edit && !asmPlanes.edit;

const EXPLODE_ICON = svg('<rect x="9" y="9" width="6" height="6"/><path d="M4 4l3 3M20 4l-3 3M4 20l3-3M20 20l-3-3"/><path d="M4 4h3M4 4v3M20 4h-3M20 4v3M4 20h3M4 20v-3M20 20h-3M20 20v-3"/>');

/** Settings of the exploded view, beside its button: travel of the farthest part (mm), direction and trail lines. */
function ExplodeControls() {
  const max = () => Math.max(50, Math.ceil((explodeReach() * 4) / 10) * 10, explodeDistance());
  return (
    <Show when={isExploded()}>
      <div class="explode-controls">
        <label title={t("asm.explode.viewTip")}>
          <span>{t("asm.explode.view")}</span>
          <select
            class="explode-view"
            value={explodeViewId() ?? ""}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (v === "+") newExplodeView();
              else selectExplodeView(v || null);
            }}
          >
            <option value="">{t("asm.explode.quick")}</option>
            <For each={ws.asm?.explodedViews ?? []}>{(v) => <option value={v.id}>{v.name}</option>}</For>
            <option value="+">+ {t("asm.explode.newView")}</option>
          </select>
        </label>
        <Show when={!explodeViewId()}>
          <label title={t("asm.explode.distanceTip")}>
            <span>{t("asm.explode.distance")}</span>
            <input type="range" min="0" max={max()} step="1" value={explodeDistance()} onInput={(e) => setExplodeDistance(Number(e.currentTarget.value))} />
            <input
              type="number"
              class="explode-value"
              min="0"
              value={Math.round(explodeDistance())}
              onChange={(e) => setExplodeDistance(Number(e.currentTarget.value.replace(",", ".")))}
              aria-label={t("asm.explode.distance")}
            />
            <span class="unit">mm</span>
          </label>
          <label>
            <span>{t("asm.explode.axis")}</span>
            <select class="explode-axis" value={explodeAxis()} onChange={(e) => setExplodeAxis(e.currentTarget.value as ExplodeAxis)}>
              <option value="radial">{t("asm.explode.radial")}</option>
              <option value="x">X</option>
              <option value="y">Y</option>
              <option value="z">Z</option>
            </select>
          </label>
        </Show>
        <label class="explode-trails" title={t("asm.explode.trailsTip")}>
          <input type="checkbox" checked={explodeTrailsShown()} onChange={(e) => setExplodeTrails(e.currentTarget.checked)} />
          <span>{t("asm.explode.trails")}</span>
        </label>
      </div>
    </Show>
  );
}

/** Configurations icon: two stacked variants of a part. */
const CONFIG_ICON = svg('<rect x="3" y="9" width="12" height="12" rx="1"/><path d="M7 9V5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-4"/>');

/** Configuration panel unfolded in the ribbon (folded by default: only the button with the active configuration). */
const [configOpen, setConfigOpen] = createSignal(false);

/**
 * Active configuration of the assembly (variants, build states). Folded: one compact button with the name of the
 * active configuration. Unfolded: choice, new one, name, deletion, beside the button.
 */
function ConfigControls() {
  const list = () => ws.asm?.configurations ?? [];
  const active = () => list().find((c) => c.id === ws.asm?.activeConfiguration);
  return (
    <div class="asm-config" data-testid="asm-config" classList={{ open: configOpen() }}>
      <button
        type="button"
        class="ribbon-btn asm-config-toggle"
        classList={{ pressed: configOpen() }}
        aria-expanded={configOpen()}
        title={t("asm.cfg.tip")}
        onClick={() => setConfigOpen(!configOpen())}
      >
        <span class="icon" innerHTML={CONFIG_ICON} />
        <span class="asm-config-current">
          {active()?.name ?? t("asm.cfg.none")} <span class="asm-config-chevron" aria-hidden="true">{configOpen() ? "‹" : "›"}</span>
        </span>
      </button>
      <Show when={configOpen()}>
        <div class="asm-config-panel">
          <select
            class="asm-config-select"
            aria-label={t("asm.cfg.active")}
            title={t("asm.cfg.tip")}
            value={active()?.id ?? ""}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (v === "+") newAsmConfiguration();
              else if (v) activateAsmConfiguration(v);
              // Re-synchronised with the document (the "+" entry is not a state).
              e.currentTarget.value = ws.asm?.activeConfiguration ?? "";
            }}
          >
            <Show when={!active()}>
              <option value="">{t("asm.cfg.none")}</option>
            </Show>
            <For each={list()}>{(c) => <option value={c.id}>{c.name}</option>}</For>
            <option value="+">+ {t("asm.cfg.new")}</option>
          </select>
          <Show when={active()}>
            {(c) => (
              <div class="asm-config-row">
                <input class="asm-config-name" aria-label={t("asm.cfg.rename")} value={c().name} onChange={(e) => renameAsmConfiguration(c().id, e.currentTarget.value)} />
                <button class="icon-btn" title={t("asm.cfg.delete")} onClick={() => deleteAsmConfiguration(c().id)}>
                  ✕
                </button>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Group without a label: attached to the next group (same visual block). */
const GROUPS: { label?: TKey; buttons: Btn[]; stacked?: boolean; extra?: () => JSX.Element }[] = [
  {
    label: "asm.g.select",
    buttons: [
      {
        label: "asm.select",
        icon: svg('<path d="M6 3v15l4-3.6 2.6 6 2.6-1.1-2.6-5.9H18z"/>'),
        run: backToSelection,
        active: selecting,
        action: "assembly.select",
      },
    ],
  },
  {
    stacked: true,
    buttons: [
      { label: "asm.insert", icon: svg('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M12 8v8M8 12h8"/>'), run: () => setWs("insertOpen", true), action: "assembly.insert" },
      {
        label: "lib.partsShort",
        icon: svg('<path d="M7 3h10l2 3.5-2 3.5H7L5 6.5z"/><path d="M9 10v11M15 10v11M9 13l6 1.5M9 16.5l6 1.5M9 20l6 1"/>'),
        run: () => runModuleAction("library.parts"),
        action: "assembly.partCatalog",
        visible: () => hasModuleAction("library.parts"),
      },
      { label: "asm.g.skeleton", icon: svg('<path d="M4 7h16M4 12h16M4 17h16M8 4v16M16 4v16" stroke-dasharray="2 1.5"/>'), run: () => void insertSkeleton(), action: "assembly.skeleton" },
    ],
  },
  {
    label: "asm.g.components",
    stacked: true,
    buttons: [
      { label: "asm.duplicate", icon: svg('<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M4 16V5a1 1 0 0 1 1-1h11"/>'), run: copySelection, needsSelection: true, action: "assembly.copy" },
      { label: "tree.delete", icon: svg('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>'), run: deleteSelection, needsSelection: true, action: "assembly.delete" },
      { label: "asm.groupSel", icon: svg('<path d="M3 7h6l2 2h10v10H3z"/>'), run: groupSelection, needsSelection: true, action: "assembly.group" },
    ],
  },
  {
    label: "asm.g.position",
    stacked: true,
    buttons: [
      { label: "asm.move", icon: svg('<path d="M12 3v18M3 12h18"/><path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'), run: () => setGizmo("translate"), active: () => ws.gizmo === "translate", action: "assembly.move" },
      { label: "asm.rotate", icon: svg('<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v5h-5"/>'), run: () => setGizmo("rotate"), active: () => ws.gizmo === "rotate", action: "assembly.rotate" },
      { label: "asm.fix", icon: FIXED_ICON, run: toggleFixed, needsSelection: true, action: "assembly.fix" },
    ],
  },
  {
    label: "asm.explode",
    buttons: [{ label: "asm.explode", icon: EXPLODE_ICON, run: toggleExplode, active: isExploded, action: "assembly.explode" }],
    extra: ExplodeControls,
  },
  {
    label: "asm.g.config",
    buttons: [],
    extra: ConfigControls,
  },
  {
    label: "datum.group",
    buttons: [{ label: "datum.new", icon: planeFeature.icon, run: beginAsmPlane, active: () => !!asmPlanes.edit, action: "assembly.datum" }],
  },
  {
    label: "asm.g.mates",
    stacked: true,
    buttons: (
      [
        ["coincident", "mate.coincident"],
        ["concentric", "mate.concentric"],
        ["distance", "mate.distance"],
        ["angle", "mate.angle"],
        ["parallel", "mate.parallel"],
        ["perpendicular", "mate.perpendicular"],
        ["gear", "mate.gear"],
        ["belt", "mate.belt"],
        ["rackpinion", "mate.rackpinion"],
      ] as [MateType, TKey][]
    ).map(([type, label]) => ({
      label,
      icon: MATE_ICONS[type],
      run: () => startMate(type),
      active: () => ws.mateDraft?.type === type,
      enabled: () => mateTypeAllowed(type),
      action: `assembly.mate.${type}`,
    })),
  },
  {
    label: "asm.g.pattern",
    stacked: true,
    buttons: PATTERN_KINDS.map((kind) => ({
      label: `asm.pattern.short.${kind}` as TKey,
      icon: PATTERN_ICONS[kind],
      run: () => beginPattern(kind),
      active: () => !!asmPattern.edit && editingPattern()?.kind === kind,
      action: `assembly.pattern.${kind}`,
    })),
  },
  {
    label: "asm.g.skeleton",
    stacked: true,
    buttons: [
      {
        label: "s3d.new",
        icon: svg('<path d="M4 18 10 8l5 6 5-9"/><path d="M4 18h6M4 18v-6" stroke-dasharray="1.5 1.5"/><circle cx="10" cy="8" r="1.3" fill="currentColor"/><circle cx="15" cy="14" r="1.3" fill="currentColor"/>'),
        run: () => startSketch3D(),
        action: "assembly.sketch3d",
      },
      {
        label: "frm.new",
        icon: svg('<path d="M4 20V8h16v12"/><path d="M4 8l3-4h10l3 4" /><path d="M8 20V12h8v8" stroke-dasharray="1.5 1.5"/>'),
        run: () => runModuleAction("frame.start"),
        action: "assembly.frame",
        visible: () => hasModuleAction("frame.start"),
      },
    ],
  },
  {
    label: "asm.g.document",
    stacked: true,
    buttons: [
      { label: "asm.rebuild", icon: svg('<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 21v-5h-5"/>'), run: rebuildAssembly, action: "assembly.rebuild" },
      { label: "interf.check", icon: svg('<rect x="3" y="7" width="11" height="11"/><rect x="10" y="3" width="11" height="11"/><path d="M10 7h4v7h-4z" fill="currentColor" opacity=".35"/>'), run: () => void checkInterferences(), action: "assembly.interferences" },
      { label: "asm.bom", icon: svg('<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M8 8h8M8 12h8M8 16h5"/>'), run: () => setWs("bomOpen", true), action: "assembly.bom" },
      { label: "proj.pub.short", icon: svg('<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>'), run: () => runModuleAction("project.publish"), visible: () => hasModuleAction("project.publish") },
    ],
  },
];

/** Text selected in the page (panel, dialog): Ctrl+C / Ctrl+X are left to the browser. */
const textSelected = (): boolean => !!window.getSelection()?.toString();

/** CAD profile shortcuts for assembly actions. */
const ASM_DEFAULTS: Record<string, string[]> = {
  "assembly.insert": ["I"],
  "assembly.copy": ["Ctrl+D"],
  "assembly.group": ["Ctrl+G"],
  "assembly.move": ["M"],
  "assembly.rotate": ["R"],
  "assembly.fix": ["Shift+F"],
  "assembly.explode": ["E"],
  "assembly.datum": ["Shift+P"],
  "assembly.mate.coincident": ["C"],
  "assembly.mate.concentric": ["Shift+C"],
  "assembly.mate.distance": ["D"],
  "assembly.mate.angle": ["A"],
  "assembly.mate.parallel": ["Shift+L"],
  "assembly.mate.perpendicular": ["Shift+T"],
  "assembly.rebuild": ["Ctrl+B"],
  "assembly.interferences": ["Shift+I"],
};

/** Registry actions derived from the buttons (declared once). */
const ASM_ACTIONS: ShortcutAction[] = GROUPS.flatMap((g) =>
  g.buttons
    .filter((b) => b.action)
    .map((b) => ({
      id: b.action!,
      scope: "assembly" as const,
      label: () => t(b.label),
      icon: b.icon,
      defaults: ASM_DEFAULTS[b.action!] ?? [],
      run: b.run,
      enabled: b.enabled,
    })),
);

registerActions([
  ...ASM_ACTIONS,
  { id: "assembly.undo", scope: "assembly", label: () => t("cmd.undo"), defaults: [], run: () => undoAsm(), enabled: () => ws.canUndo },
  { id: "assembly.redo", scope: "assembly", label: () => t("cmd.redo"), defaults: [], run: () => redoAsm(), enabled: () => ws.canRedo },
  // Clipboard: inactive while text is selected in the interface (the browser copy keeps working).
  { id: "assembly.clipCopy", scope: "assembly", label: () => t("asm.clipCopy"), defaults: ["Ctrl+C"], run: copyToClipboard, enabled: () => ws.selection.length > 0 && !textSelected() },
  { id: "assembly.cut", scope: "assembly", label: () => t("asm.cut"), defaults: ["Ctrl+X"], run: cutToClipboard, enabled: () => ws.selection.length > 0 && !textSelected() },
  { id: "assembly.paste", scope: "assembly", label: () => t("asm.paste"), defaults: ["Ctrl+V"], run: () => void pasteFromClipboard(), enabled: canPasteComponents },
  { id: "assembly.cancel", scope: "assembly", label: () => t("key.cancelAsm"), defaults: ["Escape"], locked: true, run: () => pickComponent(null, false) },
]);

export function AssemblyRibbon() {
  return (
    <div class="ribbon-body">
      <For each={GROUPS}>
        {(g) => (
          <div class="ribbon-group" classList={{ joined: !g.label }}>
            <div class="ribbon-buttons" classList={{ stacked: !!g.stacked, compact: !g.stacked && g.buttons.length > 6 }}>
              <For each={g.buttons}>
                {(b) => {
                  const preview = b.action ? previewUrl(b.action) : undefined;
                  return (
                    <Show when={b.visible?.() ?? true}>
                      <button
                        class="ribbon-btn"
                        classList={{ pressed: b.active?.() ?? false }}
                        disabled={(b.needsSelection && ws.selection.length === 0) || !(b.enabled?.() ?? true)}
                        // With a video preview, the native tooltip would duplicate it (the shortcut stays in the label).
                        title={preview ? undefined : shortcutTitle(t(b.label), b.action)}
                        data-preview={preview}
                        data-preview-label={preview ? shortcutTitle(t(b.label), b.action) : undefined}
                        onClick={b.run}
                      >
                        <span class="icon" innerHTML={b.icon} />
                        <span>{t(b.label)}</span>
                      </button>
                    </Show>
                  );
                }}
              </For>
              {g.extra?.()}
            </div>
            <div class="ribbon-group-label">{g.label ? t(g.label) : "\u00a0"}</div>
          </div>
        )}
      </For>
    </div>
  );
}
