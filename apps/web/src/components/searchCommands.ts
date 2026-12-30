import { createSignal } from "solid-js";
import { commands } from "../commands.ts";
import { requireFeature } from "../license.ts";
import { tabRegistry } from "../plugins/tabs.ts";
import { toolRegistry } from "../plugins/tools.ts";
import { tours } from "../plugins/tours.ts";
import { activeKind } from "../workspace.ts";
import type { RibbonGroupSpec } from "./RibbonEditable.tsx";

/**
 * What the search of the menu bar (Ctrl+K) finds: the menu commands and workbenches (commands.ts), the buttons of the
 * ribbons on screen (assembly, sketch, drawing, module workbenches…), the tools contributed by modules (Tools tab),
 * the tabs of the workbenches and the guided tours. Everything is read live from the registries: a module added later
 * is found without any list to update.
 */
export interface SearchEntry {
  /** Unique key; for a command, its id (shortcut shown). */
  id: string;
  label: () => string;
  /** Shortcut id shown on the right (keymap), if any. */
  shortcut?: string;
  /** Small mark on the right when there is no shortcut: ▦ tab, ▶ guided tour. */
  mark?: string;
  run: () => void;
}

/** Ribbons currently rendered (RibbonEditable), by workbench. */
const [ribbons, setRibbons] = createSignal(new Map<string, () => RibbonGroupSpec[]>());

/** Called by RibbonEditable while it is mounted; returns the function that withdraws its buttons. */
export function registerSearchRibbon(bench: string, groups: () => RibbonGroupSpec[]): () => void {
  setRibbons((m) => new Map(m).set(bench, groups));
  return () =>
    setRibbons((m) => {
      if (m.get(bench) !== groups) return m;
      const n = new Map(m);
      n.delete(bench);
      return n;
    });
}

const soon = (classes?: () => Record<string, boolean>) => !!classes?.().soon;

export function searchEntries(): SearchEntry[] {
  const out: SearchEntry[] = [];
  const seen = new Set<string>();
  const labels = new Set<string>();
  const push = (e: SearchEntry, key = e.id) => {
    const label = e.label().trim();
    if (!label || seen.has(key) || labels.has(label.toLowerCase())) return;
    seen.add(key);
    labels.add(label.toLowerCase());
    out.push(e);
  };
  // Tours first: the menu entry of a tour (Help › Guided tours) then counts as a duplicate and the ▶ mark stays.
  for (const tour of tours()) push({ id: `tour.${tour.id}`, label: tour.title, mark: "▶", run: tour.run });
  for (const c of commands()) if (c.enabled?.() ?? true) push({ id: c.id, label: c.label, shortcut: c.id, run: c.run });
  for (const groups of ribbons().values())
    for (const g of groups()) {
      if (g.visible && !g.visible()) continue;
      for (const it of g.items) {
        if ((it.visible && !it.visible()) || it.disabled?.() || soon(it.classes)) continue;
        const id = it.cmd ?? it.action ?? it.id;
        push({ id, label: it.label, shortcut: id, run: it.run });
      }
    }
  const kind = activeKind();
  for (const tool of toolRegistry.list()) {
    if (tool.docKinds && !tool.docKinds.includes(kind)) continue;
    push({ id: `tool.${tool.id}`, label: tool.label, run: () => (tool.needs ? requireFeature(tool.needs, tool.run) : tool.run()) });
  }
  for (const tab of tabRegistry.list()) {
    if (!tab.open || tab.soon || tab.contextual || tab.disabled?.() || (tab.visible && !tab.visible())) continue;
    const open = tab.open;
    push({ id: `tab.${tab.id}`, label: tab.label, mark: "▦", run: () => (tab.license ? requireFeature(tab.license, open) : open()) });
  }
  return out;
}
