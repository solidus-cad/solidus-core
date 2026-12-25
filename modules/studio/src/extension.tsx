import { defineExtension } from "@solidus-cad/sdk";
import { contribute } from "@app/host.ts";
import { toolRegistry } from "@app/plugins/tools.ts";
import { studioAiTools } from "./ai-tools.ts";
import { st } from "./texts.ts";
import { setStudioOpen, StudioOverlay, StudioPanel, studioOpen } from "./ui/StudioPanel.tsx";

/** Clapperboard. */
const STUDIO_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><rect x="3" y="9" width="18" height="11" rx="1.5"/><path d="M3 9l1.2-4.2 16.4-1.6L21 7.5 3 9z"/><path d="M8 4.4 9.5 8.4M13.5 3.9 15 7.9"/><path d="M10.5 12.5v4.5l4-2.25z"/></svg>';

/**
 * cadycam Film Studio (free): showcase films of a design shot from a recipe (.cyfilm). "Studio" button of the Tools
 * tab (own "Film" group): panel to open, edit and check a recipe, real-time preview and offline MP4 recording.
 * AI tools: film_validate, film_play, film_record.
 */
export default defineExtension({
  id: "pro.solidus.studio",
  activate() {
    toolRegistry.add({
      id: "studio",
      group: "studio",
      groupLabel: () => st("studio.group"),
      order: 10,
      label: () => st("studio.tool"),
      title: () => st("studio.hint"),
      icon: STUDIO_ICON,
      pressed: studioOpen,
      run: () => setStudioOpen(!studioOpen()),
    });
    contribute("rightPanels", { id: "studio.panel", when: studioOpen, component: StudioPanel });
    contribute("dialogs", { id: "studio.overlay", component: StudioOverlay });
    for (const tool of studioAiTools) contribute("aiTools", { id: tool.spec.name, spec: tool.spec, run: tool.run });
  },
});
