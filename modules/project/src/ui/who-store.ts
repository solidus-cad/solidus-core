import { createEffect, createMemo, createRoot, createSignal, on, untrack } from "solid-js";
import { activeKind, componentAt, setOccurrenceTint, viewHover, ws } from "@app/workspace.ts";
import { assignHues, hueColor, hueHex, nameHue, whoWorksOnWhat, type WhoWorks } from "../engine/index.ts";
import { currentUser, linkOf, nowIso, project, state, versions } from "./store.ts";

/**
 * « Who works on what »: reservations grouped by person (Members view, legend), a stable color per person (avatars,
 * Architecture, 3D view) and, when shown, the occurrences of the active assembly tinted by the color of whoever took
 * their document. Nothing per frame: the color of each occurrence is resolved once, at the first redraw after a change of
 * the reservations or of the structure of the assembly, then read from a map.
 */

/** Grey of the occurrences nobody took, while the view is shown. */
export const FREE_TINT = "#c3c7ce";

const [shown, setShown] = createSignal(false);
export const whoShown = shown;
export const setWhoShown = (on: boolean): void => void setShown(on);
export const toggleWho = (): void => void setShown((s) => !s);

const EMPTY: WhoWorks = { people: [], free: [], byDoc: new Map() };

/** Who works on what in the open project (reactive). */
export const who = createRoot(() =>
  createMemo((): WhoWorks => {
    const s = state();
    if (!s) return EMPTY;
    return whoWorksOnWhat({
      documents: s.project.documents,
      reservations: s.reservations,
      versions: Object.values(versions()),
      members: s.project.members.map((m) => m.name),
      now: nowIso(),
      days: s.project.settings.reservationDays,
      me: currentUser(),
    });
  }),
);

/** Hues of the people of the project (members and holders). */
const hues = createRoot(() => createMemo(() => new Map(who().people.map((p) => [p.name, p.hue]))));

/** Hue of a person: the one of the project when they are in it, else that of their name alone. */
export function personHue(name: string): number {
  return hues().get(name) ?? assignHues([name]).get(name) ?? nameHue(name);
}

/** CSS color of a person (asleep: greyed). */
export const personColor = (name: string, dormant = false): string => hueColor(personHue(name), dormant);

/** Taken document whose occurrence is at `key` (leaf of the active assembly): the deepest taken document of its path. */
export interface KeyHolder {
  docId: string;
  docName: string;
  by: string;
  hue: number;
  dormant: boolean;
  message: string;
  sinceDays: number;
  me: boolean;
}

/** Holder of the occurrence at `key` (path of component ids), null when nobody took any document along it. */
export function holderAt(key: string): KeyHolder | null {
  const w = who();
  if (!w.byDoc.size) return null;
  const ids = key.split("/");
  for (let n = ids.length; n > 0; n--) {
    const c = componentAt(ids.slice(0, n).join("/"));
    const target = c ? (c.assemblyId ?? c.partId) : "";
    const link = target ? linkOf(target) : null;
    const h = link ? w.byDoc.get(link.doc.id) : undefined;
    if (link && h) return { docId: link.doc.id, docName: link.doc.name, by: h.by, hue: h.hue, dormant: h.dormant, message: h.message, sinceDays: h.sinceDays, me: h.by === currentUser() };
  }
  return null;
}

// --- 3D tint ------------------------------------------------------------------------------------------------------------------

/** Holder of each leaf seen since the last change (null: nobody). */
let cache = new Map<string, KeyHolder | null>();

let legendQueued = false;

const resolve = (key: string): KeyHolder | null => {
  let h = cache.get(key);
  if (h === undefined) {
    cache.set(key, (h = untrack(() => holderAt(key))));
    // Leaves drawn later (meshes computed after the first redraw): the legend follows, once per batch.
    if (!legendQueued) {
      legendQueued = true;
      queueMicrotask(() => {
        legendQueued = false;
        if (shown()) setLegend(legendOf(cache.values()));
      });
    }
  }
  return h;
};

/** Color of a leaf while the view is shown. */
const tintOf = (key: string): string => {
  const h = resolve(key);
  return h ? hueHex(h.hue, h.dormant) : FREE_TINT;
};

/** One entry of the legend: a person (or nobody, `by` null) and how many documents of the assembly they took. */
export interface LegendEntry {
  by: string | null;
  hue: number;
  me: boolean;
  docs: number;
  dormant: number;
}

const [legend, setLegend] = createSignal<LegendEntry[]>([]);
/** Legend of the tinted assembly, by person (people first, by number of documents). */
export const whoLegend = legend;

/** Legend from the leaves resolved at the last redraw. */
export function legendOf(holders: Iterable<KeyHolder | null>): LegendEntry[] {
  const by = new Map<string, { hue: number; me: boolean; docs: Set<string>; dormant: Set<string> }>();
  let free = 0;
  for (const h of holders) {
    if (!h) {
      free++;
      continue;
    }
    let e = by.get(h.by);
    if (!e) by.set(h.by, (e = { hue: h.hue, me: h.me, docs: new Set(), dormant: new Set() }));
    e.docs.add(h.docId);
    if (h.dormant) e.dormant.add(h.docId);
  }
  const out: LegendEntry[] = [...by].map(([name, e]) => ({ by: name, hue: e.hue, me: e.me, docs: e.docs.size, dormant: e.dormant.size }));
  out.sort((a, b) => b.docs - a.docs || a.by!.localeCompare(b.by!));
  if (free) out.push({ by: null, hue: 0, me: false, docs: free, dormant: 0 });
  return out;
}

/**
 * Structure of the active assembly: ids and documents of its top-level occurrences (not their positions: dragging a
 * part changes nothing here).
 */
const structure = (): string => (ws.asm ? `${ws.activeId}|${ws.asm.components.map((c) => `${c.id}:${c.assemblyId ?? c.partId}`).join(",")}` : "");

/** Tint of the occurrences, on while the view is shown in an assembly. Called once at activation. */
export function installWhoTint(): void {
  createRoot(() =>
    createEffect(
      on([shown, () => activeKind() === "assembly", who, structure], ([on, asm]) => {
        cache = new Map();
        if (!on || !asm) {
          setOccurrenceTint("project.who", null);
          setLegend([]);
          return;
        }
        // Redraws the assembly: each leaf resolved once, the legend follows (resolve).
        untrack(() => setOccurrenceTint("project.who", tintOf));
      }),
    ),
  );
}

/** Holder of the occurrence under the pointer in the 3D view (reactive), null: none or nobody took it. */
export const hoveredHolder = createRoot(() =>
  createMemo((): KeyHolder | null => {
    const k = viewHover();
    if (!k || activeKind() !== "assembly" || !project()) return null;
    void who();
    return untrack(() => holderAt(k));
  }),
);
