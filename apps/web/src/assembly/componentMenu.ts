import { skeletonDisplayOf } from "@solidus-cad/sdk";
import type { MenuItem } from "../components/ContextMenu.tsx";
import { t } from "../i18n.ts";
import { activeSection, toggleCut } from "../section.ts";
import { startSketch3D } from "../sketch3d/session.ts";
import { contributions, hasModuleAction, runModuleAction } from "../host.ts";
import { canPasteComponents, componentAt, setComponentsSuppressed, copySelection, copyToClipboard, cutToClipboard, deleteSelection, editInPlace, editPartInContext, locateComponent, partDoc, pasteFromClipboard, pickComponent, setFlexible, setOccurrenceColor, updateComponent, ws } from "../workspace.ts";
import { partLinkState } from "./external.ts";
import { openExternalRefs } from "./ExternalRefsDialog.tsx";
import { openReplaceDialog } from "./ReplaceDialog.tsx";
import { COLOR_SWATCHES, pickColor } from "../components/colorPick.ts";
import { asmSvg, FIXED_ICON } from "./mateIcons.ts";
import { isLight } from "./lightState.ts";
import { isUnloadedIn } from "../docfiles/unloaded.ts";
import { loadReference, unloadReference } from "../docfiles/documents.ts";
import { resolveParts } from "../workspace.ts";

/** Icons of the frequent actions (row at the top of the menu). */
const OPEN_ICON = asmSvg('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>');
const HIDE_ICON = asmSvg('<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 20 20 4"/>');
const LOCATE_ICON = asmSvg('<circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>');
const SHOW_ICON = asmSvg('<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5"/>');

/**
 * Context menu of an occurrence (assembly tree and 3D view): `path` is the top-level occurrence
 * or the part of a sub-assembly ("occurrence/part"). `rename`: in-place renaming (tree only).
 */
export function componentMenuItems(path: string, rename?: () => void): MenuItem[] {
  const c = componentAt(path);
  if (!c) return [];
  if (!ws.selection.includes(path)) pickComponent(path, false);
  const top = !path.includes("/");
  const part = !c.assemblyId && !!c.partId;
  const items: MenuItem[] = [];
  // Opening first: alone in its tab, or in place among the other parts.
  // Frequent actions as icons (open, hide / show, fix / float, locate), the rest as text.
  items.push({ label: c.assemblyId ? t("asm.openSub") : t("asm.open"), title: t(c.assemblyId ? "asm.tip.openSub" : "asm.tip.open"), icon: OPEN_ICON, run: () => editPartInContext(path) });
  if (top) items.push({ label: c.hidden ? t("asm.show") : t("asm.hide"), title: t(c.hidden ? "asm.tip.show" : "asm.tip.hide"), icon: c.hidden ? SHOW_ICON : HIDE_ICON, run: () => updateComponent(c.id, { hidden: !c.hidden }) });
  if (top && !c.pattern) items.push({ label: c.suppressed ? t("tree.unsuppress") : t("tree.suppress"), title: t("asm.cfg.suppressTip"), run: () => setComponentsSuppressed(ws.selection.includes(c.id) ? ws.selection : [c.id], !c.suppressed) });
  if (top) items.push({ label: c.fixed ? t("asm.unfix") : t("asm.fix"), title: t(c.fixed ? "asm.tip.unfix" : "asm.tip.fix"), icon: FIXED_ICON, run: () => updateComponent(c.id, { fixed: !c.fixed }) });
  items.push({ label: t("asm.locate"), title: t("asm.tip.locate"), icon: LOCATE_ICON, run: () => locateComponent(path) });
  // Lightweight part: recomputed on demand. Partial loading: the document of a top-level occurrence.
  if (part && isLight(c.partId)) items.push({ label: t("asm.resolve"), title: t("asm.light"), run: () => void resolveParts([c.partId]) });
  const ref = c.assemblyId ?? c.partId;
  if (top && ref && !c.skeleton) {
    if (isUnloadedIn(ws.activeId, ref)) items.push({ label: t("asm.load"), title: t("asm.unloaded"), run: () => void loadReference(ws.activeId, ref) });
    else items.push({ label: t("asm.unload"), title: t("asm.unloaded"), run: () => void unloadReference(ws.activeId, ref) });
  }
  if (part && !c.skeleton) items.push({ label: t("asm.editInPlace"), run: () => editInPlace(path) });
  if (part && partLinkState(c.partId)) items.push({ label: `${t("link.list")}…`, run: () => openExternalRefs(c.partId) });
  if (top && !c.skeleton) items.push({ label: `${t("asm.replace")}…`, run: () => openReplaceDialog(c.id) });
  if (!top) return items;

  for (const m of contributions("componentMenuItems")) items.push(...m.items(c.id));
  if (c.assemblyId) items.push({ label: c.flexible ? t("asm.makeRigid") : t("asm.makeFlexible"), run: () => setFlexible(c.id, !c.flexible) });
  if (rename) items.push({ label: t("tree.rename"), run: rename });
  if (!c.assemblyId) items.push({ label: c.skeleton ? t("asm.unskeleton") : t("asm.markSkeleton"), run: () => updateComponent(c.id, c.skeleton ? { skeleton: false } : { skeleton: true, fixed: true }) });
  if (c.skeleton) items.push({ label: t("s3d.new"), run: () => startSketch3D(undefined, c.id) });
  if (c.skeleton) {
    // Display of the skeleton bodies (the current one ticked); "ghost" is the default, not written.
    const current = skeletonDisplayOf(c);
    for (const [display, key] of [["ghost", "asm.skelGhost"], ["wire", "asm.skelWire"], ["hidden", "asm.skelHidden"]] as const) {
      items.push({
        label: `${current === display ? "✓ " : ""}${t(key)}`,
        run: () => updateComponent(c.id, { skeletonDisplay: display === "ghost" ? undefined : display }),
        ...(display === "ghost" ? { separator: true } : {}),
      });
    }
    // Picking in the view restricted to the published interfaces of the skeleton (off by default).
    items.push({ label: `${c.ifacesOnly ? "✓ " : ""}${t("iface.only")}`, run: () => updateComponent(c.id, { ifacesOnly: c.ifacesOnly ? undefined : true }) });
  }
  if (partDoc(c.partId)?.frameSource && hasModuleAction("frame.start")) {
    items.push({ label: t("frm.edit"), run: () => runModuleAction("frame.start", c.id) }, { label: t("frm.cutList"), run: () => runModuleAction("frame.cutList", c.partId) });
  }
  const section = activeSection();
  if (section) items.push({ label: section.excluded.includes(c.id) ? t("sec.doCut") : t("sec.noCut"), run: () => toggleCut(c.id) });
  if (!c.skeleton) {
    // Occurrence color: the selected occurrences if this one is among them, otherwise this one alone.
    const ids = ws.selection.includes(c.id) ? ws.asm!.components.filter((x) => ws.selection.includes(x.id) && !x.skeleton).map((x) => x.id) : [c.id];
    const current = c.color ?? partDoc(c.partId)?.appearance.color ?? "#8fa8c8";
    items.push({
      label: `${t("asm.color")}…`,
      run: () => pickColor(innerWidth / 2, innerHeight / 2, current, (col) => setOccurrenceColor(ids, col)),
      swatches: COLOR_SWATCHES.map((col) => ({ color: col, title: col, active: c.color === col, run: () => setOccurrenceColor(ids, col) })),
      swatchesBelow: true,
    });
    if (c.color) items.push({ label: t("asm.colorReset"), run: () => setOccurrenceColor(ids, null) });
  }
  items.push({ label: t("asm.clipCopy"), run: copyToClipboard, separator: true }, { label: t("asm.cut"), run: cutToClipboard });
  if (canPasteComponents()) items.push({ label: t("asm.paste"), run: () => void pasteFromClipboard() });
  items.push({ label: t("asm.duplicate"), run: copySelection }, { label: t("tree.delete"), run: deleteSelection, danger: true, separator: true });
  return items;
}
