import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import { COUPLING_MATES, evaluate, mateAccepts, type AssemblyComponent, type Mate, type MateRef, type MateType } from "@solidus-cad/sdk";
import { planeFeature } from "@solidus-cad/bench-part";
import { DatumPanel } from "../components/DatumPanel.tsx";
import {
  asmDatums,
  asmDatumViews,
  asmPlanes,
  beginAsmPlane,
  cancelAsmPlane,
  confirmAsmPlane,
  deleteAsmPlane,
  editAsmPlane,
  editingAsmPlane,
  renameAsmPlane,
  selectAsmPlane,
  setAsmPlaneSlot,
  toggleAsmPlane,
  updateAsmPlane,
} from "./planes.ts";
import { t, type TKey } from "../i18n.ts";
import { openContextMenu } from "../components/ContextMenu.tsx";
import { loadAllReferences, loadReference, unresolvedRefs } from "../docfiles/documents.ts";
import { isUnloadedIn, unloadedRefs } from "../docfiles/unloaded.ts";
import { isLight, lightParts } from "./lightState.ts";
import { watchLightweight } from "./lightweight.ts";
import {
  cancelMate,
  deleteMate,
  setMateDraft,
  insertSkeleton,
  pickSkeletonForMate,
  mateAcceptsRef,
  pickDatumForMate,
  skeletonChoices,
  partPlaneChoices,
  setMateLock,
  toggleAssemblyPlane,
  updateMate,
  editPartInContext,
  insertPart,
  insertAssembly,
  insertableAssemblies,
  assemblyDoc,
  occurrenceLabel,
  partDoc,
  newPart,
  openParts,
  pickComponent,
  armLocate,
  redesignMate,
  renameAssembly,
  renameGroup,
  setWs,
  ungroup,
  updateComponent,
  ws,
  hoverOccurrences,
  hoverMate,
  editMate,
  redesignMateSide,
  pickBasePlaneForMate,
  occurrenceFreedom,
  commitAsm,
  viewHovers,
  showAllComponents,
  asmLeaves,
  resolveParts,
  occurrenceInterfaces,
  occurrenceInterface,
  ifaceAcceptable,
  pickIfaceForMate,
  hoverIface,
  draggedIface,
  setDraggedIface,
  ifaceDropAccepts,
  dropIfaceForMate,
} from "../workspace.ts";
import { IFACE_ICONS, ifaceKindLabel, ifaceProblem } from "../interfaces.ts";
import { startSketch3D } from "../sketch3d/session.ts";
import { checkpointMenuItems } from "../components/CheckpointDialog.tsx";
import { componentMenuItems } from "./componentMenu.ts";
import { EnvelopeRows } from "./EnvelopeUi.tsx";
import { stepLabel, stepsOf } from "./frameSteps.ts";
import { PatternPanel } from "./PatternPanel.tsx";
import { ExplodePanel } from "./ExplodePanel.tsx";
import { partLinkState } from "./external.ts";
import { openExternalRefs } from "./ExternalRefsDialog.tsx";
import { PATTERN_ICONS } from "./patternIcons.ts";
import { BROKEN_ICON, FIXED_ICON, LOCK_ICON, MATE_ICONS } from "./mateIcons.ts";
import { asmPattern, deletePattern, editingPattern, editPattern, patternCopies, restoreSkipped, togglePatternSuppressed } from "./patternEdit.ts";
import { contributions, runModuleAction } from "../host.ts";
import { Stepper } from "../components/Stepper.tsx";
import { LengthInput } from "../components/LengthInput.tsx";
import { decodeLen, encodeLen, fmtVol, lenEvaluator, lenStep, withUnit } from "../units.ts";
import { parameterScope } from "../store.ts";
import { insertFromFile } from "../files.ts";

/** Label of the "value" field, depending on the constraint type. */
const mateValueLabel = (type: MateType) =>
  withUnit(t(type === "angle" ? "mate.valueDeg" : type === "rackpinion" ? "mate.valueRadius" : type === "gear" || type === "belt" ? "mate.valueRatio" : "mate.valueMm"));
/** Mates whose value is a length (distance, pinion radius): shown and typed in the display unit. */
const lengthMate = (type: MateType) => type === "distance" || type === "rackpinion";
const valuedMate = (type: MateType) => type === "distance" || type === "angle" || COUPLING_MATES.includes(type);
const MATE_TYPES: MateType[] = ["coincident", "concentric", "distance", "angle", "parallel", "perpendicular", "gear", "belt", "rackpinion"];
const BASE_PLANES = ["XY", "XZ", "YZ"] as const;
/** Default value of a constraint type (as when it is created). */
const defaultMateValue = (type: MateType) => (type === "angle" ? "90" : type === "distance" || type === "rackpinion" ? "10" : type === "gear" || type === "belt" ? "1" : undefined);

/** Editable value of a constraint (distance, angle, ratio): field + stepper; widens while it has the focus. */
function MateValue(p: { m: Mate }) {
  const set = (v: string) => updateMate(p.m.id, { value: v });
  return (
    <span class="with-stepper mate-stepper" onClick={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
      <Show
        when={lengthMate(p.m.type)}
        fallback={
          <>
            <input class="mate-value" value={p.m.value ?? ""} onChange={(e) => set(e.currentTarget.value)} aria-label={mateValueLabel(p.m.type)} />
            <Stepper get={() => p.m.value || "0"} set={set} />
          </>
        }
      >
        <input class="mate-value" value={decodeLen(p.m.value ?? "")} onChange={(e) => set(encodeLen(e.currentTarget.value))} aria-label={mateValueLabel(p.m.type)} />
        <Stepper get={() => decodeLen(p.m.value || "0")} set={(v) => set(encodeLen(v))} step={lenStep()} evalExpr={lenEvaluator(parameterScope)} />
      </Show>
    </span>
  );
}

/** 3D sketches of a skeleton part (refreshed on each change to an archived part). */
function sketches3d(c: AssemblyComponent): { id: string; name: string }[] | undefined {
  void ws.partRev;
  const list = partDoc(c.partId)?.features.filter((f) => f.type === "sketch3d").map((f) => ({ id: f.id, name: f.name })) ?? [];
  return list.length ? list : undefined;
}

/** Occurrence whose file (part or sub-assembly) cannot be found in the `owner` assembly. */
const refOf = (c: AssemblyComponent) => c.assemblyId ?? c.partId;
const lost = (owner: string, c: AssemblyComponent) => unresolvedRefs(owner).some((r) => r.id === refOf(c));
const missingTitle = (owner: string, c: AssemblyComponent) => {
  const r = unresolvedRefs(owner).find((x) => x.id === refOf(c));
  return t("miss.row").replace("{path}", r?.absolute ?? r?.path ?? "?");
};

/** Left panel of an assembly: occurrences (by group) and part insertion. */
export function AssemblyTree() {
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [refsOpen, setRefsOpen] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  const [closedSections, setClosedSections] = createSignal<Set<string>>(new Set());
  /** Occurrences whose row is folded the other way from its default (skeletons and frames open, the others closed). */
  const [toggledRows, setToggledRows] = createSignal<Set<string>>(new Set());
  const [dragComp, setDragComp] = createSignal<string | null>(null);
  /** Group under the dragged occurrence ("": out of the groups). */
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  /** Occurrence (or "@mate": the constraint panel) under an interface being dragged. */
  const [ifaceDrop, setIfaceDrop] = createSignal<string | null>(null);
  const a = () => ws.asm!;
  // Pattern copies are listed under their pattern.
  const ungrouped = () => a().components.filter((c) => !c.pattern && (!c.group || !a().groups.some((g) => g.id === c.group)));

  // Constraint status of the occurrences: solved again when the constraints or the fixed parts change, not when a part moves.
  const constraintKey = createMemo(() =>
    ws.asm ? JSON.stringify([ws.activeId, ws.asm.mates, ws.asm.components.map((c) => [c.id, !!c.fixed, !!c.flexible, c.assemblyId ?? ""])]) : "",
  );
  const freedom = createMemo(() => {
    constraintKey();
    return untrack(occurrenceFreedom);
  });
  /** Degrees of freedom left to an occurrence (6: no constraint; most free part of a flexible sub-assembly). */
  const dofOf = (c: AssemblyComponent): number => {
    const own = (id: string) => id === c.id || id.startsWith(`${c.id}/`);
    if (!a().mates.some((m) => !m.suppressed && !m.unresolved && (own(m.a.component) || own(m.b.component)))) return 6;
    const f = freedom();
    const values = Object.keys(f).filter(own).map((k) => f[k]!);
    return values.length ? Math.max(...values) : 6;
  };
  const statusTitle = (c: AssemblyComponent): string => {
    if (c.skeleton) return t("asm.skeleton");
    if (c.pattern) return t("asm.pattern.driven");
    if (c.fixed) return t("asm.fixed");
    const n = dofOf(c);
    return n === 0 ? t("asm.dof.full") : `${t("asm.dof.under")} · ${n} ${t("sk.dof")}`;
  };

  const menu = (ev: MouseEvent, c: AssemblyComponent) => openContextMenu(ev, componentMenuItems(c.id, () => setRenaming(c.id)));

  // --- Display names: base name, instance number (per part file), active configuration -----------------------
  /**
   * Occurrence name split for display: `Vis M6 <2> (M6×20)`. The instance number is the rank among the occurrences
   * of the same file, all configurations together (the number written in the name at insertion could repeat after
   * a replacement); pattern copies ("Vis <1> (2)") keep their name as it is.
   */
  const display = (c: AssemblyComponent, list: AssemblyComponent[]) => {
    const doc = c.assemblyId ? undefined : partDoc(c.partId);
    const config = doc?.family?.rows[doc.family.active]?.name;
    const copy = !!c.pattern;
    let base = copy ? c.name : c.name.replace(/\s*<\d+>$/, "");
    if (config && base.endsWith(` - ${config}`)) base = base.slice(0, -(config.length + 3));
    const fileOf = (x: AssemblyComponent) => x.assemblyId ?? partDoc(x.partId)?.familyOrigin ?? x.partId;
    const index = c.skeleton || copy ? 0 : list.filter((x) => !x.skeleton && !x.pattern && fileOf(x) === fileOf(c)).findIndex((x) => x.id === c.id) + 1;
    return { base, index, config };
  };
  const Name = (p: { c: AssemblyComponent; list: AssemblyComponent[] }) => {
    const d = () => display(p.c, p.list);
    return (
      <span class="name">
        {d().base}
        <Show when={d().index > 0}>
          <span class="inst"> &lt;{d().index}&gt;</span>
        </Show>
        <Show when={d().config}>
          <span class="cfg"> ({d().config})</span>
        </Show>
      </span>
    );
  };

  // --- Filter ---------------------------------------------------------------------------------------------------
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const filtering = () => filter().trim().length > 0;
  const matches = (s: string) => !filtering() || fold(s).includes(fold(filter().trim()));
  const compMatches = (c: AssemblyComponent): boolean =>
    !filtering() || matches(c.name) || (!!c.assemblyId && !!assemblyDoc(c.assemblyId)?.components.some((x) => matches(x.name)));
  const datumName = (id: string) => {
    const base = /^@(XY|XZ|YZ)$/.exec(id)?.[1];
    return base ? t(`sk.plane${base}` as TKey) : (a().planes?.find((p) => p.id === id)?.name ?? "?");
  };
  /** Element of a constraint: reference plane, occurrence, or "occurrence:interface" for a published interface. */
  const refName = (r: MateRef) => {
    if (r.datum) return datumName(r.datum);
    void ws.partRev;
    const iface = r.iface ? occurrenceInterface(r.component, r.iface)?.iface.name : undefined;
    return iface ? `${occurrenceLabel(r.component)}:${iface}` : occurrenceLabel(r.component);
  };
  /** Why a constraint is flagged: an interface that no longer resolves, or an element lost after a replacement. */
  const unresolvedTitle = (m: Mate) => {
    const sides = m.unresolved === "ab" ? [m.a, m.b] : m.unresolved === "a" ? [m.a] : m.unresolved === "b" ? [m.b] : [];
    const r = sides.find((x) => x.iface);
    if (!r) return t("mate.unresolved");
    const name = occurrenceInterface(r.component, r.iface!)?.iface.name;
    return name ? t("iface.mateMissing").replace("{name}", name).replace("{occ}", occurrenceLabel(r.component)) : t("iface.mateDeleted").replace("{occ}", occurrenceLabel(r.component));
  };
  const mateMatches = (m: Mate) => !filtering() || matches(t(`mate.${m.type}` as TKey)) || matches(refName(m.a)) || matches(refName(m.b));

  // --- Collapsible sections and rows ----------------------------------------------------------------------------
  const sectionOpen = (k: string) => filtering() || !closedSections().has(k);
  const toggleSection = (k: string) =>
    setClosedSections((s) => {
      const n = new Set(s);
      if (!n.delete(k)) n.add(k);
      return n;
    });
  const SectionTitle = (p: { k: string; label: string; count: number }) => (
    <button
      class="tree-section-title"
      classList={{ "drop-target": p.k === "components" && dropTarget() === "" }}
      onClick={() => toggleSection(p.k)}
      onDragOver={(e) => {
        if (p.k !== "components" || !dragComp()) return;
        e.preventDefault();
        e.dataTransfer!.dropEffect = "move";
        setDropTarget("");
      }}
      onDragLeave={() => dropTarget() === "" && setDropTarget(null)}
      onDrop={(e) => {
        if (p.k !== "components" || !dragComp()) return;
        e.preventDefault();
        moveToGroup(undefined);
      }}
    >
      <span class="chevron" classList={{ open: sectionOpen(p.k) }}>
        ▸
      </span>
      {p.label}
      <span class="count">{p.count}</span>
    </button>
  );
  /** Constraints attached to an occurrence (or to one of the parts of its flexible sub-assembly). */
  const matesOf = (id: string) => a().mates.filter((m) => [m.a.component, m.b.component].some((x) => x === id || x?.startsWith(`${id}/`)));
  const openByDefault = (c: AssemblyComponent) => !!c.skeleton || !!partDoc(c.partId)?.frameSource;
  const rowOpen = (c: AssemblyComponent) => openByDefault(c) !== toggledRows().has(c.id);
  const toggleRow = (id: string) =>
    setToggledRows((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  /** Groups: open by default. */
  const groupOpen = (id: string) => !toggledRows().has(id);
  const hasChildren = (c: AssemblyComponent) =>
    !!c.assemblyId || matesOf(c.id).length > 0 || !!(c.skeleton && sketches3d(c)) || (!c.assemblyId && !!partDoc(c.partId)?.interfaces?.length) || !!(partDoc(c.partId)?.frameSource && stepsOf(partDoc(c.partId)).length);

  // --- Drag and drop of occurrences into groups -----------------------------------------------------------------
  /** Moves the dragged occurrence (with the selection, if it belongs to it) into a group, or out of the groups. */
  const moveToGroup = (group: string | undefined) => {
    const id = dragComp();
    setDragComp(null);
    setDropTarget(null);
    if (!id) return;
    const ids = ws.selection.includes(id) ? ws.selection.filter((x) => !x.includes("/")) : [id];
    if (ids.every((x) => a().components.find((c) => c.id === x)?.group === group)) return;
    commitAsm((doc) => {
      for (const c of doc.components) {
        if (!ids.includes(c.id) || c.pattern) continue;
        if (group) c.group = group;
        else delete c.group;
      }
    });
  };

  const mateMenu = (m: Mate) => [
    ...(m.unresolved ? [{ label: t("mate.redesign"), run: () => redesignMate(m.id) }] : [{ label: t("tree.edit"), run: () => editMate(m.id) }]),
    { label: t("mate.flip"), run: () => updateMate(m.id, { flip: !m.flip }) },
    ...(m.type === "concentric" && m.a.kind === "axis" && m.b.kind === "axis"
      ? [{ label: m.lockRotation ? t("mate.unlockRotation") : t("mate.lockRotation"), run: () => setMateLock(m.id, !m.lockRotation) }]
      : []),
    { label: m.suppressed ? t("tree.unsuppress") : t("tree.suppress"), run: () => updateMate(m.id, { suppressed: !m.suppressed }) },
    { label: t("tree.delete"), run: () => deleteMate(m.id), danger: true },
  ];
  /** Constraint under an occurrence: its type and the other element, read only. */
  const OwnMateRow = (p: { m: Mate; owner: string }) => {
    const mine = (r: MateRef) => r.component === p.owner || r.component?.startsWith(`${p.owner}/`);
    const other = () => (mine(p.m.a) && !mine(p.m.b) ? p.m.b : mine(p.m.b) && !mine(p.m.a) ? p.m.a : p.m.b);
    return (
      <div
        class="tree-row sub-row mate-row"
        classList={{ suppressed: !!p.m.suppressed, error: ws.failing.includes(p.m.id) || !!p.m.unresolved, active: ws.mateEdit === p.m.id }}
        title={p.m.unresolved ? unresolvedTitle(p.m) : `${t(`mate.${p.m.type}` as TKey)} · ${refName(p.m.a)} ↔ ${refName(p.m.b)}`}
        onDblClick={() => (p.m.unresolved ? redesignMate(p.m.id) : editMate(p.m.id))}
        onMouseEnter={() => hoverMate(p.m)}
        onMouseLeave={() => hoverMate(null)}
        onContextMenu={(e) => {
          e.stopPropagation();
          openContextMenu(e, mateMenu(p.m));
        }}
      >
        <span class="icon" innerHTML={p.m.unresolved ? BROKEN_ICON : MATE_ICONS[p.m.type]} />
        <span class="name">
          {t(`mate.${p.m.type}` as TKey)}
          <span class="mate-refs"> · {refName(other())}</span>
        </span>
        <Show when={p.m.lockRotation}>
          <span class="icon mini" innerHTML={LOCK_ICON} title={t("mate.lockRotation")} />
        </Show>
        <Show when={valuedMate(p.m.type)}>
          <MateValue m={p.m} />
        </Show>
      </div>
    );
  };

  const Row = (p: { c: AssemblyComponent }) => (
    <>
    <div
      class="tree-row"
      classList={{
        active: ws.selection.includes(p.c.id),
        hovered: viewHovers(p.c.id),
        suppressed: !!p.c.hidden || !!p.c.suppressed,
        missing: lost(ws.activeId, p.c),
        dragging: dragComp() === p.c.id,
        "drop-target": ifaceDrop() === p.c.id,
      }}
      title={lost(ws.activeId, p.c) ? missingTitle(ws.activeId, p.c) : undefined}
      draggable={!p.c.pattern && renaming() !== p.c.id}
      onDragOver={(e) => {
        // An interface dragged from another occurrence: a constraint toward this one.
        if (!ifaceDropAccepts(p.c.id)) return;
        e.preventDefault();
        e.dataTransfer!.dropEffect = "link";
        setIfaceDrop(p.c.id);
      }}
      onDragLeave={() => ifaceDrop() === p.c.id && setIfaceDrop(null)}
      onDrop={(e) => {
        const d = draggedIface();
        if (!d || !ifaceDropAccepts(p.c.id)) return;
        e.preventDefault();
        e.stopPropagation();
        setIfaceDrop(null);
        setDraggedIface(null);
        dropIfaceForMate(d.component, d.iface, p.c.id);
      }}
      onDragStart={(e) => {
        e.dataTransfer!.effectAllowed = "move";
        e.dataTransfer!.setData("text/plain", p.c.name);
        setDragComp(p.c.id);
      }}
      onDragEnd={() => {
        setDragComp(null);
        setDropTarget(null);
      }}
      onClick={(e) => pickComponent(p.c.id, e.ctrlKey || e.metaKey || e.shiftKey)}
      onDblClick={() => editPartInContext(p.c.id)}
      onContextMenu={(e) => menu(e, p.c)}
      onMouseEnter={() => {
        hoverOccurrences([p.c.id]);
        armLocate(p.c.id);
      }}
      onMouseLeave={() => {
        hoverOccurrences([]);
        armLocate(null);
      }}
      onPointerDown={() => armLocate(null)}
    >
      <Show when={hasChildren(p.c)} fallback={<span class="twisty" />}>
        <button
          class="twisty"
          aria-expanded={rowOpen(p.c)}
          onClick={(e) => {
            e.stopPropagation();
            toggleRow(p.c.id);
          }}
          onDblClick={(e) => e.stopPropagation()}
        >
          <span class="chevron" classList={{ open: rowOpen(p.c) }}>
            ▸
          </span>
        </button>
      </Show>
      <span
        class="asm-icon"
        classList={{ "dof-full": !p.c.skeleton && !p.c.pattern && !p.c.fixed && dofOf(p.c) === 0 }}
        title={statusTitle(p.c)}
      >
        {p.c.skeleton ? "⌗" : p.c.pattern ? "⁘" : p.c.assemblyId ? "⧉" : p.c.fixed ? "📌" : dofOf(p.c) === 0 ? "◆" : "◇"}
      </span>
      <Show when={renaming() === p.c.id} fallback={<Name c={p.c} list={a().components} />}>
        <input
          class="rename"
          value={p.c.name}
          ref={(el) => queueMicrotask(() => el.select())}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setRenaming(null);
          }}
          onBlur={(e) => {
            if (renaming() === p.c.id && e.currentTarget.value.trim()) updateComponent(p.c.id, { name: e.currentTarget.value.trim() });
            setRenaming(null);
          }}
        />
      </Show>
      <Show when={!p.c.assemblyId && isLight(p.c.partId)}>
        <span class="light-badge" title={t("asm.light")} data-testid="asm-light-badge" style={{ opacity: 0.7 }}>
          🪶
        </span>
      </Show>
      <Show when={isUnloadedIn(ws.activeId, p.c.assemblyId ?? p.c.partId)}>
        <span
          class="unloaded-badge"
          title={`${t("asm.unloaded")} — ${t("asm.load")}`}
          data-testid="asm-unloaded-badge"
          style={{ opacity: 0.7, cursor: "pointer" }}
          onClick={(e) => {
            e.stopPropagation();
            void loadReference(ws.activeId, p.c.assemblyId ?? p.c.partId);
          }}
        >
          ⬚
        </span>
      </Show>
      <Show when={!p.c.assemblyId && partLinkState(p.c.partId)}>
        {(st) => (
          <span
            class="link-badge"
            classList={{ broken: st() === "broken", suspended: st() === "suspended" }}
            title={`${t("link.inContext")} — ${t(st() === "broken" ? "link.state.broken" : st() === "suspended" ? "link.state.suspended" : "link.state.ok")}`}
            data-testid="asm-link-badge"
            onClick={(e) => {
              e.stopPropagation();
              openExternalRefs(p.c.partId);
            }}
          >
            {st() === "broken" ? "⚠" : st() === "suspended" ? "❄" : "🔗"}
          </span>
        )}
      </Show>
      <Show when={p.c.assemblyId}>
        <span class="flex-badge" title={p.c.flexible ? t("asm.flexible") : t("asm.rigid")}>
          {p.c.flexible ? "⇄" : "▣"}
        </span>
      </Show>
      <For each={contributions("componentBadges")}>{(b) => <Dynamic component={b.component} componentId={p.c.id} />}</For>
      <button
        class="icon-btn eye"
        classList={{ off: !!p.c.hidden }}
        title={p.c.hidden ? t("asm.show") : t("asm.hide")}
        onClick={(e) => {
          e.stopPropagation();
          updateComponent(p.c.id, { hidden: !p.c.hidden });
        }}
      >
        {p.c.hidden ? "◌" : "●"}
      </button>
    </div>
    <Show when={rowOpen(p.c) && hasChildren(p.c)}>
    <Show when={p.c.skeleton ? sketches3d(p.c) : undefined}>
      {(list) => (
        <div class="group-children sub-children">
          <For each={list()}>
            {(f) => (
              <div
                class="tree-row sub-row"
                title={t("s3d.editHint")}
                onDblClick={() => startSketch3D(f.id, p.c.id)}
                onContextMenu={(e) => openContextMenu(e, [{ label: t("s3d.edit"), run: () => startSketch3D(f.id, p.c.id) }])}
              >
                <span class="asm-icon">⟋</span>
                <span class="name">{f.name}</span>
              </div>
            )}
          </For>
        </div>
      )}
    </Show>
    <Show when={p.c.skeleton}>
      <EnvelopeRows c={p.c} />
    </Show>
    <Show when={partDoc(p.c.partId)?.frameSource && stepsOf(partDoc(p.c.partId)).length ? stepsOf(partDoc(p.c.partId)) : undefined}>
      {(list) => (
        <div class="group-children sub-children">
          <For each={list()}>
            {(f) => (
              <div
                class="tree-row sub-row"
                classList={{ error: !!ws.featureErrors[p.c.partId]?.[f.id] }}
                title={ws.featureErrors[p.c.partId]?.[f.id] ?? t("frm.editHint")}
                onDblClick={() => runModuleAction("frame.start", p.c.id, f.id)}
                onContextMenu={(e) => openContextMenu(e, [{ label: t("frm.edit"), run: () => runModuleAction("frame.start", p.c.id, f.id) }])}
              >
                <span class="asm-icon">▭</span>
                <span class="name">{(void ws.partRev, stepLabel(f))}</span>
              </div>
            )}
          </For>
        </div>
      )}
    </Show>
    <Show when={p.c.assemblyId ? assemblyDoc(p.c.assemblyId) : undefined}>
      {(sub) => (
        <div class="group-children sub-children">
          <For each={sub().components.filter((x) => !x.skeleton)}>
            {(child) => {
              const key = () => (p.c.flexible ? `${p.c.id}/${child.id}` : p.c.id);
              return (
                <div
                  class="tree-row sub-row"
                  classList={{ active: ws.selection.includes(`${p.c.id}/${child.id}`), hovered: viewHovers(`${p.c.id}/${child.id}`), suppressed: !!child.hidden || !!p.c.hidden, missing: lost(p.c.assemblyId!, child) }}
                  title={lost(p.c.assemblyId!, child) ? missingTitle(p.c.assemblyId!, child) : undefined}
                  onClick={(e) => pickComponent(key(), e.ctrlKey || e.metaKey || e.shiftKey)}
                  onDblClick={() => editPartInContext(`${p.c.id}/${child.id}`)}
                  onMouseEnter={() => {
                    hoverOccurrences([`${p.c.id}/${child.id}`]);
                    armLocate(`${p.c.id}/${child.id}`);
                  }}
                  onMouseLeave={() => {
                    hoverOccurrences([]);
                    armLocate(null);
                  }}
                  onPointerDown={() => armLocate(null)}
                  onContextMenu={(e) => {
                    e.stopPropagation();
                    openContextMenu(e, componentMenuItems(`${p.c.id}/${child.id}`));
                  }}
                >
                  <span class="asm-icon">{child.assemblyId ? "⧉" : "◇"}</span>
                  <Name c={child} list={sub().components} />
                  <Show when={!child.assemblyId && isLight(child.partId)}>
                    <span class="light-badge" title={t("asm.light")} style={{ opacity: 0.7 }}>
                      🪶
                    </span>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      )}
    </Show>
    <Show when={!p.c.assemblyId && occurrenceInterfaces(p.c.id).some((r) => r.iface.kind !== "body") ? occurrenceInterfaces(p.c.id).filter((r) => r.iface.kind !== "body") : undefined}>
      {(list) => (
        <div class="group-children sub-children" data-testid="asm-ifaces">
          <div class="tree-subtitle">
            {t("iface.title")} <span class="count">{list().length}</span>
          </div>
          <For each={list()}>
            {(row) => {
              const pickable = () => !!ws.mateDraft && ifaceAcceptable(p.c.id, row.iface.id);
              const draggable = () => row.res.ok && row.res.kind !== "param";
              const value = () => (row.res.ok && row.res.kind === "param" ? row.res.value : undefined);
              return (
                <div
                  class="tree-row sub-row iface-row"
                  classList={{ error: !row.res.ok, pickable: pickable() }}
                  data-testid="asm-iface-row"
                  title={[ifaceKindLabel(row.iface.kind), row.iface.note, ifaceProblem(row.res), ws.mateDraft && !pickable() ? t("mate.incompatible") : ws.mateDraft ? t("iface.pickForMate") : "", draggable() ? t("iface.dragTip") : ""].filter(Boolean).join(" · ")}
                  draggable={draggable()}
                  onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer!.effectAllowed = "link";
                    e.dataTransfer!.setData("text/plain", row.iface.name);
                    setDraggedIface({ component: p.c.id, iface: row.iface.id });
                  }}
                  onDragEnd={() => {
                    setDraggedIface(null);
                    setIfaceDrop(null);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (pickable()) pickIfaceForMate(p.c.id, row.iface.id);
                  }}
                  onMouseEnter={() => hoverIface(p.c.id, row.iface.id)}
                  onMouseLeave={() => hoverIface(null)}
                >
                  <span class="asm-icon">{IFACE_ICONS[row.iface.kind]}</span>
                  <span class="name">{row.iface.name}</span>
                  <Show when={value() !== undefined}>
                    <span class="param-value">{String(Math.round(value()! * 1000) / 1000)}</span>
                  </Show>
                  <Show when={!row.res.ok && (row.res as { reason: string }).reason !== "pending"}>
                    <span class="iface-problem">⚠ {ifaceProblem(row.res)}</span>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      )}
    </Show>
    <Show when={matesOf(p.c.id).length > 0}>
      <div class="group-children sub-children">
        <div class="tree-subtitle">
          {t("mate.title")} <span class="count">{matesOf(p.c.id).length}</span>
        </div>
        <For each={matesOf(p.c.id)}>{(m) => <OwnMateRow m={m} owner={p.c.id} />}</For>
      </div>
    </Show>
    </Show>
    </>
  );

  /** Menu of the assembly itself (its name at the top, or an empty area of the tree): show all, checkpoints. */
  const rootMenu = (ev: MouseEvent) => {
    const el = ev.target as HTMLElement;
    if (ev.defaultPrevented || el.closest("textarea, select") || (el.closest("input") && !el.classList.contains("asm-name"))) return;
    openContextMenu(ev, [{ label: t("asm.showAll"), title: t("asm.tip.showAll"), run: showAllComponents }, ...checkpointMenuItems()]);
  };

  watchLightweight();
  /** Lightweight parts of this assembly, and its unloaded references (Resolve all, Load all). */
  const lightCount = () => {
    const light = lightParts();
    return light.size ? new Set(asmLeaves(a()).filter((l) => light.has(l.partId)).map((l) => l.partId)).size : 0;
  };
  const unloadedCount = () => unloadedRefs(ws.activeId).length;

  return (
    <div class="tree asm-tree" onContextMenu={rootMenu}>
      <div class="tree-section">
        <input class="asm-name" value={a().name} onChange={(e) => renameAssembly(e.currentTarget.value)} aria-label={t("prop.name")} />
        <Show when={lightCount() || unloadedCount()}>
          <div class="asm-light-bar" style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", margin: "4px 0" }}>
            <Show when={lightCount()}>
              <button class="link-btn" data-testid="asm-resolve-all" title={t("asm.tip.resolveAll")} onClick={() => resolveParts()}>
                🪶 {t("asm.resolveAll").replace("{n}", String(lightCount()))}
              </button>
            </Show>
            <Show when={unloadedCount()}>
              <button class="link-btn" data-testid="asm-load-all" title={t("asm.unloaded")} onClick={() => void loadAllReferences(ws.activeId)}>
                ⬚ {t("asm.loadAll").replace("{n}", String(unloadedCount()))}
              </button>
            </Show>
          </div>
        </Show>
        <input
          class="tree-filter"
          type="search"
          value={filter()}
          placeholder={t("tree.filter")}
          aria-label={t("tree.filter")}
          onInput={(e) => setFilter(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Escape" && setFilter("")}
        />
      </div>
      <Show when={editingAsmPlane()}>
        {(p) => (
          <DatumPanel
            icon={planeFeature.icon}
            name={p().name}
            onName={renameAsmPlane}
            def={p().def}
            error={asmDatums().get(p().id)?.error}
            slot={asmPlanes.slot}
            onSlot={setAsmPlaneSlot}
            onChange={updateAsmPlane}
            datums={(a().planes ?? []).slice(0, (a().planes ?? []).findIndex((x) => x.id === p().id)).map((x) => ({ id: x.id, name: x.name }))}
            componentName={occurrenceLabel}
            evalExpr={(e) => {
              try {
                return { value: evaluate(e, new Map()) };
              } catch (err) {
                return { error: (err as Error).message };
              }
            }}
            onOk={confirmAsmPlane}
            onCancel={cancelAsmPlane}
          />
        )}
      </Show>
      <Show when={editingPattern()}>{(p) => <PatternPanel pattern={p()} />}</Show>
      <ExplodePanel />
      <Show when={ws.mateEdit ? a().mates.find((x) => x.id === ws.mateEdit) : undefined}>
        {(m) => {
          // Elements of the constraint highlighted while its panel is open.
          createEffect(() => hoverMate(m()));
          onCleanup(() => hoverMate(null));
          const changeType = (type: MateType) => {
            const cur = m();
            const keepValue = valuedMate(type) && (lengthMate(type) === lengthMate(cur.type) && (type === "angle") === (cur.type === "angle"));
            updateMate(cur.id, { type, value: valuedMate(type) ? (keepValue ? cur.value : defaultMateValue(type)) : undefined, lockRotation: type === "concentric" ? cur.lockRotation : undefined });
          };
          const RefLine = (q: { side: "a" | "b" }) => (
            <div class="mate-edit-ref">
              <span class="mate-edit-ref-name" title={refName(m()[q.side])}>
                {t(q.side === "a" ? "mate.first" : "mate.second")} : {refName(m()[q.side])} ({t(`mate.kind.${m()[q.side].kind}` as TKey)})
              </span>
              <button class="link-btn" onClick={() => redesignMateSide(m().id, q.side)}>
                {t("mate.redesign")}
              </button>
            </div>
          );
          return (
            <div class="tree-section insert-panel mate-edit">
              <div class="tree-section-title static">{t("mate.edit")}</div>
              <label class="field">
                <span>{t("mate.type")}</span>
                <select value={m().type} onChange={(e) => changeType(e.currentTarget.value as MateType)}>
                  <For each={MATE_TYPES.filter((ty) => ty === m().type || mateAccepts(ty, m().a.kind, m().b.kind))}>{(ty) => <option value={ty}>{t(`mate.${ty}` as TKey)}</option>}</For>
                </select>
              </label>
              <RefLine side="a" />
              <RefLine side="b" />
              <Show when={valuedMate(m().type)}>
                <label class="field">
                  <span>{mateValueLabel(m().type)}</span>
                  <MateValue m={m()} />
                </label>
              </Show>
              <label class="check">
                <input type="checkbox" checked={!!m().flip} onChange={(e) => updateMate(m().id, { flip: e.currentTarget.checked })} />
                {t("mate.flip")}
              </label>
              <Show when={m().type === "concentric" && m().a.kind === "axis" && m().b.kind === "axis"}>
                <label class="check">
                  <input type="checkbox" checked={!!m().lockRotation} onChange={(e) => setMateLock(m().id, e.currentTarget.checked)} />
                  {t("mate.lockRotation")}
                </label>
              </Show>
              <label class="check">
                <input type="checkbox" checked={!!m().suppressed} onChange={(e) => updateMate(m().id, { suppressed: e.currentTarget.checked })} />
                {t("tree.suppress")}
              </label>
              <Show when={ws.failing.includes(m().id)}>
                <p class="empty mate-error">{t("mate.failing")}</p>
              </Show>
              <div class="family-actions">
                <button class="link-btn danger" onClick={() => deleteMate(m().id)}>
                  {t("tree.delete")}
                </button>
                <button class="link-btn" onClick={() => editMate(null)}>
                  {t("mate.close")}
                </button>
              </div>
            </div>
          );
        }}
      </Show>
      <Show when={ws.mateDraft}>
        {(d) => (
          <div
            class="tree-section insert-panel"
            classList={{ "drop-target": ifaceDrop() === "@mate" }}
            data-testid="mate-panel"
            onDragOver={(e) => {
              // Interface dragged from the tree: element of this constraint.
              const g = draggedIface();
              if (!g || !ifaceAcceptable(g.component, g.iface)) return;
              e.preventDefault();
              e.dataTransfer!.dropEffect = "link";
              setIfaceDrop("@mate");
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null) && ifaceDrop() === "@mate") setIfaceDrop(null);
            }}
            onDrop={(e) => {
              const g = draggedIface();
              if (!g) return;
              e.preventDefault();
              setIfaceDrop(null);
              setDraggedIface(null);
              dropIfaceForMate(g.component, g.iface, null);
            }}
          >
            <div class="tree-section-title static">
              {t("mate.new")} : {t(`mate.${d().type}` as TKey)}
            </div>
            <Show when={d().a}>
              {(r) => (
                <p class="empty">
                  {t("mate.first")} : {refName(r())} ({t(`mate.kind.${r().kind}` as TKey)})
                </p>
              )}
            </Show>
            <p class="empty">{d().a ? t("mate.pickB") : t("mate.pickA")}</p>
            <Show when={d().type === "distance" || d().type === "angle" || COUPLING_MATES.includes(d().type)}>
              <label class="field">
                <span>{mateValueLabel(d().type)}</span>
                <Show when={lengthMate(d().type)} fallback={<input value={d().value} onInput={(e) => setMateDraft({ value: e.currentTarget.value })} />}>
                  <LengthInput value={d().value} onValue={(v) => setMateDraft({ value: v })} noStepper />
                </Show>
              </label>
            </Show>
            <label class="check">
              <input type="checkbox" checked={d().flip} onChange={(e) => setMateDraft({ flip: e.currentTarget.checked })} />
              {t("mate.flip")}
            </label>
            <Show when={d().type === "concentric" && d().a?.kind !== "point"}>
              <label class="check">
                <input type="checkbox" checked={d().lockRotation} onChange={(e) => setMateDraft({ lockRotation: e.currentTarget.checked })} />
                {t("mate.lockRotation")}
              </label>
            </Show>
            <Show when={partPlaneChoices().some((c) => mateAcceptsRef(c.component, "plane"))}>
              <label class="field">
                <span>{t("mate.partPlane")}</span>
                <select
                  value=""
                  onChange={(e) => {
                    const c = partPlaneChoices()[Number(e.currentTarget.value)];
                    if (c) pickSkeletonForMate(c.component, c.entity);
                    e.currentTarget.value = "";
                  }}
                >
                  <option value="">—</option>
                  <For each={partPlaneChoices()}>
                    {(c, i) => (
                      <Show when={mateAcceptsRef(c.component, "plane")}>
                        <option value={i()}>
                          {occurrenceLabel(c.component)} — {c.entity.label}
                        </option>
                      </Show>
                    )}
                  </For>
                </select>
              </label>
            </Show>
            <Show when={skeletonChoices().some((c) => mateAcceptsRef(c.component, c.entity.kind))}>
              <label class="field">
                <span>{t("mate.skeletonRef")}</span>
                <select
                  value=""
                  onChange={(e) => {
                    const c = skeletonChoices()[Number(e.currentTarget.value)];
                    if (c) pickSkeletonForMate(c.component, c.entity);
                    e.currentTarget.value = "";
                  }}
                >
                  <option value="">—</option>
                  <For each={skeletonChoices()}>
                    {(c, i) => (
                      <Show when={mateAcceptsRef(c.component, c.entity.kind)}>
                        <option value={i()}>{c.entity.label}</option>
                      </Show>
                    )}
                  </For>
                </select>
              </label>
            </Show>
            <Show when={mateAcceptsRef("", "plane") && !d().a?.datum}>
              <label class="field">
                <span>{t("datum.mateRef")}</span>
                <select
                  value=""
                  onChange={(e) => {
                    const id = e.currentTarget.value;
                    const base = BASE_PLANES.find((b) => `@${b}` === id);
                    const v = asmDatumViews().find((x) => x.id === id);
                    if (base) pickBasePlaneForMate(base);
                    else if (v) pickDatumForMate(v.id, v.frame);
                    e.currentTarget.value = "";
                  }}
                >
                  <option value="">—</option>
                  <For each={BASE_PLANES}>{(b) => <option value={`@${b}`}>{t(`sk.plane${b}` as TKey)}</option>}</For>
                  <For each={asmDatumViews()}>{(v) => <option value={v.id}>{a().planes?.find((p) => p.id === v.id)?.name}</option>}</For>
                </select>
              </label>
            </Show>
            <div class="family-actions">
              <button class="link-btn" onClick={cancelMate}>
                {t("prop.cancel")}
              </button>
            </div>
          </div>
        )}
      </Show>
      <Show when={ws.insertOpen}>
        <div class="tree-section insert-panel">
          <div class="tree-section-title static">{t("asm.insertTitle")}</div>
          <For each={openParts()} fallback={<p class="empty">{t("asm.noParts")}</p>}>
            {(p) => (
              <button class="tree-row insert-row" onClick={() => insertPart(p.id)}>
                <span class="asm-icon">◇</span>
                <span class="name">{p.name}</span>
              </button>
            )}
          </For>
          <Show when={insertableAssemblies().length > 0}>
            <div class="tree-section-title static">{t("asm.subAssemblies")}</div>
            <For each={insertableAssemblies()}>
              {(e) => (
                <button class="tree-row insert-row" onClick={() => insertAssembly(e.id)}>
                  <span class="asm-icon">⧉</span>
                  <span class="name">{e.name}</span>
                </button>
              )}
            </For>
          </Show>
          <button class="btn insert-browse" onClick={() => void insertFromFile()}>
            {t("asm.browse")}
          </button>
          <div class="family-actions">
            <button class="link-btn" onClick={newPart}>
              + {t("asm.newPart")}
            </button>
            <button class="link-btn" onClick={insertSkeleton}>
              + {t("asm.newSkeleton")}
            </button>
            <button class="link-btn" onClick={() => setWs("insertOpen", false)}>
              {t("prop.cancel")}
            </button>
          </div>
        </div>
      </Show>
      <div class="tree-section">
        <div class="ref-head">
          <button class="tree-section-title" onClick={() => setRefsOpen(!refsOpen())}>
            <span class="chevron" classList={{ open: refsOpen() }}>
              ▸
            </span>
            {t("tree.references")}
          </button>
          {/* Collapsed: quick toggle of plane visibility. */}
          <Show when={!refsOpen()}>
            <For each={["XY", "XZ", "YZ"] as const}>
              {(p) => (
                <button
                  class="plane-toggle"
                  classList={{ on: !!a().display?.planes?.[p] }}
                  title={`${t(`sk.plane${p}` as TKey)} — ${a().display?.planes?.[p] ? t("asm.hide") : t("asm.show")}`}
                  onClick={() => toggleAssemblyPlane(p)}
                >
                  {p}
                </button>
              )}
            </For>
          </Show>
        </div>
        <Show when={refsOpen()}>
          <For each={["XY", "XZ", "YZ"] as const}>
            {(p) => (
              <div
                class="tree-row"
                classList={{ pickable: !!ws.mateDraft && mateAcceptsRef("", "plane") && !ws.mateDraft.a?.datum }}
                onClick={() => ws.mateDraft && mateAcceptsRef("", "plane") && !ws.mateDraft.a?.datum && pickBasePlaneForMate(p)}
                onContextMenu={(e) => {
                  e.stopPropagation();
                  openContextMenu(e, [{ label: a().display?.planes?.[p] ? t("asm.hide") : t("asm.show"), run: () => toggleAssemblyPlane(p) }]);
                }}
              >
                <span class="asm-icon">▱</span>
                <span class="name">{t(`sk.plane${p}` as TKey)}</span>
                <button
                  class="icon-btn eye plane-eye"
                  classList={{ off: !a().display?.planes?.[p] }}
                  title={a().display?.planes?.[p] ? t("asm.hide") : t("asm.show")}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleAssemblyPlane(p);
                  }}
                >
                  {a().display?.planes?.[p] ? "●" : "◌"}
                </button>
              </div>
            )}
          </For>
          <For each={a().planes ?? []}>
            {(p) => {
              const error = () => asmDatums().get(p.id)?.error;
              return (
                <div
                  class="tree-row"
                  classList={{ active: asmPlanes.selected === p.id, editing: asmPlanes.edit?.id === p.id, error: !!error() }}
                  title={error() ?? t("datum.planeHint")}
                  onClick={() => {
                    // Constraint being created: the plane becomes its element.
                    const v = ws.mateDraft && mateAcceptsRef("", "plane") && !ws.mateDraft.a?.datum ? asmDatumViews().find((x) => x.id === p.id) : undefined;
                    if (v) pickDatumForMate(v.id, v.frame);
                    else selectAsmPlane(p.id);
                  }}
                  onDblClick={() => editAsmPlane(p.id)}
                  onContextMenu={(e) =>
                    openContextMenu(e, [
                      { label: t("tree.edit"), run: () => editAsmPlane(p.id) },
                      { label: p.hidden ? t("asm.show") : t("asm.hide"), run: () => toggleAsmPlane(p.id) },
                      { label: t("tree.delete"), run: () => deleteAsmPlane(p.id), danger: true },
                    ])
                  }
                >
                  <span class="icon" innerHTML={planeFeature.icon} />
                  <span class="name">{p.name}</span>
                  <Show when={error()}>
                    <span class="badge-error" aria-label={error()!}>
                      !
                    </span>
                  </Show>
                  <button
                    class="icon-btn eye plane-eye"
                    classList={{ off: !!p.hidden }}
                    title={p.hidden ? t("asm.show") : t("asm.hide")}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleAsmPlane(p.id);
                    }}
                  >
                    {p.hidden ? "◌" : "●"}
                  </button>
                </div>
              );
            }}
          </For>
          <button class="link-btn" onClick={beginAsmPlane}>
            + {t("datum.new")}
          </button>
        </Show>
      </div>
      <div class="tree-section">
        <SectionTitle k="components" label={t("asm.components")} count={a().components.length} />
        <Show when={sectionOpen("components")}>
        <Show when={a().components.length === 0}>
          <p class="empty">{t("asm.empty")}</p>
        </Show>
        <For each={a().groups.filter((g) => matches(g.name) || a().components.some((c) => c.group === g.id && !c.pattern && compMatches(c)))}>
          {(g) => (
            <div class="asm-group">
              <div
                class="tree-row group-row"
                classList={{ "drop-target": dropTarget() === g.id }}
                title={t("asm.groupDropHint")}
                onDragOver={(e) => {
                  if (!dragComp()) return;
                  e.preventDefault();
                  e.dataTransfer!.dropEffect = "move";
                  setDropTarget(g.id);
                }}
                onDragLeave={() => dropTarget() === g.id && setDropTarget(null)}
                onDrop={(e) => {
                  if (!dragComp()) return;
                  e.preventDefault();
                  moveToGroup(g.id);
                }}
                onMouseEnter={() => hoverOccurrences(a().components.filter((c) => c.group === g.id).map((c) => c.id))}
                onMouseLeave={() => hoverOccurrences([])}
                onContextMenu={(e) =>
                  openContextMenu(e, [
                    { label: t("tree.rename"), run: () => setRenaming(g.id) },
                    { label: t("asm.ungroup"), run: () => ungroup(g.id) },
                  ])
                }
              >
                <button class="twisty" aria-expanded={groupOpen(g.id)} onClick={() => toggleRow(g.id)}>
                  <span class="chevron" classList={{ open: filtering() || groupOpen(g.id) }}>
                    ▸
                  </span>
                </button>
                <span class="asm-icon">▤</span>
                <Show when={renaming() === g.id} fallback={<span class="name">{g.name}</span>}>
                  <input
                    class="rename"
                    value={g.name}
                    ref={(el) => queueMicrotask(() => el.select())}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    onBlur={(e) => {
                      renameGroup(g.id, e.currentTarget.value);
                      setRenaming(null);
                    }}
                  />
                </Show>
              </div>
              <Show when={filtering() || groupOpen(g.id)}>
                <div class="group-children">
                  <For each={a().components.filter((c) => c.group === g.id && !c.pattern && (matches(g.name) || compMatches(c)))}>{(c) => <Row c={c} />}</For>
                </div>
              </Show>
            </div>
          )}
        </For>
        <For each={ungrouped().filter(compMatches)}>{(c) => <Row c={c} />}</For>
        </Show>
      </div>
      <Show when={a().patterns?.length}>
        <div class="tree-section">
          <SectionTitle k="patterns" label={t("asm.pattern.title")} count={a().patterns!.length} />
          <Show when={sectionOpen("patterns")}>
          <For each={(a().patterns ?? []).filter((p) => matches(p.name) || patternCopies(p.id).some(compMatches))}>
            {(p) => {
              const error = () => ws.patternErrors[p.id];
              const copies = () => patternCopies(p.id);
              return (
                <div class="asm-group">
                  <div
                    class="tree-row group-row"
                    classList={{ editing: asmPattern.edit?.id === p.id, suppressed: !!p.suppressed, error: !!error() }}
                    title={error() ? t(`asm.pattern.err.${error()}` as TKey) : t("asm.pattern.editHint")}
                    onClick={() => setWs("selection", copies().map((c) => c.id))}
                    onDblClick={() => editPattern(p.id)}
                    onMouseEnter={() => hoverOccurrences([...p.seeds, ...copies().map((c) => c.id)])}
                    onMouseLeave={() => hoverOccurrences([])}
                    onContextMenu={(e) =>
                      openContextMenu(e, [
                        { label: t("tree.edit"), run: () => editPattern(p.id) },
                        { label: p.suppressed ? t("tree.unsuppress") : t("tree.suppress"), run: () => togglePatternSuppressed(p.id) },
                        ...(p.skip?.length ? [{ label: t("asm.pattern.restore"), run: () => restoreSkipped(p.id) }] : []),
                        { label: t("tree.delete"), run: () => deletePattern(p.id), danger: true },
                      ])
                    }
                  >
                    <span class="icon" innerHTML={PATTERN_ICONS[p.kind]} />
                    <span class="name">{p.name}</span>
                    <Show when={error()}>
                      <span class="badge-error" aria-label={t(`asm.pattern.err.${error()}` as TKey)}>
                        !
                      </span>
                    </Show>
                    <span class="count">{copies().length}</span>
                  </div>
                  <div class="group-children">
                    <For each={copies().filter((c) => matches(p.name) || compMatches(c))}>{(c) => <Row c={c} />}</For>
                  </div>
                </div>
              );
            }}
          </For>
          </Show>
        </div>
      </Show>
      <div class="tree-section">
        <SectionTitle k="mates" label={t("mate.title")} count={a().mates.length + a().components.filter((c) => c.fixed && !c.skeleton).length} />
        <Show when={sectionOpen("mates")}>
        <Show when={ws.dof >= 0 && a().mates.length > 0}>
          <p class="empty" classList={{ "mate-error": ws.failing.length > 0 }}>
            {ws.failing.length > 0 ? t("mate.failing") : `${ws.dof} ${t("sk.dof")}`}
          </p>
        </Show>
        {/* Fixed parts: "Fixed" constraint (part coordinate system locked to the assembly's). */}
        <For each={a().components.filter((c) => c.fixed && !c.skeleton && (matches(c.name) || matches(t("mate.fixed"))))}>
          {(c) => (
            <div
              class="tree-row mate-row"
              title={`${t("mate.fixed")} · ${c.name}`}
              onClick={() => setWs("selection", [c.id])}
              onMouseEnter={() => hoverOccurrences([c.id])}
              onMouseLeave={() => hoverOccurrences([])}
              onContextMenu={(e) => openContextMenu(e, [{ label: t("asm.unfix"), run: () => updateComponent(c.id, { fixed: false }), danger: true }])}
            >
              <span class="icon" innerHTML={FIXED_ICON} />
              <span class="name">
                {t("mate.fixed")}
                <span class="mate-refs"> · {c.name}</span>
              </span>
            </div>
          )}
        </For>
        <For each={a().mates.filter(mateMatches)}>
          {(m) => {
            return (
              <div
                class="tree-row mate-row"
                classList={{ suppressed: !!m.suppressed, error: ws.failing.includes(m.id) || !!m.unresolved, active: ws.mateEdit === m.id }}
                title={m.unresolved ? unresolvedTitle(m) : `${refName(m.a)} ↔ ${refName(m.b)}`}
                onDblClick={() => (m.unresolved ? redesignMate(m.id) : editMate(m.id))}
                onMouseEnter={() => hoverMate(m)}
                onMouseLeave={() => hoverMate(null)}
                onContextMenu={(e) => openContextMenu(e, mateMenu(m))}
              >
                <span class="icon" innerHTML={m.unresolved ? BROKEN_ICON : MATE_ICONS[m.type]} />
                <span class="name">
                  {t(`mate.${m.type}` as TKey)}
                  <span class="mate-refs">
                    {" "}
                    · {refName(m.a)} / {refName(m.b)}
                  </span>
                </span>
                <Show when={m.lockRotation}>
                  <span class="icon mini" innerHTML={LOCK_ICON} title={t("mate.lockRotation")} />
                </Show>
                <Show when={valuedMate(m.type)}>
                  <MateValue m={m} />
                </Show>
              </div>
            );
          }}
        </For>
        </Show>
      </div>
      <Show when={ws.interferences}>
        {(list) => (
          <div class="tree-section">
            <SectionTitle k="interferences" label={t("interf.title")} count={list().length} />
            <Show when={sectionOpen("interferences")}>
            <Show when={list().length > 0} fallback={<p class="empty">{t("interf.none")}</p>}>
              <For each={list()}>
                {(it) => {
                  const name = (id: string) => occurrenceLabel(id);
                  return (
                    <button class="tree-row interf-row" onClick={() => setWs("selection", [it.a, it.b])}>
                      <span class="icon" innerHTML={BROKEN_ICON} />
                      <span class="name">
                        {name(it.a)} ∩ {name(it.b)} : {fmtVol(it.volume, 3)}
                      </span>
                    </button>
                  );
                }}
              </For>
            </Show>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
