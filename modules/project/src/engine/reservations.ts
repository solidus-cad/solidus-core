// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { isManager } from "./project.ts";
import { PROJECT_FORMAT, ProjectError, type Actor, type Project, type Reservation, type Reservations, type Version } from "./types.ts";

/**
 * Reservations ("I am taking care of this part"): a message, an optional due date, visible everywhere, blocking
 * nothing. Without a new version from its author for `reservationDays` days, a reservation falls asleep and the
 * document is free again; its author or the owner of the project can release it at any time.
 */

const DAY = 86_400_000;

export const emptyReservations = (): Reservations => ({ format: PROJECT_FORMAT, list: [] });

export function readReservations(raw: unknown): Reservations {
  const r = raw as Partial<Reservations> | null;
  if (!r || !Array.isArray(r.list)) throw new ProjectError("bad-format", "reservations.json");
  return { format: r.format ?? PROJECT_FORMAT, list: r.list };
}

/** Whole days between two ISO dates (≥ 0). */
export const daysBetween = (from: string, to: string): number => Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / DAY));

export type ReservationState = "active" | "dormant";

export interface ReservationInfo {
  reservation: Reservation;
  state: ReservationState;
  /** Last sign of work: the reservation itself, or the last version its author published since. */
  lastActivity: string;
  /** Days since the reservation was taken. */
  sinceDays: number;
  /** Days without activity. */
  idleDays: number;
  /** Active, one day or less before falling asleep: time to remind its author. */
  reminder: boolean;
}

/**
 * State of a reservation at `now`: `versions` are the versions of the document (any branch); those of its author
 * after the reservation count as activity.
 */
export function reservationInfo(r: Reservation, versions: readonly Version[], now: string, days: number): ReservationInfo {
  let last = r.since;
  for (const v of versions) if (v.docId === r.docId && v.author === r.by && v.at > last) last = v.at;
  const idleDays = daysBetween(last, now);
  const state: ReservationState = idleDays >= days ? "dormant" : "active";
  return { reservation: r, state, lastActivity: last, sinceDays: daysBetween(r.since, now), idleDays, reminder: state === "active" && idleDays >= days - 1 };
}

export const reservationOf = (res: Reservations, docId: string): Reservation | undefined => res.list.find((r) => r.docId === docId);

export type DocState = "free" | "reserved" | "dormant";

/** State of a document: free, reserved (active reservation) or asleep (reservation past its expiry, document free). */
export function docState(res: Reservations, docId: string, versions: readonly Version[], now: string, days: number): { state: DocState; info?: ReservationInfo } {
  const r = reservationOf(res, docId);
  if (!r) return { state: "free" };
  const info = reservationInfo(r, versions, now, days);
  return { state: info.state === "active" ? "reserved" : "dormant", info };
}

/**
 * Reserves a document. Refused ("reserved") while someone else holds an active reservation: the interface then offers
 * to fork. An asleep reservation of someone else is replaced; one's own is updated (message, due date).
 */
export function reserve(
  res: Reservations,
  input: { docId: string; message: string; due?: string; task?: string },
  actor: Actor,
  ctx: { versions: readonly Version[]; days: number },
): Reservations {
  const cur = reservationOf(res, input.docId);
  if (cur && cur.by !== actor.user && reservationInfo(cur, ctx.versions, actor.now, ctx.days).state === "active") throw new ProjectError("reserved", cur.by);
  const r: Reservation = {
    docId: input.docId,
    by: actor.user,
    message: input.message.trim(),
    since: cur && cur.by === actor.user ? cur.since : actor.now,
    ...(input.due ? { due: input.due } : {}),
    ...(input.task ? { task: input.task } : {}),
  };
  return { ...res, list: [...res.list.filter((x) => x.docId !== input.docId), r] };
}

/** Releases a reservation: by its author, by an owner of the project, or by anyone once it is asleep. */
export function releaseReservation(res: Reservations, docId: string, actor: Actor, ctx: { project: Project; versions: readonly Version[] }): Reservations {
  const cur = reservationOf(res, docId);
  if (!cur) throw new ProjectError("not-reserved", docId);
  const asleep = reservationInfo(cur, ctx.versions, actor.now, ctx.project.settings.reservationDays).state === "dormant";
  if (cur.by !== actor.user && !isManager(ctx.project, actor.user) && !asleep) throw new ProjectError("forbidden", docId);
  return { ...res, list: res.list.filter((x) => x.docId !== docId) };
}

// --- One file per document (git) -----------------------------------------------------------------------------------------

/**
 * Reservation of one document, in its own file (`.cadycam/reservations/<docId>.json`): taking a part is a change to
 * that file only, so in a git project two people who take two parts never conflict, and two who take the same one do
 * (a push refused, a conflict at the pull: someone else took it first). `reservation: null`: the document is free.
 */
export interface ReservationSlot {
  format: number;
  docId: string;
  reservation: Reservation | null;
}

export function readReservationSlot(raw: unknown, docId: string): ReservationSlot {
  const r = raw as Partial<ReservationSlot> | null;
  if (!r || typeof r !== "object" || r.docId !== docId || (r.reservation !== null && (typeof r.reservation !== "object" || r.reservation?.docId !== docId))) throw new ProjectError("bad-format", `reservations/${docId}.json`);
  return { format: r.format ?? PROJECT_FORMAT, docId, reservation: r.reservation ?? null };
}

/** Reservations of the project: the file of each document wins over the older single file (`legacy`, still read). */
export function mergeReservations(legacy: Reservations | null, slots: readonly ReservationSlot[]): Reservations {
  const own = new Map(slots.map((s) => [s.docId, s.reservation]));
  const list = [...(legacy?.list ?? []).filter((r) => !own.has(r.docId)), ...slots.flatMap((s) => (s.reservation ? [s.reservation] : []))];
  return { format: PROJECT_FORMAT, list };
}

/** Files to write after a change: the slot of each document whose reservation changed between `before` and `after`. */
export function changedSlots(before: Reservations, after: Reservations): ReservationSlot[] {
  const key = (r: Reservation | undefined) => (r ? JSON.stringify([r.by, r.message, r.since, r.due ?? "", r.task ?? ""]) : "");
  const ids = new Set([...before.list, ...after.list].map((r) => r.docId));
  return [...ids]
    .filter((id) => key(reservationOf(before, id)) !== key(reservationOf(after, id)))
    .sort()
    .map((docId) => ({ format: PROJECT_FORMAT, docId, reservation: reservationOf(after, docId) ?? null }));
}
