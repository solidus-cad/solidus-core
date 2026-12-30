import { createSignal } from "solid-js";

/**
 * User layout of the ribbon, per workbench: hidden tools, order of the tools, groups moved, renamed, created or
 * deleted, tools shown large or small. The workbenches describe their default groups as data (stable command ids);
 * the user override is applied on top of them (`resolveLayout`), and saved in localStorage per machine.
 *
 * Merge rules: a tool absent from the override (new in an update, module installed later) appears in its default
 * group with a "new" dot until the next edit; an override entry that no longer exists is dropped silently.
 * Pure functions (unit tests: test/ribbonLayout.test.ts); the editable rendering is RibbonEditable.tsx.
 */

export type ItemSize = "large" | "small";

/** Default group of a workbench (as data). */
export interface DefaultGroup {
  id: string;
  /** Stable command ids (data-cmd / data-action), in order. */
  items: string[];
  /** Small buttons over 3 rows. */
  stacked?: boolean;
  /** Group without a label, joined to the next one. */
  joined?: boolean;
  /** Group carrying its own controls (assembly configurations…): never deleted. */
  fixed?: boolean;
}

export interface OverrideItem {
  id: string;
  /** Size chosen by the user; absent: that of the group. */
  size?: ItemSize;
}

export interface OverrideGroup {
  id: string;
  /** Custom label (same text in every language), when `custom`. */
  label?: string;
  custom?: boolean;
  items: OverrideItem[];
  stacked?: boolean;
}

/** Layout chosen by the user for one workbench. */
export interface BenchOverride {
  hidden: string[];
  groups: OverrideGroup[];
}

export interface ResolvedItem {
  id: string;
  size?: ItemSize;
  /** Shown small (stacked). */
  small: boolean;
  /** Absent from the user layout: new tool since the last edit. */
  isNew: boolean;
}

export interface ResolvedGroup {
  id: string;
  /** Custom label, otherwise undefined (the default label of the group applies). */
  label?: string;
  custom: boolean;
  items: ResolvedItem[];
  stacked: boolean;
  joined: boolean;
  /** Group of the workbench (not created by the user). */
  builtin: boolean;
  fixed: boolean;
}

export interface Resolved {
  groups: ResolvedGroup[];
  hidden: string[];
  /** A user layout is applied. */
  customized: boolean;
}

/** Group id derived from a label (groups described without id: plugin tabs, older workbenches). */
export const groupIdOf = (label: string | undefined, index: number): string =>
  label
    ? label
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
    : `g${index}`;

const smallOf = (size: ItemSize | undefined, stacked: boolean) => (size ? size === "small" : stacked);

function defaultResolved(defaults: DefaultGroup[]): Resolved {
  return {
    customized: false,
    hidden: [],
    groups: defaults.map((g) => ({
      id: g.id,
      custom: false,
      stacked: !!g.stacked,
      joined: !!g.joined,
      builtin: true,
      fixed: !!g.fixed,
      items: g.items.map((id) => ({ id, small: !!g.stacked, isNew: false })),
    })),
  };
}

/**
 * Inserts `id` into `group` near its default neighbours: after the closest preceding tool of its default group
 * present in the group, otherwise before the closest following one, otherwise at the end.
 */
function insertNear(group: ResolvedGroup, item: ResolvedItem, order: string[]): void {
  const at = order.indexOf(item.id);
  for (let i = at - 1; i >= 0; i--) {
    const k = group.items.findIndex((x) => x.id === order[i]);
    if (k >= 0) return void group.items.splice(k + 1, 0, item);
  }
  for (let i = at + 1; i < order.length; i++) {
    const k = group.items.findIndex((x) => x.id === order[i]);
    if (k >= 0) return void group.items.splice(k, 0, item);
  }
  group.items.push(item);
}

/** Group `def` in `out`, created (after the closest preceding default group present) if missing. */
function groupFor(out: ResolvedGroup[], defaults: DefaultGroup[], def: DefaultGroup): ResolvedGroup {
  const found = out.find((g) => g.id === def.id);
  if (found) return found;
  const g: ResolvedGroup = { id: def.id, custom: false, stacked: !!def.stacked, joined: !!def.joined, builtin: true, fixed: !!def.fixed, items: [] };
  const di = defaults.indexOf(def);
  let pos = 0;
  for (let i = di - 1; i >= 0; i--) {
    const k = out.findIndex((x) => x.id === defaults[i]!.id);
    if (k >= 0) {
      pos = k + 1;
      break;
    }
  }
  out.splice(pos, 0, g);
  return g;
}

/**
 * Layout shown: defaults + user override. `reveal`: hidden tools shown anyway in their default group (guided tour
 * pointing at one of them).
 */
export function resolveLayout(defaults: DefaultGroup[], ov?: BenchOverride | null, reveal: readonly string[] = []): Resolved {
  if (!ov) return defaultResolved(defaults);
  const home = new Map<string, DefaultGroup>();
  for (const g of defaults) for (const id of g.items) if (!home.has(id)) home.set(id, g);
  const placed = new Set<string>();
  const hidden: string[] = [];
  for (const id of ov.hidden ?? []) {
    if (!home.has(id) || placed.has(id)) continue;
    placed.add(id);
    hidden.push(id);
  }
  const out: ResolvedGroup[] = [];
  for (const og of ov.groups ?? []) {
    if (!og || typeof og.id !== "string" || out.some((g) => g.id === og.id)) continue;
    const def = defaults.find((d) => d.id === og.id);
    const stacked = og.stacked ?? !!def?.stacked;
    const items: ResolvedItem[] = [];
    for (const it of og.items ?? []) {
      if (!it || !home.has(it.id) || placed.has(it.id)) continue;
      placed.add(it.id);
      const size = it.size === "large" || it.size === "small" ? it.size : undefined;
      items.push({ id: it.id, size, small: smallOf(size, stacked), isNew: false });
    }
    // A user group may be empty (just created); a former default group that no longer exists without tools is dropped.
    if (!def && !og.custom && !items.length) continue;
    out.push({
      id: og.id,
      label: og.custom && og.label ? og.label : undefined,
      custom: !!(og.custom && og.label),
      stacked,
      joined: !!def?.joined && !(og.custom && og.label),
      builtin: !!def,
      fixed: !!def?.fixed,
      items,
    });
  }
  for (const def of defaults) {
    const fresh = def.items.filter((id) => !placed.has(id) && home.get(id) === def);
    // Group with its own controls and no tool, new in an update: shown.
    if (!fresh.length && !(def.fixed && !out.some((g) => g.id === def.id))) continue;
    const g = groupFor(out, defaults, def);
    for (const id of fresh) {
      placed.add(id);
      insertNear(g, { id, small: g.stacked, isNew: true }, def.items);
    }
  }
  const shown = hidden.filter((id) => !reveal.includes(id));
  for (const id of hidden) {
    if (shown.includes(id)) continue;
    const def = home.get(id)!;
    const g = out.find((x) => x.id === def.id) ?? out[0] ?? groupFor(out, defaults, def);
    insertNear(g, { id, small: g.stacked, isNew: false }, def.items);
  }
  return { groups: out, hidden: shown, customized: true };
}

/** User override equivalent to a resolved layout (the "new" marks are dropped: they last until the next edit). */
export function toOverride(r: Resolved): BenchOverride {
  return {
    hidden: [...r.hidden],
    groups: r.groups.map((g) => ({
      id: g.id,
      ...(g.custom ? { label: g.label, custom: true } : {}),
      ...(g.stacked ? { stacked: true } : { stacked: false }),
      items: g.items.map((i) => (i.size ? { id: i.id, size: i.size } : { id: i.id })),
    })),
  };
}

/* --- Edits: each takes the resolved layout and returns the new override ------------------------------------------ */

const clone = (r: Resolved): BenchOverride => toOverride(r);

function take(ov: BenchOverride, id: string): OverrideItem | undefined {
  ov.hidden = ov.hidden.filter((x) => x !== id);
  for (const g of ov.groups) {
    const k = g.items.findIndex((i) => i.id === id);
    if (k >= 0) return g.items.splice(k, 1)[0];
  }
  return undefined;
}

export function hideItem(r: Resolved, id: string): BenchOverride {
  const ov = clone(r);
  take(ov, id);
  ov.hidden.push(id);
  return ov;
}

/**
 * Moves a tool (shown or hidden) into a group, before position `index` of that group as it was before the move
 * (end if undefined).
 */
export function moveItem(r: Resolved, id: string, groupId: string, index?: number): BenchOverride {
  const ov = clone(r);
  const target = ov.groups.find((g) => g.id === groupId);
  if (!target) return ov;
  const from = target.items.findIndex((i) => i.id === id);
  const item = take(ov, id) ?? { id };
  let at = index ?? target.items.length;
  if (from >= 0 && from < at) at--;
  target.items.splice(Math.max(0, Math.min(at, target.items.length)), 0, item);
  return ov;
}

/** Hidden tool brought back: at the end of its default group if still there, otherwise of the first group. */
export function showItem(r: Resolved, defaults: DefaultGroup[], id: string): BenchOverride {
  const home = defaults.find((g) => g.items.includes(id));
  const g = r.groups.find((x) => x.id === home?.id) ?? r.groups[0];
  return g ? moveItem(r, id, g.id) : clone(r);
}

/** Tool shown large instead of small, or the other way round. */
export function toggleSize(r: Resolved, id: string): BenchOverride {
  const ov = clone(r);
  for (const g of ov.groups) {
    const it = g.items.find((i) => i.id === id);
    if (!it) continue;
    const small = smallOf(it.size, !!g.stacked);
    const size: ItemSize = small ? "large" : "small";
    if ((size === "small") === !!g.stacked) delete it.size;
    else it.size = size;
  }
  return ov;
}

/** Custom group name (same in every language); empty: back to the default name (workbench group). */
export function renameGroup(r: Resolved, groupId: string, label: string): BenchOverride {
  const ov = clone(r);
  const g = ov.groups.find((x) => x.id === groupId);
  const rg = r.groups.find((x) => x.id === groupId);
  if (!g) return ov;
  const text = label.trim();
  if (text) {
    g.label = text;
    g.custom = true;
  } else if (rg?.builtin) {
    delete g.label;
    delete g.custom;
  }
  return ov;
}

/** New empty group (small buttons), after `afterId` or at the end. Returns its id with the override. */
export function addGroup(r: Resolved, label: string, afterId?: string, id = `u${Date.now().toString(36)}`): { ov: BenchOverride; id: string } {
  const ov = clone(r);
  const k = afterId ? ov.groups.findIndex((g) => g.id === afterId) : -1;
  ov.groups.splice(k >= 0 ? k + 1 : ov.groups.length, 0, { id, label, custom: true, stacked: true, items: [] });
  return { ov, id };
}

/** Can the group be deleted: empty, without controls of its own. */
export const canDeleteGroup = (g: ResolvedGroup): boolean => !g.items.length && !g.fixed;

export function deleteGroup(r: Resolved, groupId: string): BenchOverride {
  const ov = clone(r);
  const g = r.groups.find((x) => x.id === groupId);
  if (g && canDeleteGroup(g)) ov.groups = ov.groups.filter((x) => x.id !== groupId);
  return ov;
}

/** Group moved by `delta` places (−1: to the left). */
export function moveGroup(r: Resolved, groupId: string, delta: number): BenchOverride {
  const ov = clone(r);
  const k = ov.groups.findIndex((g) => g.id === groupId);
  const to = k + delta;
  if (k < 0 || to < 0 || to >= ov.groups.length) return ov;
  const [g] = ov.groups.splice(k, 1);
  ov.groups.splice(to, 0, g!);
  return ov;
}

/* --- Storage ------------------------------------------------------------------------------------------------- */

export const LAYOUT_KEY = "cad.ribbon.layout.v1";

interface Stored {
  v: 1;
  benches: Record<string, BenchOverride>;
}

/** Validated content of the stored layouts (anything unreadable: no layout). */
export function parseStored(raw: string | null): Record<string, BenchOverride> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Stored;
    if (!v || v.v !== 1 || typeof v.benches !== "object" || !v.benches) return {};
    const out: Record<string, BenchOverride> = {};
    for (const [k, b] of Object.entries(v.benches)) {
      if (!b || !Array.isArray(b.groups)) continue;
      out[k] = {
        hidden: Array.isArray(b.hidden) ? b.hidden.filter((x): x is string => typeof x === "string") : [],
        groups: b.groups
          .filter((g) => g && typeof g.id === "string")
          .map((g) => ({
            id: g.id,
            ...(typeof g.label === "string" ? { label: g.label } : {}),
            ...(g.custom ? { custom: true } : {}),
            ...(typeof g.stacked === "boolean" ? { stacked: g.stacked } : {}),
            items: Array.isArray(g.items) ? g.items.filter((i) => i && typeof i.id === "string").map((i) => (i.size === "large" || i.size === "small" ? { id: i.id, size: i.size } : { id: i.id })) : [],
          })),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** `?ribbon=default` in the address: the default layout, whatever is saved (films, screenshots, support). */
const forceDefault = (() => {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get("ribbon") === "default";
  } catch {
    return false;
  }
})();

function load(): Record<string, BenchOverride> {
  if (forceDefault) return {};
  try {
    return parseStored(globalThis.localStorage?.getItem(LAYOUT_KEY) ?? null);
  } catch {
    return {};
  }
}

const [layouts, setLayouts] = createSignal<Record<string, BenchOverride>>(load());
export { layouts };

/* --- Account sync (client hook only; no server side yet) ---------------------------------------------------------
 * A sync provider (account module, later) subscribes to the local changes and pushes `serializeLayouts()` to the
 * account; on sign-in or when the account copy is newer, it calls `applySyncedLayouts(json)`. Last write wins, per
 * machine; `?ribbon=default` neither sends nor applies.
 */
type LayoutListener = (json: string) => void;
const listeners = new Set<LayoutListener>();

/** Told of each change made on this machine (not of the layouts applied from the account). Returns the unsubscriber. */
export function onLayoutsChanged(fn: LayoutListener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Stored form of the current layouts (same JSON as localStorage). */
export const serializeLayouts = (benches: Record<string, BenchOverride> = layouts()): string => JSON.stringify({ v: 1, benches } satisfies Stored);

/** Layouts received from the account: validated, applied and saved locally (listeners not told). False if unreadable. */
export function applySyncedLayouts(json: string): boolean {
  if (forceDefault) return false;
  const next = parseStored(json);
  if (!Object.keys(next).length && !isEmptyStore(json)) return false;
  persist(next, false);
  return true;
}

/** `json` is a valid store without any layout (everything reset on another machine). */
function isEmptyStore(json: string): boolean {
  try {
    const v = JSON.parse(json) as Partial<Stored> | null;
    return !!v && v.v === 1 && !!v.benches && typeof v.benches === "object" && !Object.keys(v.benches).length;
  } catch {
    return false;
  }
}

function persist(next: Record<string, BenchOverride>, notify = true): void {
  setLayouts(next);
  if (forceDefault) return;
  if (notify) {
    const json = serializeLayouts(next);
    for (const fn of listeners)
      try {
        fn(json);
      } catch (e) {
        console.error(e);
      }
  }
  try {
    if (Object.keys(next).length) localStorage.setItem(LAYOUT_KEY, JSON.stringify({ v: 1, benches: next } satisfies Stored));
    else localStorage.removeItem(LAYOUT_KEY);
  } catch {
    /* storage unavailable: the layout lasts for the session */
  }
}

/** User layout of a workbench (null: back to the default layout). */
export function setBenchLayout(bench: string, ov: BenchOverride | null): void {
  const next = { ...layouts() };
  if (ov) next[bench] = ov;
  else delete next[bench];
  persist(next);
}

export function resetAllLayouts(): void {
  persist({});
}

/** Workbench whose ribbon is being customised (edit mode), otherwise null. */
const [editingRibbon, setEditingRibbon] = createSignal<string | null>(null);
export { editingRibbon, setEditingRibbon };

/** Hidden tools shown anyway (guided tour target), by command id. */
const [revealed, setRevealed] = createSignal<readonly string[]>([]);
export { revealed };

/** Shows hidden tools while `ids` is set (guided tours); returns the function that stops. */
export function revealTools(ids: string[]): () => void {
  setRevealed((prev) => [...prev, ...ids]);
  return () =>
    setRevealed((prev) => {
      const next = [...prev];
      for (const id of ids) {
        const k = next.indexOf(id);
        if (k >= 0) next.splice(k, 1);
      }
      return next;
    });
}

/** Command id targeted by a selector such as `.ribbon-btn[data-cmd="part.extrude"]`, otherwise null. */
export function targetToolId(selector: string | undefined): string | null {
  const m = selector?.match(/\[data-(?:cmd|action|rid)="([^"]+)"\]/);
  return m ? m[1]! : null;
}
