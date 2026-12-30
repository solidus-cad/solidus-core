import { createMemo, createSignal, For, Show } from "solid-js";
import { t, type TKey } from "../texts.ts";
import { previewUrl } from "@app/components/HoverPreview.tsx";
import { contributions, type RibbonGroupSpec, type RibbonItemSpec, type Slots } from "@app/host.ts";
import { RibbonEditable } from "@app/components/RibbonEditable.tsx";
import { hasFeature, requireFeature } from "@app/license.ts";
import { shortcutTitle } from "@app/keymap/keymap.ts";
import { registerActions, type ShortcutAction } from "@app/keymap/registry.ts";
import { trackKindsFor } from "./engine.ts";
import { ws } from "@app/workspace.ts";
import { explodePlayingStep, explodeViewId, playExplodeView } from "@app/assembly/explode.ts";
import {
  addCameraKey,
  addKey,
  addTrack,
  clearCamera,
  deleteSelectedKey,
  deleteStudy,
  finishMotion,
  ms,
  newStudy,
  rewind,
  setMs,
  setStudy,
  stepFrame,
  study,
  toggleLoop,
  togglePlay,
} from "./session.ts";

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

interface Btn {
  label: TKey | (() => TKey);
  icon: string;
  run: () => void;
  active?: () => boolean;
  enabled?: () => boolean;
  action?: string;
}

const selectedMate = () => ws.asm?.mates.find((m) => m.id === ms.mate);
const canDrive = (kind: "linear" | "rotary") => () => {
  const m = selectedMate();
  return !!m && trackKindsFor(m).includes(kind) && !study()?.tracks.some((x) => x.mate === m.id && x.kind === kind);
};

/** Key on the selected track (camera: current viewpoint). */
const keyHere = () => {
  if (ms.track === "camera") addCameraKey();
  else if (ms.track) addKey(ms.track);
};

const GROUPS: { id: string; label: TKey; buttons: Btn[]; stacked?: boolean }[] = [
  {
    id: "study",
    label: "mot.g.study",
    stacked: true,
    buttons: [
      { label: "mot.newStudy", icon: svg('<rect x="3" y="6" width="18" height="12" rx="1"/><path d="M12 9v6M9 12h6"/>'), run: newStudy, action: "motion.newStudy" },
      { label: "mot.deleteStudy", icon: svg('<rect x="3" y="6" width="18" height="12" rx="1"/><path d="M9 12h6"/>'), run: deleteStudy, enabled: () => (ws.asm?.motion?.length ?? 0) > 1, action: "motion.deleteStudy" },
      { label: "mot.close", icon: svg('<path d="M6 6l12 12M18 6 6 18"/>'), run: finishMotion, action: "motion.close" },
    ],
  },
  {
    id: "drivers",
    label: "mot.g.drivers",
    stacked: true,
    buttons: [
      {
        label: "mot.rotary",
        icon: svg('<circle cx="12" cy="12" r="3"/><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 3.5v4h-4"/>'),
        run: () => addTrack("rotary"),
        enabled: canDrive("rotary"),
        action: "motion.rotary",
      },
      {
        label: "mot.linear",
        icon: svg('<path d="M3 12h18"/><path d="m17 8 4 4-4 4"/><rect x="6" y="9" width="6" height="6" rx="1"/>'),
        run: () => addTrack("linear"),
        enabled: canDrive("linear"),
        action: "motion.linear",
      },
    ],
  },
  {
    id: "keys",
    label: "mot.g.keys",
    stacked: true,
    buttons: [
      { label: "mot.addKey", icon: svg('<path d="m12 4 6 8-6 8-6-8z"/>'), run: keyHere, enabled: () => !!ms.track, action: "motion.key" },
      { label: "mot.deleteKey", icon: svg('<path d="m12 4 6 8-6 8-6-8z"/><path d="M9 12h6"/>'), run: deleteSelectedKey, enabled: () => !!ms.track && ms.key !== null, action: "motion.deleteKey" },
    ],
  },
  {
    id: "playback",
    label: "mot.g.playback",
    stacked: true,
    buttons: [
      { label: "mot.rewind", icon: svg('<path d="M6 5v14"/><path d="M18 5 9 12l9 7z"/>'), run: rewind, action: "motion.rewind" },
      {
        label: () => (ms.playing ? "mot.pause" : "mot.play"),
        icon: svg('<path d="M7 5v14l11-7z"/>'),
        run: togglePlay,
        active: () => ms.playing,
        action: "motion.play",
      },
      { label: "mot.loop", icon: svg('<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>'), run: toggleLoop, active: () => !!study()?.loop, action: "motion.loop" },
    ],
  },
  {
    id: "camera",
    label: "mot.g.camera",
    stacked: true,
    buttons: [
      { label: "mot.cameraKey", icon: svg('<path d="M4 8h3l2-2h6l2 2h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'), run: addCameraKey, action: "motion.cameraKey" },
      { label: "mot.freeCamera", icon: svg('<path d="M4 8h3l2-2h6l2 2h3v11H4z"/><path d="m4 4 16 16"/>'), run: clearCamera, enabled: () => (study()?.camera?.length ?? 0) > 0, action: "motion.freeCamera" },
    ],
  },
  {
    id: "analysis",
    label: "mot.g.analysis",
    stacked: true,
    buttons: [
      {
        label: "mot.collisions",
        icon: svg('<rect x="3" y="7" width="11" height="11"/><rect x="10" y="3" width="11" height="11"/><path d="M10 7h4v7h-4z" fill="currentColor" opacity=".35"/>'),
        run: () => {
          const s = study();
          if (s) setStudy({ collisions: { enabled: !s.collisions?.enabled, step: s.collisions?.step ?? 5 } });
        },
        active: () => !!study()?.collisions?.enabled,
        action: "motion.collisions",
      },
      {
        label: "mot.video",
        icon: svg('<rect x="3" y="6" width="13" height="12" rx="1"/><path d="m16 10 5-3v10l-5-3z"/>'),
        run: () => setMs("videoOpen", true),
        enabled: () => !ms.baking && ms.exporting === null,
        action: "motion.video",
      },
    ],
  },
];

const label = (b: Btn): TKey => (typeof b.label === "function" ? b.label() : b.label);

/** CAD profile shortcuts for the Motion workbench. */
const DEFAULTS: Record<string, string[]> = {
  "motion.play": ["Space"],
  "motion.rewind": ["Home"],
  "motion.key": ["K"],
  "motion.loop": ["L"],
  "motion.deleteKey": ["Delete"],
};

registerActions([
  ...GROUPS.flatMap((g) =>
    g.buttons
      .filter((b) => b.action)
      .map(
        (b): ShortcutAction => ({
          id: b.action!,
          scope: "motion",
          label: () => t(label(b)),
          icon: b.icon,
          defaults: DEFAULTS[b.action!] ?? [],
          run: b.run,
          enabled: b.enabled,
        }),
      ),
  ),
  { id: "motion.prevFrame", scope: "motion", label: () => t("mot.prevFrame"), defaults: ["ArrowLeft"], run: () => stepFrame(-1) },
  { id: "motion.nextFrame", scope: "motion", label: () => t("mot.nextFrame"), defaults: ["ArrowRight"], run: () => stepFrame(1) },
]);

type MotionTool = Slots["motionTools"];

/** Buttons contributed by other modules (photorealistic render…), by group, in order. */
function contributedGroups(): { group: string; label: () => string; tools: MotionTool[] }[] {
  const out = new Map<string, { group: string; label: () => string; tools: MotionTool[] }>();
  for (const tool of contributions("motionTools")) {
    const g = out.get(tool.group) ?? { group: tool.group, label: tool.groupLabel, tools: [] };
    g.tools.push(tool);
    out.set(tool.group, g);
  }
  for (const g of out.values()) g.tools.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return [...out.values()];
}

/** Button of another module: license checked by the core, lock without it. Stable id `tool.<id>`. */
function contributedItem(tool: MotionTool): RibbonItemSpec {
  const locked = () => !!tool.needs && !hasFeature(tool.needs);
  return {
    id: `tool.${tool.id}`,
    label: tool.label,
    icon: tool.icon,
    run: () => (tool.needs ? requireFeature(tool.needs, tool.run) : tool.run()),
    title: () => tool.title?.(),
    pressed: () => !!tool.pressed?.(),
    disabled: () => !(tool.enabled?.() ?? true),
    classes: () => ({ locked: locked() }),
    labelSuffix: () => <Show when={locked()}> 🔒</Show>,
  };
}

/* Replay of a named exploded view of the assembly (steps one after the other, or backwards: the assembly order). */
const explodeViews = () => ws.asm?.explodedViews ?? [];
const [chosenView, setChosenView] = createSignal<string | null>(null);
const replayId = () => [chosenView(), explodeViewId()].find((x) => x && explodeViews().some((v) => v.id === x)) ?? explodeViews()[0]?.id;
const replayBusy = () => explodePlayingStep() > 0;

function ExplodeSelect() {
  return (
    <select class="motion-explode-view" aria-label={t("mot.explodeView")} value={replayId() ?? ""} onChange={(e) => setChosenView(e.currentTarget.value)}>
      <For each={explodeViews()}>{(v) => <option value={v.id}>{v.name}</option>}</For>
    </select>
  );
}

const EXPLODE_GROUP: RibbonGroupSpec = {
  id: "explode",
  label: () => t("mot.g.explode"),
  stacked: true,
  visible: () => explodeViews().length > 0,
  lead: ExplodeSelect,
  items: [
    {
      id: "motion.explodePlay",
      label: () => t("mot.explodePlay"),
      icon: svg('<rect x="9" y="9" width="6" height="6"/><path d="M4 4l3 3M20 4l-3 3M4 20l3-3M20 20l-3-3"/>'),
      run: () => void playExplodeView(replayId()),
      disabled: replayBusy,
      title: () => undefined,
    },
    {
      id: "motion.explodeAssemble",
      label: () => t("mot.explodeAssemble"),
      icon: svg('<rect x="9" y="9" width="6" height="6"/><path d="M7 7 4 4M17 7l3-3M7 17l-3 3M17 17l3 3"/>'),
      run: () => void playExplodeView(replayId(), true),
      disabled: replayBusy,
      title: () => undefined,
    },
  ],
};

/** Groups of the Motion ribbon for the shared editable ribbon (user layout "motion"); ids: shortcut actions. */
const OWN_GROUPS: RibbonGroupSpec[] = GROUPS.map((g) => ({
  id: g.id,
  label: () => t(g.label),
  stacked: !!g.stacked,
  items: g.buttons.map((b) => ({
    id: b.action!,
    label: () => t(label(b)),
    icon: b.icon,
    run: b.run,
    pressed: b.active,
    disabled: () => !(b.enabled?.() ?? true),
    title: () => shortcutTitle(t(label(b)), b.action),
    preview: b.action ? previewUrl(b.action) : undefined,
  })),
}));

export function motionSpecs(): RibbonGroupSpec[] {
  return [
    ...OWN_GROUPS,
    EXPLODE_GROUP,
    ...contributedGroups().map((g): RibbonGroupSpec => ({ id: `mod:${g.group}`, label: g.label, items: g.tools.map(contributedItem) })),
  ];
}

export function MotionRibbon() {
  const specs = createMemo(motionSpecs);
  return <RibbonEditable bench="motion" groups={specs()} />;
}
