// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { PROJECT_FORMAT, ProjectError, type Actor, type BadgeDef, type Project } from "./types.ts";
import type { Team, TeamResult } from "./team.ts";

/**
 * Badges of the documents of a project (lot 12): where a part stands (one state: to start, draft, in progress, to
 * review, done) and markers that add up (simplified representation, dimension to check, missing source, purchased
 * part, blocked, help wanted), plus the project's own badges (name and color, settings.badges, made by the managers).
 * Every member sets or removes them directly, without a proposal; each badge keeps who set it and when, and the
 * document keeps a short log of the changes.
 *
 * One file per document, so that two people working on two parts never touch the same file:
 *   .cadycam/badges/<docId>.json
 * Online: a team item of kind `badges` (key: the document id), through /ops like the rest. A removed badge stays as
 * `on: false` (a shared folder or a git merge cannot express a removal): `mergeDocBadges` keeps the latest change of
 * each badge, so two copies of the file merge without losing anyone's change.
 */

export type BadgeState = "todo" | "draft" | "doing" | "review" | "done";
/** Order of the states (exclusive: a document is in one state at most). */
export const BADGE_STATES: readonly BadgeState[] = ["todo", "draft", "doing", "review", "done"];

export type BadgeMark = "simplified" | "check-dims" | "missing-source" | "purchased" | "blocked" | "help";
/** Predefined markers (any number on a document). */
export const BADGE_MARKS: readonly BadgeMark[] = ["simplified", "check-dims", "missing-source", "purchased", "blocked", "help"];

/**
 * Progress of a document from its state, when nothing more precise says it (see followUp in team.ts): a progress set by
 * hand wins, then the tasks of the document; "done" always counts 100 (the members said the part is finished).
 */
export const BADGE_STATE_PROGRESS: Readonly<Record<BadgeState, number>> = { todo: 0, draft: 20, doing: 50, review: 80, done: 100 };

/** Color and icon of the predefined badges (the interface names them in each language). */
export const BADGE_LOOK: Readonly<Record<BadgeState | BadgeMark, { color: string; icon: string }>> = {
  todo: { color: "#8a94a6", icon: "○" },
  draft: { color: "#c9a227", icon: "✎" },
  doing: { color: "#2f80ed", icon: "◐" },
  review: { color: "#9b51e0", icon: "👁" },
  done: { color: "#27ae60", icon: "✔" },
  simplified: { color: "#56ccf2", icon: "◇" },
  "check-dims": { color: "#f2994a", icon: "⌀" },
  "missing-source": { color: "#eb5757", icon: "?" },
  purchased: { color: "#6d7b8d", icon: "🛒" },
  blocked: { color: "#c0392b", icon: "⛔" },
  help: { color: "#e67e22", icon: "✋" },
};

/** Project badges: at most this many, names of at most 40 characters. */
export const MAX_CUSTOM_BADGES = 30;
/** Changes kept in the log of one document (the oldest dropped). */
export const MAX_BADGE_LOG = 50;

export const isBadgeState = (id: unknown): id is BadgeState => typeof id === "string" && (BADGE_STATES as readonly string[]).includes(id);
export const isBadgeMark = (id: unknown): id is BadgeMark => typeof id === "string" && (BADGE_MARKS as readonly string[]).includes(id);
/** Id of a project badge: `c-` and letters, digits, `-`. */
export const validCustomBadgeId = (id: unknown): id is string => typeof id === "string" && /^c-[a-z0-9-]{1,40}$/.test(id);

/** Who set (or removed) a badge, and when. */
export interface BadgeStamp {
  on: boolean;
  by: string;
  at: string;
}

/** One change of the log: a badge (state or marker) set or removed. */
export interface BadgeLogEntry {
  badge: string;
  on: boolean;
  by: string;
  at: string;
}

/** `.cadycam/badges/<docId>.json`. */
export interface DocBadges {
  format: number;
  docId: string;
  /** State of the document (`id` null: no state any more). */
  state?: { id: BadgeState | null; by: string; at: string };
  /** Markers and project badges, by id (`on: false`: removed, kept for the merge). */
  marks: Record<string, BadgeStamp>;
  /** Last changes, oldest first. */
  log: BadgeLogEntry[];
}

export const badgesFile = (docId: string): string => `.cadycam/badges/${docId}.json`;

export const emptyDocBadges = (docId: string): DocBadges => ({ format: PROJECT_FORMAT, docId, marks: {}, log: [] });

const stamp = (x: unknown): BadgeStamp | null => {
  const s = x as Partial<BadgeStamp> | null;
  return s && typeof s === "object" && typeof s.by === "string" && typeof s.at === "string" ? { on: s.on !== false, by: s.by.slice(0, 80), at: s.at.slice(0, 40) } : null;
};

/** Badges read from a file or the server: checked, unknown fields dropped. */
export function readDocBadges(raw: unknown, docId?: string): DocBadges {
  const r = raw as Partial<DocBadges> | null;
  if (!r || typeof r !== "object" || typeof r.docId !== "string" || (docId !== undefined && r.docId !== docId)) throw new ProjectError("bad-format", "badges");
  const out = emptyDocBadges(r.docId);
  out.format = typeof r.format === "number" ? r.format : PROJECT_FORMAT;
  const st = r.state as { id?: unknown; by?: unknown; at?: unknown } | undefined;
  if (st && typeof st === "object" && typeof st.by === "string" && typeof st.at === "string" && (st.id === null || isBadgeState(st.id)))
    out.state = { id: st.id as BadgeState | null, by: st.by.slice(0, 80), at: st.at.slice(0, 40) };
  if (r.marks && typeof r.marks === "object")
    for (const [id, x] of Object.entries(r.marks)) {
      const s = stamp(x);
      if (s && (isBadgeMark(id) || validCustomBadgeId(id))) out.marks[id] = s;
    }
  if (Array.isArray(r.log))
    out.log = r.log
      .filter((e): e is BadgeLogEntry => !!e && typeof e === "object" && typeof e.badge === "string" && typeof e.by === "string" && typeof e.at === "string")
      .map((e) => ({ badge: e.badge.slice(0, 44), on: e.on !== false, by: e.by.slice(0, 80), at: e.at.slice(0, 40) }))
      .slice(-MAX_BADGE_LOG);
  return out;
}

/**
 * Two copies of the badges of one document (git merge, shared folder): the latest change of the state and of each badge
 * wins (same date: the one set, then the author's name, so every machine gets the same result); the logs are joined.
 */
export function mergeDocBadges(a: DocBadges, b: DocBadges): DocBadges {
  const later = <T extends { by: string; at: string }>(x: T | undefined, y: T | undefined, on: (t: T) => boolean): T | undefined => {
    if (!x) return y;
    if (!y) return x;
    if (x.at !== y.at) return x.at > y.at ? x : y;
    if (on(x) !== on(y)) return on(x) ? x : y;
    return x.by <= y.by ? x : y;
  };
  const marks: Record<string, BadgeStamp> = {};
  for (const id of [...new Set([...Object.keys(a.marks), ...Object.keys(b.marks)])].sort()) marks[id] = later(a.marks[id], b.marks[id], (s) => s.on)!;
  const key = (e: BadgeLogEntry) => `${e.at}\u0000${e.by}\u0000${e.badge}\u0000${e.on}`;
  const log = [...new Map([...a.log, ...b.log].map((e) => [key(e), e])).values()].sort((x, y) => key(x).localeCompare(key(y))).slice(-MAX_BADGE_LOG);
  const state = later(a.state, b.state, (s) => s.id !== null);
  return { format: Math.max(a.format, b.format), docId: a.docId, ...(state ? { state } : {}), marks, log };
}

/** Project badges, checked (settings written by hand, or imported): id, name, color #rrggbb. */
export function normalizeBadgeDefs(raw: unknown): BadgeDef[] {
  if (!Array.isArray(raw)) return [];
  const out: BadgeDef[] = [];
  for (const x of raw as unknown[]) {
    const d = (x && typeof x === "object" ? x : {}) as Partial<BadgeDef>;
    const id = d.id;
    if (!validCustomBadgeId(id) || out.some((o) => o.id === id)) continue;
    const name = String(d.name ?? "").trim().slice(0, 40);
    if (!name) continue;
    const color = typeof d.color === "string" && /^#[0-9a-fA-F]{6}$/.test(d.color) ? d.color.toLowerCase() : "#8a94a6";
    out.push({ id, name, color });
    if (out.length >= MAX_CUSTOM_BADGES) break;
  }
  return out;
}

/** Project badges of a project. */
export const badgeDefsOf = (p: Project | null | undefined): BadgeDef[] => normalizeBadgeDefs(p?.settings.badges);

/** Id of a new project badge made from its name ("Peinture" → "c-peinture"), unique in the project. */
export function customBadgeId(name: string, taken: readonly BadgeDef[]): string {
  const base =
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "badge";
  let id = `c-${base}`;
  for (let n = 2; taken.some((d) => d.id === id); n++) id = `c-${base}-${n}`;
  return id;
}

// --- Reading -------------------------------------------------------------------------------------------------------------------

/** Badges of a document now: its state (if any) and the badges set, each with who set it and when. */
export interface BadgeView {
  state: { id: BadgeState; by: string; at: string } | null;
  /** Markers first (in their order), then the project badges (in the order of the settings). */
  marks: { id: string; by: string; at: string }[];
}

export function docBadges(t: Team | undefined, docId: string, defs: readonly BadgeDef[] = []): BadgeView {
  const b = t?.badges?.[docId];
  const state = b?.state?.id ? { id: b.state.id, by: b.state.by, at: b.state.at } : null;
  const order = [...BADGE_MARKS, ...defs.map((d) => d.id)];
  const marks = order.filter((id) => b?.marks[id]?.on).map((id) => ({ id, by: b!.marks[id]!.by, at: b!.marks[id]!.at }));
  return { state, marks };
}

/** Ids of every badge on a document (its state, then the markers). */
export const badgeIds = (v: BadgeView): string[] => [...(v.state ? [v.state.id] : []), ...v.marks.map((m) => m.id)];

/** Documents carrying a badge (a state or a marker). */
export function docsWithBadge(t: Team | undefined, p: Project, badge: string): string[] {
  const defs = badgeDefsOf(p);
  return p.documents.filter((d) => badgeIds(docBadges(t, d.id, defs)).includes(badge)).map((d) => d.id);
}

/** How many documents are in each state (and without any: `none`), and carry each marker. */
export function badgeCounts(t: Team | undefined, p: Project): Record<string, number> {
  const defs = badgeDefsOf(p);
  const out: Record<string, number> = { none: 0 };
  for (const d of p.documents) {
    const v = docBadges(t, d.id, defs);
    if (!v.state) out.none = (out.none ?? 0) + 1;
    for (const id of badgeIds(v)) out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

// --- Operation ------------------------------------------------------------------------------------------------------------------

export interface BadgesInput {
  docId: string;
  /** New state (null: no state). A state id given in `add` is taken as the state. */
  state?: BadgeState | null;
  add?: string[];
  remove?: string[];
}

/**
 * Sets and removes badges of a document. Any member of the project may (contributors included; a banned account has
 * left the members, and the server refuses it before). Two states at once are refused (exclusive). A project badge must
 * exist to be set; an unknown one can still be removed (a badge deleted from the settings).
 */
export function setDocBadges(t: Team, p: Project, input: BadgesInput, actor: Actor): TeamResult {
  if (!p.members.some((m) => m.name === actor.user)) throw new ProjectError("forbidden", "badges");
  if (!p.documents.some((d) => d.id === input.docId)) throw new ProjectError("unknown-document", input.docId);
  const add = [...new Set(input.add ?? [])];
  const remove = [...new Set(input.remove ?? [])];
  if (add.length + remove.length > 40) throw new ProjectError("bad-format", "badges");
  const states = add.filter(isBadgeState);
  if (states.length > 1 || (states.length && input.state !== undefined && input.state !== states[0])) throw new ProjectError("bad-format", "exclusive");
  let nextState: BadgeState | null | undefined = states[0] ?? input.state;
  if (nextState !== undefined && nextState !== null && !isBadgeState(nextState)) throw new ProjectError("bad-format", String(nextState));
  const defs = badgeDefsOf(p);
  const markAdd = add.filter((id) => !isBadgeState(id));
  for (const id of markAdd) if (!isBadgeMark(id) && !defs.some((d) => d.id === id)) throw new ProjectError("unknown-badge", id);
  for (const id of remove) if (!isBadgeState(id) && !isBadgeMark(id) && !validCustomBadgeId(id)) throw new ProjectError("unknown-badge", id);
  for (const id of markAdd) if (remove.includes(id)) throw new ProjectError("bad-format", id);

  const cur = t.badges?.[input.docId] ?? emptyDocBadges(input.docId);
  // Removing the current state clears it (unless a new one is set in the same operation).
  if (nextState === undefined && cur.state?.id && remove.includes(cur.state.id)) nextState = null;
  const marks = { ...cur.marks };
  const log = [...cur.log];
  const by = actor.user;
  const at = actor.now;
  let state = cur.state;
  if (nextState !== undefined && (cur.state?.id ?? null) !== nextState) {
    if (cur.state?.id) log.push({ badge: cur.state.id, on: false, by, at });
    if (nextState) log.push({ badge: nextState, on: true, by, at });
    state = { id: nextState, by, at };
  }
  for (const id of markAdd)
    if (!marks[id]?.on) {
      marks[id] = { on: true, by, at };
      log.push({ badge: id, on: true, by, at });
    }
  for (const id of remove)
    if (!isBadgeState(id) && marks[id]?.on) {
      marks[id] = { on: false, by, at };
      log.push({ badge: id, on: false, by, at });
    }
  if (state === cur.state && log.length === cur.log.length) return { team: t, tasks: [], threads: [], index: false };
  const next: DocBadges = { format: PROJECT_FORMAT, docId: input.docId, ...(state ? { state } : {}), marks, log: log.slice(-MAX_BADGE_LOG) };
  return { team: { ...t, badges: { ...(t.badges ?? {}), [input.docId]: next } }, tasks: [], threads: [], index: false, badges: [input.docId] };
}
