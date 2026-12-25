import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { installRibbonMarks } from "./ribbonMarks.ts";
import { t, tx } from "../i18n.ts";
import { SOON_PREVIEWS } from "../soon/previews.ts";
import { HoverPreview } from "./HoverPreview.tsx";
import { panels, PanelToggle } from "./PanelToggle.tsx";
import { explainLocked, hasFeature, requireFeature } from "../license.ts";
import type { Feature } from "../license.ts";
import "../plugins/builtin.tsx";
import { bodyTab, documentTab, visibleTabs, type RibbonTab } from "../plugins/tabs.ts";
import { MODULE_ICONS, PREVIEW_TABS, STEPS, tabIcon, tabPlace } from "../plugins/tabLayout.ts";
import { openSoonBubble, SoonBubble } from "../soon/SoonBubble.tsx";
import { runCommand } from "../commands.ts";

/** Ribbon of a locked workbench: documents remain viewable, tools are unavailable. */
function LockedRibbon(props: { feature: Feature }) {
  return (
    <div class="ribbon-body ribbon-locked">
      <span>{t("lic.locked")}</span>
      <button class="link-btn" onClick={() => void explainLocked(props.feature)}>
        {t("lic.check")}
      </button>
    </div>
  );
}

/** Announced workbench whose tools are previewed (greyed) in the ribbon body, by its id ("cam", "mesh"…). */
const [soonPreview, setSoonPreview] = createSignal<string | null>(null);

/** Greyed tools of an announced workbench: a click on one opens the "Coming soon" bubble of the workbench. */
function SoonPreview(props: { id: string; label: string }) {
  return (
    <div class="ribbon-body ribbon-soon-preview" aria-disabled="true">
      <For each={SOON_PREVIEWS[props.id]}>
        {(g) => (
          <div class="ribbon-group">
            <div class="ribbon-buttons stacked">
              <For each={g.buttons}>
                {(b) => (
                  <button
                    type="button"
                    class="ribbon-btn soon"
                    data-soon
                    title={t("plg.soon")}
                    onClick={(e) => openSoonBubble(props.id, props.label, e.currentTarget, false)}
                  >
                    <span class="icon" innerHTML={`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${b.icon}</svg>`} />
                    <span>{tx(b.label)}</span>
                  </button>
                )}
              </For>
            </div>
            <div class="ribbon-group-label">{tx(g.label)}</div>
          </div>
        )}
      </For>
    </div>
  );
}

/** Icon in front of the tab name (tabLayout.ts). */
function TabIcon(props: { tab: RibbonTab }) {
  return <span class="tab-icon" aria-hidden="true" innerHTML={tabIcon(props.tab)} />;
}

function openTab(tab: RibbonTab): void {
  setSoonPreview(null);
  if (!tab.open) return;
  if (tab.license) requireFeature(tab.license, tab.open);
  else tab.open();
}

/** Step of the design chain shown in the header row: its workbenches (tabs, in order) are in the rail. */
interface Step {
  group: number;
  tabs: RibbonTab[];
}

/** Last workbench opened in each step: a click on the step goes back to it. */
const [lastOfStep, setLastOfStep] = createSignal<Record<number, string>>({});

/**
 * Ribbon: steps of the design chain in the header row, workbenches of the current step in a rail at the left of the
 * body (registry plugins/tabs.ts, layout plugins/tabLayout.ts), body of the displayed workbench. A step with a single
 * available workbench shows its tabs in the header row (that workbench, and its announced ones greyed), no rail.
 */
export function Ribbon() {
  /** Displayed workbench locked by the licence (view only), otherwise undefined. */
  const locked = (): Feature | undefined => {
    const need = documentTab()?.needs?.();
    return need && !hasFeature(need) ? need : undefined;
  };

  // Contextual workbenches (sketch…) have their tools and their exit in the ribbon: it stays open for them.
  const contextual = () => visibleTabs().filter((tab) => tab.contextual);
  const collapsed = () => panels.top.collapsed() && !contextual().length;

  // The preview gives way as soon as the ribbon body changes (document, sketch, other workbench).
  createEffect(on(() => bodyTab()?.id, () => setSoonPreview(null), { defer: true }));
  const previewed = () => {
    const id = soonPreview();
    const tab = id ? visibleTabs().find((x) => x.id === `soon:${id}`) : undefined;
    return tab && SOON_PREVIEWS[id!] ? { id: id!, label: tab.label() } : undefined;
  };
  const openSoon = (tab: RibbonTab, anchor: Element) => {
    const id = tab.id.replace(/^soon:/, "");
    setSoonPreview(id);
    openSoonBubble(id, tab.label(), anchor);
  };

  const isActive = (tab: RibbonTab) => (tab.soon ? soonPreview() === tab.id.replace(/^soon:/, "") : !soonPreview() && tab.active());
  const steps = (): Step[] => {
    const out: Step[] = [];
    for (const tab of visibleTabs()) {
      if (tab.contextual) continue;
      const group = tabPlace(tab).group;
      const last = out[out.length - 1];
      if (last?.group === group) last.tabs.push(tab);
      else out.push({ group, tabs: [tab] });
    }
    return out;
  };
  const activeTab = () => visibleTabs().find((tab) => !tab.contextual && isActive(tab));
  createEffect(() => {
    const tab = activeTab();
    if (tab && !tab.soon) setLastOfStep((prev) => ({ ...prev, [tabPlace(tab).group]: tab.id }));
  });
  /** Current step: that of the displayed workbench, otherwise that of the contextual workbench (sketch…). */
  const current = (): number | undefined => {
    const tab = activeTab() ?? contextual()[0];
    return tab ? tabPlace(tab).group : undefined;
  };
  /** Step with several workbenches available: a step button and a rail; otherwise its tabs stay in the header row. */
  const grouped = (step: Step) => step.tabs.filter((tab) => !tab.soon).length > 1;
  const rail = (): Step | undefined => {
    if (contextual().length) return undefined;
    const step = steps().find((s) => s.group === current());
    return step && grouped(step) ? step : undefined;
  };

  const click = (tab: RibbonTab, anchor: Element) => (tab.soon ? openSoon(tab, anchor) : openTab(tab));
  /** Click on a step: its last workbench, otherwise its first available one, otherwise the announcement of its first one. */
  const openStep = (step: Step, anchor: Element) => {
    const usable = (tab: RibbonTab) => !tab.soon && !tab.disabled?.();
    const last = step.tabs.find((tab) => tab.id === lastOfStep()[step.group]);
    const tab = (last && usable(last) ? last : undefined) ?? step.tabs.find(usable) ?? step.tabs.find((x) => x.soon);
    if (tab) click(tab, anchor);
  };
  const stepLabel = (group: number) => tx(STEPS[group]?.label ?? STEPS[STEPS.length - 1]!.label);
  const stepIcon = (group: number) => MODULE_ICONS[STEPS[group]?.icon ?? "plugin"] ?? "";

  /** Workbench tab (single-workbench step in the header row, or rail entry). */
  const TabButton = (p: { tab: RibbonTab }) => (
    <button
      role="tab"
      data-tab={p.tab.id}
      data-soon={p.tab.soon || undefined}
      classList={{ active: isActive(p.tab), soon: !!p.tab.soon }}
      aria-selected={isActive(p.tab)}
      aria-haspopup={p.tab.soon ? "dialog" : undefined}
      disabled={p.tab.disabled?.()}
      title={p.tab.soon ? t("plg.soon") : p.tab.title?.()}
      onClick={(e) => click(p.tab, e.currentTarget)}
    >
      <TabIcon tab={p.tab} />
      {p.tab.label()}
      <Show when={PREVIEW_TABS.has(p.tab.id)}>
        <small class="stage-tag" aria-hidden="true">Preview</small>
      </Show>
    </button>
  );

  return (
    <section class="ribbon" {...panels.top.hover} ref={(el) => onCleanup(installRibbonMarks(el))}>
      <div class="ribbon-tabs" role="tablist">
        <For each={steps()}>
          {(step) => (
            <>
              <Show when={grouped(step)} fallback={<For each={step.tabs}>{(tab) => <TabButton tab={tab} />}</For>}>
                <button
                  role="tab"
                  data-tab={`step:${step.group}`}
                  data-step={step.group}
                  classList={{ active: current() === step.group }}
                  aria-selected={current() === step.group}
                  disabled={step.tabs.every((tab) => !tab.soon && tab.disabled?.())}
                  title={step.tabs.map((tab) => tab.label()).join(" · ")}
                  onClick={(e) => openStep(step, e.currentTarget)}
                >
                  <span class="tab-icon" aria-hidden="true" innerHTML={stepIcon(step.group)} />
                  {stepLabel(step.group)}
                </button>
              </Show>
              <For each={contextual().filter((tab) => tabPlace(tab).group === step.group)}>
                {(tab) => (
                  <button role="tab" class="active contextual" data-tab={tab.id}>
                    <TabIcon tab={tab} />
                    {tab.label()}
                  </button>
                )}
              </For>
            </>
          )}
        </For>
        <button
          class="ribbon-settings"
          title={t("cmd.plugins")}
          aria-label={t("cmd.plugins")}
          onClick={() => runCommand("settings.plugins")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
      <PanelToggle id="top" />
      <div class="ribbon-content" classList={{ collapsed: collapsed(), "with-rail": !!rail() }}>
        <Show when={rail()}>
          {(step) => (
            <div class="ribbon-rail" role="tablist" aria-label={stepLabel(step().group)}>
              <For each={step().tabs}>{(tab) => <TabButton tab={tab} />}</For>
            </div>
          )}
        </Show>
        <div class="ribbon-main">
          <Show when={previewed()} keyed fallback={
            <Show when={!locked()} fallback={<LockedRibbon feature={locked()!} />}>
              <Show when={bodyTab()} keyed>
                {(tab) => tab.body!()}
              </Show>
            </Show>
          }>
            {(p) => <SoonPreview id={p.id} label={p.label} />}
          </Show>
        </div>
      </div>
      <HoverPreview />
      <SoonBubble />
    </section>
  );
}
