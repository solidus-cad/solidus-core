import { createStore, reconcile, unwrap } from "solid-js/store";
import { acceptsRef, newId, type AssemblyDocument, type ComponentPattern, type ComponentPatternKind, type DatumRef, type DatumRole } from "@solidus-cad/sdk";
import { isPatternSeed } from "@solidus-cad/assembly";
import { t, type TKey } from "../i18n.ts";
import { asmLeaves, commitAsm, leafMatrix, mirroredPartOf, partMesh, patternSketchChoices, previewPatterns, setWs, ws } from "../workspace.ts";
import type { MatePick } from "@solidus-cad/viewer";
import { pathAccepts, setStart, toggleEdge } from "./patternPath.ts";
import { setMessage } from "../store.ts";
import { asmPlanes, cancelAsmPlane } from "./planes.ts";

/**
 * Editing of the component patterns of an assembly (Assembly › Pattern group): the pattern is previewed live
 * (copies created in the document without history), then validated as a single history entry.
 */

interface PatternEdit {
  id: string;
  /** Assembly being edited (the edit is dropped if another document becomes active). */
  docId: string;
  isNew: boolean;
  /** Assembly before editing: restored on cancel, history entry otherwise. */
  before: AssemblyDocument;
}

/**
 * Reference being picked in the view: direction / axis / plane ("ref"), direction 2 ("ref2"),
 * edges of the path ("path", curve) or start point on the path ("start", curve).
 */
export type PatternSlot = "ref" | "ref2" | "path" | "start";

export const [asmPattern, setAsmPattern] = createStore<{ edit: PatternEdit | null; slot: PatternSlot | null }>({ edit: null, slot: null });

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(unwrap(v))) as T;

export const PATTERN_KINDS: ComponentPatternKind[] = ["linear", "circular", "points", "curve", "mirror"];

/** Pattern being edited. */
export function editingPattern(): ComponentPattern | undefined {
  const e = asmPattern.edit;
  return e && e.docId === ws.activeId ? ws.asm?.patterns?.find((p) => p.id === e.id) : undefined;
}

/** Element role expected by the active slot (null: no picking in progress). */
export function patternRole(): DatumRole | null {
  const p = editingPattern();
  if (!p || !asmPattern.slot || asmPattern.slot === "path") return null;
  if (asmPattern.slot === "start") return "point";
  return p.kind === "mirror" ? "plane" : "axis";
}

/** Top-level occurrences of the selection that can be repeated. */
function selectedSeeds(): string[] {
  const a = ws.asm;
  if (!a) return [];
  const ids = [...new Set(ws.selection.map((k) => k.split("/")[0]!))];
  return ids.filter((id) => isPatternSeed(a.components.find((c) => c.id === id)));
}

function uniqueName(a: AssemblyDocument, kind: ComponentPatternKind): string {
  const base = t(`asm.pattern.${kind}` as TKey);
  let n = 1;
  while (a.patterns?.some((p) => p.name === `${base} ${n}`)) n++;
  return `${base} ${n}`;
}

function defaults(kind: ComponentPatternKind): Partial<ComponentPattern> {
  switch (kind) {
    case "linear":
      return { ref: { kind: "base", name: "X" }, count: "3", spacing: "50" };
    case "circular":
      return { ref: { kind: "base", name: "Z" }, count: "6", angle: "360" };
    case "points": {
      const c = patternSketchChoices().find((x) => x.sketch.points > 0);
      return { sketch: c ? { component: c.component, sketch: c.sketch.sketch } : null, reference: "seed" };
    }
    case "curve": {
      // No skeleton curve: the path is picked on the edges of a part.
      const c = patternSketchChoices().find((x) => x.sketch.curves);
      return { ...(c ? { sketch: { component: c.component, sketch: c.sketch.sketch } } : { path: "edges" as const, edges: null }), count: "4", spacingMode: "equal", spacing: "50", orientation: "translate" };
    }
    case "mirror":
      return { ref: { kind: "base", name: "YZ" }, offset: "0", hand: "same" };
  }
}

/** New pattern of the selected occurrences. */
export function beginPattern(kind: ComponentPatternKind): void {
  const a = ws.asm;
  if (!a) return;
  if (asmPattern.edit) confirmPattern();
  if (asmPlanes.edit) cancelAsmPlane();
  const seeds = selectedSeeds();
  if (!seeds.length) setMessage(t("asm.pattern.selectSeeds"));
  const before = clone(a);
  const p: ComponentPattern = { id: newId(), name: uniqueName(a, kind), kind, seeds, ...defaults(kind) };
  // The assembly picking modes are mutually exclusive.
  setWs({ mateDraft: null, gizmo: "none", insertOpen: false });
  previewPatterns((x) => void (x.patterns = [...(x.patterns ?? []), p]));
  setAsmPattern({ edit: { id: p.id, docId: ws.activeId, isNew: true, before }, slot: p.path === "edges" ? "path" : null });
}

export function editPattern(id: string): void {
  const a = ws.asm;
  if (!a?.patterns?.some((p) => p.id === id) || asmPattern.edit?.id === id) return;
  if (asmPattern.edit) confirmPattern();
  if (asmPlanes.edit) cancelAsmPlane();
  setWs({ mateDraft: null, gizmo: "none" });
  setAsmPattern({ edit: { id, docId: ws.activeId, isNew: false, before: clone(a) }, slot: null });
}

/** Modifies the pattern being edited (preview, no history). */
export function updatePattern(mutate: (p: ComponentPattern) => void): void {
  const id = editingPattern()?.id;
  if (!id) return;
  previewPatterns((a) => {
    const p = a.patterns?.find((x) => x.id === id);
    if (p) mutate(p);
  });
}

/** Seeds of the pattern being edited: the current selection. */
export function useSelectionAsSeeds(): void {
  const seeds = selectedSeeds().filter((id) => !ws.asm?.components.find((c) => c.id === id)?.pattern);
  if (!seeds.length) return setMessage(t("asm.pattern.selectSeeds"));
  updatePattern((p) => void (p.seeds = seeds));
}

export function setPatternSlot(slot: PatternSlot | null): void {
  setAsmPattern("slot", (s) => (s === slot ? null : slot));
}

/** Element picked in the view for the active slot. */
export function pickPatternRef(ref: DatumRef): void {
  const slot = asmPattern.slot;
  const role = patternRole();
  if (slot === "start") {
    // Start point of the copies on the path (curve).
    if (ref.kind !== "point" || !ref.component) return;
    let ok = false;
    const start = { component: ref.component, p: [...ref.p] as [number, number, number] };
    updatePattern((p) => void (ok = setStart(p, start, leafMatrix)));
    if (ok) setAsmPattern("slot", null);
    return;
  }
  if ((slot !== "ref" && slot !== "ref2") || !role || !acceptsRef(role, ref)) return;
  updatePattern((p) => void (p[slot] = ref));
  setAsmPattern("slot", null);
}

/** Occurrence whose edges can carry the path of the pattern being edited. */
export function patternEdgeAccepts(key: string): boolean {
  const p = editingPattern();
  return !!p && pathAccepts(ws.asm, p, key);
}

/** Edge clicked in the view ("path" slot): added to the path or removed from it. */
export function pickPatternEdge(pick: MatePick): void {
  if (asmPattern.slot !== "path" || !patternEdgeAccepts(pick.key)) return;
  const partId = asmLeaves().find((l) => l.key === pick.key)?.partId;
  updatePattern((p) => toggleEdge(p, pick, partId ? partMesh(partId) : null));
}

export function confirmPattern(): void {
  const e = asmPattern.edit;
  if (!e) return;
  setAsmPattern({ edit: null, slot: null });
  if (e.docId !== ws.activeId) return;
  const after = clone(ws.asm);
  if (!after) return;
  const p = after.patterns?.find((x) => x.id === e.id);
  if (!p || !p.seeds.length) {
    // Nothing to repeat: the pattern is not kept.
    setWs("asm", reconcile(e.before));
    previewPatterns();
    return;
  }
  // Mirror, opposite hand: mirrored version of each seed part (created once, kept with the pattern).
  if (p.kind === "mirror" && p.hand === "opposite") {
    const parts = { ...(p.mirroredParts ?? {}) };
    let missing = false;
    let sub = false;
    for (const id of p.seeds) {
      const c = after.components.find((x) => x.id === id);
      if (c?.assemblyId) sub = true;
      if (!c || c.assemblyId || parts[c.partId]) continue;
      const m = mirroredPartOf(c.partId);
      if (m) parts[c.partId] = m;
      else missing = true;
    }
    if (missing) setMessage(t("asm.pattern.mirrorPending"));
    else if (sub) setMessage(t("asm.pattern.mirrorSub"));
    p.mirroredParts = parts;
  }
  if (JSON.stringify(after.patterns) === JSON.stringify(e.before.patterns)) {
    setWs("asm", reconcile(e.before));
    previewPatterns();
    return;
  }
  // History entry: state before editing, then final state (the copies are regenerated by commitAsm).
  setWs("asm", reconcile(e.before));
  commitAsm((a) => void (a.patterns = after.patterns), clone(e.before));
}

export function cancelPattern(): void {
  const e = asmPattern.edit;
  if (!e) return;
  setAsmPattern({ edit: null, slot: null });
  if (e.docId !== ws.activeId) return;
  setWs("asm", reconcile(e.before));
  previewPatterns();
}

export function deletePattern(id: string): void {
  if (asmPattern.edit?.id === id) cancelPattern();
  commitAsm((a) => {
    a.patterns = (a.patterns ?? []).filter((p) => p.id !== id);
    if (!a.patterns.length) delete a.patterns;
  });
}

export function togglePatternSuppressed(id: string): void {
  commitAsm((a) => {
    const p = a.patterns?.find((x) => x.id === id);
    if (p) p.suppressed = !p.suppressed || undefined;
  });
}

/** Restores the copies skipped in a pattern. */
export function restoreSkipped(id: string): void {
  commitAsm((a) => {
    const p = a.patterns?.find((x) => x.id === id);
    if (p) delete p.skip;
  });
}

/** Copies of a pattern, in the order of the document. */
export function patternCopies(id: string) {
  return ws.asm?.components.filter((c) => c.pattern?.id === id) ?? [];
}
