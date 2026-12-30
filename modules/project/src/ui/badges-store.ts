import { createSignal } from "solid-js";
import {
  BADGE_LOOK,
  BADGE_MARKS,
  BADGE_STATES,
  badgeCounts,
  badgeDefsOf,
  badgeIds,
  customBadgeId,
  docBadges,
  isBadgeMark,
  isBadgeState,
  isManager,
  type BadgeDef,
  type BadgeLogEntry,
  type BadgeState,
  type BadgeView,
} from "../engine/index.ts";
import { bannedInfo } from "./moderation.ts";
import { currentUser, isOnline, online, project, run, state } from "./store.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Badges of the documents in the interface (lot 12; rules in the engine, badges.ts): what each document carries, who
 * may change them, the filter of the Project panel. Every change is one operation `doc-badges` (local folder or server).
 */

export const badgeDefs = (): BadgeDef[] => badgeDefsOf(project());
export const badgesOf = (docId: string): BadgeView => docBadges(state()?.team, docId, badgeDefs());
export const badgeLog = (docId: string): BadgeLogEntry[] => [...(state()?.team?.badges?.[docId]?.log ?? [])].reverse();

/** Any member of the project (contributors included), not a banned account nor a reader of a public project. */
export function canSetBadges(): boolean {
  const p = project();
  if (!p || bannedInfo()) return false;
  if (isOnline()) return !!online()?.me;
  return p.members.some((m) => m.name === currentUser());
}

/** Owner or admin: creates and deletes the project badges. */
export const canDefineBadges = (): boolean => !!project() && !bannedInfo() && isManager(project()!, currentUser());

/** Name of a badge in the interface language (a project badge: its name; deleted: its id). */
export function badgeLabel(id: string): string {
  if (isBadgeState(id) || isBadgeMark(id)) return tt(`badge.${id}` as ProjectKey);
  return badgeDefs().find((d) => d.id === id)?.name ?? id.replace(/^c-/, "");
}

export function badgeLook(id: string): { color: string; icon: string } {
  if (isBadgeState(id) || isBadgeMark(id)) return BADGE_LOOK[id];
  return { color: badgeDefs().find((d) => d.id === id)?.color ?? "#8a94a6", icon: "●" };
}

const date = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** Tooltip of a badge: its name, who set it and when. */
export const badgeTitle = (id: string, by: string, at: string): string => tt("badge.by").replace("{badge}", badgeLabel(id)).replace("{user}", by).replace("{date}", date(at));

export const logLine = (e: BadgeLogEntry): string => `${date(e.at)} · ${tt(e.on ? "badge.logOn" : "badge.logOff").replace("{user}", e.by).replace("{badge}", badgeLabel(e.badge))}`;

/** Every badge a member can set on a document now: states, markers, project badges. */
export const allBadges = (): { states: readonly BadgeState[]; marks: string[] } => ({ states: BADGE_STATES, marks: [...BADGE_MARKS, ...badgeDefs().map((d) => d.id)] });

// --- Commands -------------------------------------------------------------------------------------------------------------------

/** State of the document (the same state again: removed). */
export function setState(docId: string, id: BadgeState): Promise<boolean> {
  const cur = badgesOf(docId).state?.id ?? null;
  return run({ type: "doc-badges", docId, state: cur === id ? null : id }, docId);
}

/** Sets or removes a marker (or a project badge). */
export function toggleMark(docId: string, id: string): Promise<boolean> {
  const on = badgesOf(docId).marks.some((m) => m.id === id);
  return run({ type: "doc-badges", docId, ...(on ? { remove: [id] } : { add: [id] }) }, docId);
}

/** Several changes at once (AI tools): the state, badges to set, badges to remove. */
export const applyBadges = (docId: string, change: { state?: BadgeState | null; add?: string[]; remove?: string[] }): Promise<boolean> => run({ type: "doc-badges", docId, ...change }, docId);

/** New project badge (owner or admin): a settings change. */
export function createBadgeDef(name: string, color: string): Promise<boolean> {
  const defs = badgeDefs();
  const n = name.trim();
  if (!n) return Promise.resolve(false);
  return run({ type: "settings", patch: { badges: [...defs, { id: customBadgeId(n, defs), name: n.slice(0, 40), color }] } });
}

export const deleteBadgeDef = (id: string): Promise<boolean> => run({ type: "settings", patch: { badges: badgeDefs().filter((d) => d.id !== id) } });

// --- Filter of the Project panel ------------------------------------------------------------------------------------------------

/** Badge the document list is filtered on (`none`: documents without a state; null: all). */
const [badgeFilter, setBadgeFilter] = createSignal<string | null>(null);
export { badgeFilter, setBadgeFilter };

export const countsByBadge = (): Record<string, number> => {
  const p = project();
  return p ? badgeCounts(state()?.team, p) : { none: 0 };
};

/** Does the document pass the filter? */
export function passesBadgeFilter(docId: string): boolean {
  const f = badgeFilter();
  if (!f) return true;
  const v = badgesOf(docId);
  return f === "none" ? !v.state : badgeIds(v).includes(f);
}
