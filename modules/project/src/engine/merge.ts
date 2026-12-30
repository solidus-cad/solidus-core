// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { checkDocumentRefs, type DocIssue } from "./check.ts";
import { canonicalJson } from "./hash.ts";
import { history, isAncestor } from "./versions.ts";
import type { ContentObject, Version } from "./types.ts";

/**
 * Three-way merge of two contents of a document (a proposal brought up to date with the official version): `base` the
 * common ancestor, `ours` the official version (main), `theirs` the proposal. Read at the grain of the document: the
 * features of a part, the components and mates of an assembly, the references, by id; the parameters by name; any other
 * field key by key. What changed on one side only is taken; the same item changed differently on both sides, or deleted
 * on one side and changed on the other, is a conflict, settled by a choice (keep the official version / keep the
 * proposal), never silently.
 */

export type MergeSide = "ours" | "theirs";

/** What the conflict is about: an item of a list (by id or name), a field, or a whole file. */
export type MergeConflictKind = "feature" | "component" | "mate" | "parameter" | "reference" | "item" | "field" | "file";

/**
 * Why: changed differently on both sides (or added on both sides with different contents), deleted in the official
 * version while the proposal changed it, deleted in the proposal while the official version changed it.
 */
export type MergeConflictReason = "both-changed" | "deleted-ours" | "deleted-theirs";

export interface MergeConflict {
  /** Stable key of the conflict, the key of the choices: `document.json/features/f12`. */
  key: string;
  file: string;
  kind: MergeConflictKind;
  /** Id of the item, name of the parameter, path of the field. */
  id: string;
  /** Readable name (the item's name, else its type and id). */
  label: string;
  reason: MergeConflictReason;
}

export interface MergeResult {
  /** Merged content; a conflict without a choice keeps the official side (valid only when `unresolved` is 0). */
  content: ContentObject;
  conflicts: MergeConflict[];
  /** Conflicts without a choice. */
  unresolved: number;
}

type Json = unknown;
type Obj = Record<string, Json>;

const isPlain = (v: Json): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: Json, b: Json): boolean => (a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b));

const KIND_OF_LIST: Record<string, MergeConflictKind> = {
  features: "feature",
  components: "component",
  mates: "mate",
  constraints: "mate",
  parameters: "parameter",
  variables: "parameter",
  params: "parameter",
  references: "reference",
};

/** Key of the items of a list: `id` when every item has a distinct one, else `name`; null when the list is not keyed. */
function listKey(lists: readonly (Json | undefined)[]): "id" | "name" | null {
  const arrays = lists.filter((l): l is Json[] => l !== undefined);
  if (!arrays.every(Array.isArray)) return null;
  for (const k of ["id", "name"] as const) {
    if (arrays.every((a) => a.every((x) => isPlain(x) && typeof x[k] === "string") && new Set(a.map((x) => (x as Obj)[k])).size === a.length)) return k;
  }
  return null;
}

const labelOf = (it: Json, id: string): string => {
  const o = isPlain(it) ? it : {};
  return typeof o.name === "string" && o.name.trim() ? o.name : typeof o.type === "string" ? `${o.type} (${id})` : id;
};

/** Rollback bar at the end of the features (the usual case): stands for « the end » so that features added on both sides merge. */
const END = "\u0000end";
function withEnd(v: Json): Json {
  if (!isPlain(v) || typeof v.rollback !== "number" || !Array.isArray(v.features) || v.rollback < v.features.length) return v;
  return { ...v, rollback: END };
}
function fromEnd(v: Json): Json {
  if (!isPlain(v) || v.rollback !== END) return v;
  return { ...v, rollback: Array.isArray(v.features) ? v.features.length : 0 };
}

class Merger {
  conflicts: MergeConflict[] = [];
  unresolved = 0;
  constructor(private readonly choices: Readonly<Record<string, MergeSide>>) {}

  private conflict(c: MergeConflict, o: Json, t: Json): Json {
    this.conflicts.push(c);
    const choice = this.choices[c.key];
    if (!choice) this.unresolved++;
    return choice === "theirs" ? t : o;
  }

  /** Value at `path` (file first): undefined for « absent ». */
  value(file: string, path: string[], b: Json, o: Json, t: Json): Json {
    if (same(o, t)) return o;
    if (same(b, o)) return t;
    if (same(b, t)) return o;
    if (isPlain(o) && isPlain(t) && (b === undefined || isPlain(b))) return this.object(file, path, (b ?? {}) as Obj, o, t);
    const key = listKey([b, o, t]);
    if (key && Array.isArray(o) && Array.isArray(t)) return this.list(file, path, key, (b ?? []) as Obj[], o as Obj[], t as Obj[]);
    const where = path.join(".");
    const reason: MergeConflictReason = o === undefined ? "deleted-ours" : t === undefined ? "deleted-theirs" : "both-changed";
    return this.conflict({ key: [file, ...path].join("/"), file, kind: path.length ? "field" : "file", id: where || file, label: where || file, reason }, o, t);
  }

  private object(file: string, path: string[], b: Obj, o: Obj, t: Obj): Obj {
    const out: Obj = {};
    for (const k of [...new Set([...Object.keys(o), ...Object.keys(t), ...Object.keys(b)])]) {
      const v = this.value(file, [...path, k], b[k], o[k], t[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  private list(file: string, path: string[], key: "id" | "name", b: Obj[], o: Obj[], t: Obj[]): Obj[] {
    const idOf = (x: Obj) => x[key] as string;
    const mb = new Map(b.map((x) => [idOf(x), x]));
    const mo = new Map(o.map((x) => [idOf(x), x]));
    const mt = new Map(t.map((x) => [idOf(x), x]));
    const kind = KIND_OF_LIST[path.at(-1) ?? ""] ?? "item";
    const merged = new Map<string, Obj>();
    for (const id of [...new Set([...mo.keys(), ...mt.keys(), ...mb.keys()])]) {
      const bi = mb.get(id);
      const oi = mo.get(id);
      const ti = mt.get(id);
      let v: Json;
      if (same(oi, ti)) v = oi;
      else if (same(bi, oi)) v = ti;
      else if (same(bi, ti)) v = oi;
      else {
        const reason: MergeConflictReason = oi === undefined ? "deleted-ours" : ti === undefined ? "deleted-theirs" : "both-changed";
        v = this.conflict({ key: [file, ...path, id].join("/"), file, kind, id, label: labelOf(oi ?? ti, id), reason }, oi, ti);
      }
      if (v !== undefined) merged.set(id, v as Obj);
    }
    // Order: the official one; an item of the proposal only goes after the item it follows there, and after the items
    // the official version added at that place (added on both sides at the end: the official ones first).
    const order = o.map(idOf).filter((id) => merged.has(id));
    const addedOurs = (id: string) => !mb.has(id) && !mt.has(id);
    const tIds = t.map(idOf);
    tIds.forEach((id, i) => {
      if (!merged.has(id) || order.includes(id)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) {
        const p = order.indexOf(tIds[j]!);
        if (p >= 0) {
          at = p + 1;
          break;
        }
      }
      while (at < order.length && addedOurs(order[at]!)) at++;
      order.splice(at, 0, id);
    });
    // Items present in neither order (a deletion of the official version brought back by a choice): at the end.
    for (const id of merged.keys()) if (!order.includes(id)) order.push(id);
    return order.map((id) => merged.get(id)!);
  }
}

/**
 * Merges `theirs` (the proposal) into `ours` (the official version) from `base` (their common ancestor; null: none).
 * `choices`: the side kept for each conflict, by key (from an earlier call).
 */
export function mergeContent(base: ContentObject | null, ours: ContentObject, theirs: ContentObject, choices: Readonly<Record<string, MergeSide>> = {}): MergeResult {
  const m = new Merger(choices);
  const files: Record<string, unknown> = {};
  const bf = base?.files ?? {};
  for (const name of [...new Set([...Object.keys(ours.files), ...Object.keys(theirs.files), ...Object.keys(bf)])]) {
    const v = fromEnd(m.value(name, [], withEnd(bf[name]), withEnd(ours.files[name]), withEnd(theirs.files[name])));
    if (v !== undefined) files[name] = v;
  }
  return { content: { ...ours, files }, conflicts: m.conflicts, unresolved: m.unresolved };
}

/**
 * Common ancestor of two versions (merge base): the newest version reachable from both that is not an ancestor of
 * another common one; null when they share nothing (or the history cannot be read).
 */
export function mergeBase(get: (id: string) => Version | undefined, a: string, b: string): string | null {
  const ofA = new Set(history(get, [a]).map((v) => v.id));
  const common = history(get, [b]).filter((v) => ofA.has(v.id));
  // Newest first: the best one is nearly always the first; a few are checked against the others (criss-cross merges).
  for (const c of common.slice(0, 20)) if (!common.some((d) => d.id !== c.id && isAncestor(get, c.id, d.id))) return c.id;
  return common[0]?.id ?? null;
}

/**
 * Problems of the structure the merge brings into the document (a feature on a sketch deleted on the other side, a
 * mate on a removed occurrence…), not those either side already had.
 */
export function mergeIssues(ours: ContentObject, theirs: ContentObject, merged: ContentObject): DocIssue[] {
  const key = (i: DocIssue) => `${i.code}|${i.file ?? ""}|${i.itemId ?? ""}|${i.field ?? ""}|${i.target ?? ""}`;
  const known = new Set([...checkDocumentRefs(ours.files), ...checkDocumentRefs(theirs.files)].map(key));
  return checkDocumentRefs(merged.files).filter((i) => !known.has(key(i)));
}
