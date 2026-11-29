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

function openTab(tab: RibbonTab): void {
  setSoonPreview(null);
  if (!tab.open) return;
  if (tab.license) requireFeature(tab.license, tab.open);
  else tab.open();
}

/** Ribbon: tabs of the internal workbenches and plugins (registry plugins/tabs.ts), body of the displayed workbench. */
export function Ribbon() {
  /** Displayed workbench locked by the licence (view only), otherwise undefined. */
  const locked = (): Feature | undefined => {
    const need = documentTab()?.needs?.();
    return need && !hasFeature(need) ? need : undefined;
  };

  // Contextual workbenches (sketch…) have their tools and their exit in the ribbon: it stays open for them.
  const collapsed = () => panels.top.collapsed() && !visibleTabs().some((tab) => tab.contextual);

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

  return (
    <section class="ribbon" {...panels.top.hover} ref={(el) => onCleanup(installRibbonMarks(el))}>
      <div class="ribbon-tabs" role="tablist">
        <For each={visibleTabs()}>
          {(tab) =>
            tab.contextual ? (
              <button role="tab" class="active contextual" data-tab={tab.id}>
                {tab.label()}
              </button>
            ) : (
              <button
                role="tab"
                data-tab={tab.id}
                data-soon={tab.soon || undefined}
                classList={{ active: tab.soon ? soonPreview() === tab.id.replace(/^soon:/, "") : !soonPreview() && tab.active(), soon: !!tab.soon }}
                aria-haspopup={tab.soon ? "dialog" : undefined}
                disabled={tab.disabled?.()}
                title={tab.title?.()}
                onClick={(e) => (tab.soon ? openSoon(tab, e.currentTarget) : openTab(tab))}
              >
                {tab.label()}
              </button>
            )
          }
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
      <div class="ribbon-content" classList={{ collapsed: collapsed() }}>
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
      <HoverPreview />
      <SoonBubble />
    </section>
  );
}
