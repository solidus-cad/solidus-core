import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { t } from "../i18n.ts";
import { provideEditableRibbon } from "../host.ts";
import type { MenuItem } from "./ContextMenu.tsx";
import { addRibbonMenuProvider } from "./ribbonMarks.ts";
import { registerSearchRibbon } from "./searchCommands.ts";
import {
  addGroup,
  canDeleteGroup,
  deleteGroup,
  editingRibbon,
  groupIdOf,
  hideItem,
  layouts,
  moveGroup,
  moveItem,
  renameGroup,
  resetAllLayouts,
  resolveLayout,
  revealed,
  setBenchLayout,
  setEditingRibbon,
  showItem,
  toggleSize,
  type BenchOverride,
  type DefaultGroup,
  type Resolved,
  type ResolvedGroup,
  type ResolvedItem,
} from "./ribbonLayout.ts";

/**
 * Ribbon body shared by the workbenches whose tools are described as data (Part, Sheet metal, module workbenches,
 * Sketch, Assembly): renders the default groups through the user layout (ribbonLayout.ts), and its edit mode, as on
 * phone home screens: the buttons wiggle, × hides one, drag and drop moves them within the workbench, a tray brings the
 * hidden tools back, groups are renamed (double-click), created, deleted when empty and reordered.
 */

/** Tool button described by a workbench. */
export interface RibbonItemSpec {
  /** Stable command id (data-cmd / data-action), key of the user layout. */
  id: string;
  label: () => string;
  icon: string;
  run: () => void;
  /** Click needing the button (anchor of a bubble): called instead of `run`. */
  runAt?: (el: HTMLElement) => void;
  /** Tooltip (label + shortcut); undefined: none. */
  title: () => string | undefined;
  /** Video preview (HoverPreview); a function when it depends on the state (none while unavailable). */
  preview?: string | (() => string | undefined);
  pressed?: () => boolean;
  disabled?: () => boolean;
  /** Looks disabled for assistive technologies but stays clickable (the click explains why). */
  ariaDisabled?: () => boolean;
  /** Shown only when true (tool provided by a module). */
  visible?: () => boolean;
  /** `data-cmd` / `data-action` attributes (guided tours, tests, colour marks). */
  cmd?: string;
  action?: string;
  /** Extra classes of the button (`locked`, `soon`…). */
  classes?: () => Record<string, boolean>;
  /** After the text of the label (lock, note), inside its span. */
  labelSuffix?: () => JSX.Element;
  /** After the label (stage tag "Preview", "Coming soon"). */
  tag?: () => JSX.Element;
  /** Other attributes of the button (`data-soon`, `aria-haspopup`…). */
  attrs?: Record<string, string>;
}

export interface RibbonGroupSpec {
  id: string;
  label?: () => string;
  items: RibbonItemSpec[];
  stacked?: boolean;
  /** Group without a label, joined to the next one. */
  joined?: boolean;
  /** Controls of the group after its buttons (assembly: exploded view, configurations). */
  extra?: () => JSX.Element;
  /** After the block(s) of buttons, before the label (drawing: inspection check boxes of the Output group). */
  afterButtons?: () => JSX.Element;
  /** Controls of the group before its buttons (3D sketch: work plane selector). */
  lead?: () => JSX.Element;
  /** Extra class of the block of buttons (layout of the controls). */
  buttonsClass?: string;
  /** Extra classes of the group (`inactive`…). */
  classes?: () => Record<string, boolean>;
  /** Shown only when true, or in edit mode (Motion: exploded view replay when the assembly has one). */
  visible?: () => boolean;
}

/** Options of the ribbon body (module tabs). */
export interface RibbonEditableProps {
  /** Workbench id: key of the user layout. */
  bench: string;
  groups: RibbonGroupSpec[];
  /** Large buttons compacted when a group has more than 6. */
  compactLarge?: boolean;
  /** Extra class and attributes of `.ribbon-body`. */
  bodyClass?: string;
  bodyAttrs?: Record<string, string>;
  /** Before the groups, inside the body (CAM: interface mode selector); not part of the user layout. */
  before?: () => JSX.Element;
  /** After the groups, inside the body (Project: name of the open project). */
  after?: () => JSX.Element;
}

export { groupIdOf };

export const defaultsOf = (groups: RibbonGroupSpec[]): DefaultGroup[] =>
  groups.map((g) => ({ id: g.id, items: g.items.map((i) => i.id), stacked: !!g.stacked, joined: !!g.joined, fixed: !!(g.extra || g.lead || g.afterButtons) }));

/** Group whose name is being edited (edit mode). */
const [renaming, setRenaming] = createSignal<string | null>(null);
/** Tool being dragged. */
const [dragged, setDragged] = createSignal<string | null>(null);
/** Drop place shown while dragging: before the tool `before` of group `group` (end if null). */
const [dropAt, setDropAt] = createSignal<{ group: string; before: string | null } | null>(null);

const DRAG_TYPE = "text/x-cad-ribbon-tool";

/** Live ribbons: per workbench, its resolved layout and defaults (context menu). */
const live = new Map<string, { resolved: () => Resolved; defaults: () => DefaultGroup[] }>();

function save(bench: string, ov: BenchOverride): void {
  setBenchLayout(bench, ov);
}

export function startCustomizing(bench: string): void {
  setEditingRibbon(bench);
}

/** Context menu entries on a ribbon button or a group label (added after the colour marks). */
addRibbonMenuProvider((target): MenuItem[] => {
  const body = target.closest<HTMLElement>("[data-rbe-bench]");
  const bench = body?.dataset.rbeBench;
  const ctx = bench ? live.get(bench) : undefined;
  if (!bench || !ctx || target.closest("input, select, textarea")) return [];
  const editing = editingRibbon() === bench;
  const items: MenuItem[] = [];
  const btn = target.closest<HTMLElement>(".ribbon-btn[data-rid]");
  if (btn) {
    const id = btn.dataset.rid!;
    const it = ctx.resolved().groups.flatMap((g) => g.items).find((i) => i.id === id);
    items.push({ label: t("rbn.hide"), run: () => save(bench, hideItem(ctx.resolved(), id)) });
    if (it) items.push({ label: t(it.small ? "rbn.large" : "rbn.small"), run: () => save(bench, toggleSize(ctx.resolved(), id)) });
  } else {
    const group = target.closest<HTMLElement>(".ribbon-group[data-gid]");
    if (group && target.closest(".ribbon-group-label"))
      items.push({
        label: t("rbn.rename"),
        run: () => {
          setEditingRibbon(bench);
          setRenaming(group.dataset.gid!);
        },
      });
  }
  if (!editing) items.push({ label: t("rbn.customize"), run: () => startCustomizing(bench) });
  return items;
});

/** Editable ribbon body of workbench `bench`. */
export function RibbonEditable(props: RibbonEditableProps) {
  const specs = createMemo(() => {
    const m = new Map<string, RibbonItemSpec>();
    for (const g of props.groups) for (const it of g.items) if (!m.has(it.id)) m.set(it.id, it);
    return m;
  });
  const groupSpec = (id: string) => props.groups.find((g) => g.id === id);
  const defaults = createMemo(() => defaultsOf(props.groups));
  const resolved = createMemo(() => resolveLayout(defaults(), layouts()[props.bench], revealed()));
  const editing = () => editingRibbon() === props.bench;
  const shown = (it: ResolvedItem) => specs().get(it.id)?.visible?.() ?? true;

  live.set(props.bench, { resolved, defaults });
  // Its buttons are found by the search of the menu bar (Ctrl+K) while it is on screen.
  onCleanup(registerSearchRibbon(props.bench, () => props.groups));
  onCleanup(() => {
    if (live.get(props.bench)?.resolved === resolved) live.delete(props.bench);
    // Other workbench, document closed: the edit mode ends with it.
    if (editingRibbon() === props.bench) setEditingRibbon(null);
  });
  createEffect(() => {
    if (!editing()) {
      setRenaming(null);
      setDragged(null);
      setDropAt(null);
    }
  });
  // Escape leaves the edit mode (before the shortcuts of the workbench).
  createEffect(() => {
    if (!editing()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || renaming()) return;
      e.stopPropagation();
      e.preventDefault();
      setEditingRibbon(null);
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });

  const apply = (ov: BenchOverride) => save(props.bench, ov);

  /** Drop place under the pointer in a group: before the closest tool (by its half), else at the end. */
  const placeIn = (groupEl: HTMLElement, g: ResolvedGroup, e: DragEvent) => {
    const btns = [...groupEl.querySelectorAll<HTMLElement>(".ribbon-btn[data-rid]")];
    let best: { el: HTMLElement; d: number } | null = null;
    for (const el of btns) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      if (!best || d < best.d) best = { el, d };
    }
    if (!best) return { group: g.id, before: null };
    const r = best.el.getBoundingClientRect();
    const small = best.el.parentElement?.classList.contains("stacked");
    const after = small ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
    const ids = g.items.map((i) => i.id);
    const k = ids.indexOf(best.el.dataset.rid!);
    return { group: g.id, before: after ? (ids[k + 1] ?? null) : ids[k]! };
  };

  const onDragOver = (g: ResolvedGroup) => (e: DragEvent) => {
    if (!editing() || !dragged()) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const place = placeIn(e.currentTarget as HTMLElement, g, e);
    const cur = dropAt();
    if (cur?.group !== place.group || cur.before !== place.before) setDropAt(place);
  };
  const onDrop = (g: ResolvedGroup) => (e: DragEvent) => {
    const id = dragged() ?? e.dataTransfer?.getData(DRAG_TYPE);
    if (!editing() || !id) return;
    e.preventDefault();
    const place = placeIn(e.currentTarget as HTMLElement, g, e);
    const ids = g.items.map((i) => i.id);
    apply(moveItem(resolved(), id, g.id, place.before ? ids.indexOf(place.before) : undefined));
    setDragged(null);
    setDropAt(null);
  };
  const dragStart = (id: string) => (e: DragEvent) => {
    if (!editing()) return;
    setDragged(id);
    e.dataTransfer?.setData(DRAG_TYPE, id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  };
  const dragEnd = () => {
    setDragged(null);
    setDropAt(null);
  };

  const Button = (p: { item: ResolvedItem; spec: RibbonItemSpec }) => {
    const s = p.spec;
    const preview = () => (editing() ? undefined : typeof s.preview === "function" ? s.preview() : s.preview);
    return (
      <button
        {...(s.attrs ?? {})}
        class="ribbon-btn"
        classList={{
          ...(s.classes?.() ?? {}),
          pressed: !editing() && (s.pressed?.() ?? false),
          "rbe-item": editing(),
          "rbe-dragging": dragged() === s.id,
          "rbe-drop-before": dropAt()?.before === s.id,
        }}
        aria-pressed={s.pressed ? s.pressed() : undefined}
        aria-disabled={!editing() && s.ariaDisabled?.() ? "true" : undefined}
        disabled={!editing() && (s.disabled?.() ?? false)}
        // With a video preview, the native tooltip would duplicate it (the shortcut stays in the label).
        title={preview() ? undefined : s.title()}
        data-preview={preview()}
        data-preview-label={s.title() ?? s.label()}
        data-cmd={s.cmd}
        data-action={s.action}
        data-rid={s.id}
        draggable={editing()}
        onDragStart={dragStart(s.id)}
        onDragEnd={dragEnd}
        onClick={(e) => {
          if (editing()) return;
          if (s.runAt) s.runAt(e.currentTarget);
          else s.run();
        }}
      >
        <Show when={editing()}>
          <i
            class="rbe-x"
            role="button"
            title={t("rbn.hide")}
            aria-label={`${t("rbn.hide")} — ${s.label()}`}
            onClick={(e) => {
              e.stopPropagation();
              apply(hideItem(resolved(), s.id));
            }}
          >
            ×
          </i>
        </Show>
        <Show when={p.item.isNew && !editing()}>
          <i class="rbe-dot" title={t("rbn.new")} />
        </Show>
        <span class="icon" innerHTML={s.icon} />
        <span>
          {s.label()}
          {s.labelSuffix?.()}
        </span>
        {s.tag?.()}
      </button>
    );
  };

  /** Runs of tools of the same size: one `.ribbon-buttons` each (a single one in the default layouts). */
  const runsOf = (g: ResolvedGroup) => {
    const items = g.items.filter(shown);
    const runs: { small: boolean; items: ResolvedItem[] }[] = [];
    for (const it of items) {
      const last = runs[runs.length - 1];
      if (last && last.small === it.small) last.items.push(it);
      else runs.push({ small: it.small, items: [it] });
    }
    if (!runs.length) runs.push({ small: g.stacked, items: [] });
    return runs;
  };

  const GroupLabel = (p: { g: ResolvedGroup; index: number }) => {
    const spec = () => groupSpec(p.g.id);
    const text = () => p.g.label ?? spec()?.label?.();
    const shownLabel = () => !!text() || p.g.joined || editing();
    let input: HTMLInputElement | undefined;
    const commit = () => {
      if (renaming() !== p.g.id) return;
      setRenaming(null);
      apply(renameGroup(resolved(), p.g.id, input?.value ?? ""));
    };
    return (
      <Show when={shownLabel()}>
        <div
          class="ribbon-group-label"
          title={editing() ? t("rbn.renameHint") : undefined}
          onDblClick={() => editing() && setRenaming(p.g.id)}
        >
          <Show when={editing() && renaming() === p.g.id} fallback={text() || "\u00a0"}>
            <input
              class="rbe-rename"
              ref={(el) => {
                input = el;
                queueMicrotask(() => {
                  el.focus();
                  el.select();
                });
              }}
              value={text() ?? ""}
              aria-label={t("rbn.rename")}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") commit();
                else if (e.key === "Escape") setRenaming(null);
              }}
              onBlur={commit}
            />
          </Show>
        </div>
      </Show>
    );
  };

  const GroupTools = (p: { g: ResolvedGroup; index: number }) => (
    <div class="rbe-group-tools">
      <button type="button" disabled={p.index === 0} title={t("rbn.moveLeft")} aria-label={t("rbn.moveLeft")} onClick={() => apply(moveGroup(resolved(), p.g.id, -1))}>
        ‹
      </button>
      <Show when={canDeleteGroup(p.g)}>
        <button type="button" class="rbe-del" title={t("rbn.deleteGroup")} aria-label={t("rbn.deleteGroup")} onClick={() => apply(deleteGroup(resolved(), p.g.id))}>
          ×
        </button>
      </Show>
      <button
        type="button"
        disabled={p.index === resolved().groups.length - 1}
        title={t("rbn.moveRight")}
        aria-label={t("rbn.moveRight")}
        onClick={() => apply(moveGroup(resolved(), p.g.id, 1))}
      >
        ›
      </button>
    </div>
  );

  const hiddenSpecs = () => resolved().hidden.map((id) => specs().get(id)).filter((s): s is RibbonItemSpec => !!s && (s.visible?.() ?? true));

  return (
    <>
      <div
        {...(props.bodyAttrs ?? {})}
        class="ribbon-body"
        classList={{ "rbe-editing": editing(), ...(props.bodyClass ? { [props.bodyClass]: true } : {}) }}
        data-rbe-bench={props.bench}
      >
        {props.before?.()}
        <For each={resolved().groups}>
          {(g, index) => {
            const runs = () => runsOf(g);
            const extraClass = groupSpec(g.id)?.buttonsClass;
            const Buttons = (p: { small: boolean; items: ResolvedItem[]; first: boolean; last: boolean }) => (
              <div
                class="ribbon-buttons"
                classList={{ stacked: p.small, compact: !!props.compactLarge && !p.small && p.items.length > 6, ...(extraClass ? { [extraClass]: true } : {}) }}
              >
                {p.first ? groupSpec(g.id)?.lead?.() : null}
                <For each={p.items}>{(it) => <Button item={it} spec={specs().get(it.id)!} />}</For>
                {p.last ? groupSpec(g.id)?.extra?.() : null}
              </div>
            );
            return (
              <Show when={editing() || (groupSpec(g.id)?.visible?.() ?? true)}>
                <div
                  class="ribbon-group"
                  classList={{ ...(groupSpec(g.id)?.classes?.() ?? {}), joined: g.joined && !editing(), "rbe-drop": dropAt()?.group === g.id, "rbe-drop-end": dropAt()?.group === g.id && dropAt()?.before === null }}
                  data-gid={g.id}
                  onDragOver={onDragOver(g)}
                  onDrop={onDrop(g)}
                >
                  <Show when={editing()}>
                    <GroupTools g={g} index={index()} />
                  </Show>
                  <Show
                    when={runs().length > 1}
                    fallback={<Buttons small={runs()[0]!.small} items={runs()[0]!.items} first last />}
                  >
                    <div class="ribbon-runs">
                      <For each={runs()}>{(r, k) => <Buttons small={r.small} items={r.items} first={k() === 0} last={k() === runs().length - 1} />}</For>
                    </div>
                  </Show>
                  {groupSpec(g.id)?.afterButtons?.()}
                  <GroupLabel g={g} index={index()} />
                </div>
              </Show>
            );
          }}
        </For>
        <Show when={editing()}>
          <button
            type="button"
            class="rbe-add-group"
            title={t("rbn.addGroup")}
            aria-label={t("rbn.addGroup")}
            onClick={() => {
              const { ov, id } = addGroup(resolved(), t("rbn.newGroup"));
              apply(ov);
              setRenaming(id);
            }}
          >
            +
          </button>
        </Show>
        {props.after?.()}
      </div>
      <Show when={editing()}>
        <div class="rbe-bar" role="toolbar" aria-label={t("rbn.customize")}>
          <span class="rbe-hint">{t("rbn.hint")}</span>
          <div
            class="rbe-tray"
            classList={{ "rbe-drop": !!dragged() }}
            onDragOver={(e) => {
              if (!dragged()) return;
              e.preventDefault();
              setDropAt(null);
            }}
            onDrop={(e) => {
              const id = dragged();
              if (!id) return;
              e.preventDefault();
              apply(hideItem(resolved(), id));
              dragEnd();
            }}
          >
            <span class="rbe-tray-title">{t("rbn.hidden")}</span>
            <Show when={hiddenSpecs().length} fallback={<span class="rbe-tray-empty">{t("rbn.hiddenNone")}</span>}>
              <For each={hiddenSpecs()}>
                {(s) => (
                  <button
                    type="button"
                    class="rbe-chip"
                    data-rid-hidden={s.id}
                    draggable={true}
                    title={t("rbn.show")}
                    onDragStart={dragStart(s.id)}
                    onDragEnd={dragEnd}
                    onClick={() => apply(showItem(resolved(), defaults(), s.id))}
                  >
                    <span class="icon" innerHTML={s.icon} />
                    <span>{s.label()}</span>
                  </button>
                )}
              </For>
            </Show>
          </div>
          <button type="button" class="link-btn" onClick={() => setBenchLayout(props.bench, null)}>
            {t("rbn.resetBench")}
          </button>
          <button type="button" class="link-btn" onClick={() => resetAllLayouts()}>
            {t("rbn.resetAll")}
          </button>
          <button type="button" class="btn primary rbe-done" onClick={() => setEditingRibbon(null)}>
            {t("rbn.done")}
          </button>
        </div>
      </Show>
    </>
  );
}

// Offered to the modules' own tabs (host.ts `editableRibbon`).
provideEditableRibbon({ version: 1, Ribbon: RibbonEditable });
