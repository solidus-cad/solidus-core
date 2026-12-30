// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { reservationInfo } from "./reservations.ts";
import type { ProjectDocument, Reservations, Version } from "./types.ts";

/**
 * « Who works on what »: the reservations of a project grouped by person, with a stable color per person (same color in
 * the 3D view, the avatars, the Architecture view and the Members view). Pure: computed again only when the reservations,
 * the members or the versions change.
 */

/** Hue of a name alone (0–359): what a person gets when nobody else of the project shares it. */
export const nameHue = (name: string): number => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/** Well separated hues (blue, orange, green, purple, red, teal, gold, pink, olive, indigo, brown, cyan). */
export const PERSON_HUES = [212, 28, 135, 275, 355, 175, 45, 320, 80, 245, 15, 190] as const;

/**
 * Hue of each person: each name gets the slot of its hash in `PERSON_HUES`; two names of the project on the same slot
 * are told apart, in alphabetical order, the later one taking the next free slot. Stable: same names, same hues, on every
 * machine, whatever the order given. Past 12 people slots are shared again.
 */
export function assignHues(names: Iterable<string>): Map<string, number> {
  const sorted = [...new Set(names)].filter(Boolean).sort();
  const n = PERSON_HUES.length;
  const used = new Set<number>();
  const out = new Map<string, number>();
  for (const name of sorted) {
    let slot = nameHue(name) % n;
    if (used.size < n) while (used.has(slot)) slot = (slot + 1) % n;
    used.add(slot);
    out.set(name, PERSON_HUES[slot]!);
  }
  return out;
}

/** CSS color of a person (avatars, legend, tint): `dormant`: greyed version of it. */
export const hueColor = (hue: number, dormant = false): string => (dormant ? `hsl(${hue} 18% 62%)` : `hsl(${hue} 62% 48%)`);

/** Same color as `hueColor`, in hexadecimal (the 3D view wants #rrggbb). */
export function hueHex(hue: number, dormant = false): string {
  const s = dormant ? 0.18 : 0.62;
  const l = dormant ? 0.62 : 0.48;
  const a = s * Math.min(l, 1 - l);
  const f = (k: number) => {
    const x = (k + hue / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(x - 3, 9 - x, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Document taken by someone. */
export interface WhoDoc {
  docId: string;
  name: string;
  path: string;
  message: string;
  since: string;
  sinceDays: number;
  dormant: boolean;
  due?: string;
}

/** A person and what they took: active first, then asleep, by name. */
export interface WhoPerson {
  name: string;
  hue: number;
  me: boolean;
  docs: WhoDoc[];
  active: number;
  dormant: number;
}

export interface WhoWorks {
  people: WhoPerson[];
  /** Documents nobody took (or whose reservation is gone). */
  free: ProjectDocument[];
  /** Holder of each taken document. */
  byDoc: Map<string, { by: string; hue: number; dormant: boolean; message: string; sinceDays: number }>;
}

/**
 * Who works on what, at `now`: `members` (names) are listed even without anything taken; a holder who is not (or no
 * longer) a member is listed too. People with something active first, then by name; you (`me`) first among equals.
 */
export function whoWorksOnWhat(input: {
  documents: readonly ProjectDocument[];
  reservations: Reservations;
  versions: readonly Version[];
  members: readonly string[];
  now: string;
  days: number;
  me: string;
}): WhoWorks {
  const docs = new Map(input.documents.map((d) => [d.id, d]));
  const versionsOf = new Map<string, Version[]>();
  for (const v of input.versions) {
    const l = versionsOf.get(v.docId);
    if (l) l.push(v);
    else versionsOf.set(v.docId, [v]);
  }
  const taken = input.reservations.list.filter((r) => docs.has(r.docId));
  const hues = assignHues([...input.members, ...taken.map((r) => r.by)]);
  const people = new Map<string, WhoPerson>();
  const person = (name: string) => {
    let p = people.get(name);
    if (!p) people.set(name, (p = { name, hue: hues.get(name) ?? nameHue(name), me: name === input.me, docs: [], active: 0, dormant: 0 }));
    return p;
  };
  for (const m of input.members) if (m) person(m);
  const byDoc: WhoWorks["byDoc"] = new Map();
  for (const r of taken) {
    const d = docs.get(r.docId)!;
    const info = reservationInfo(r, versionsOf.get(r.docId) ?? [], input.now, input.days);
    const dormant = info.state === "dormant";
    const p = person(r.by);
    p.docs.push({ docId: d.id, name: d.name, path: d.path, message: r.message, since: r.since, sinceDays: info.sinceDays, dormant, ...(r.due ? { due: r.due } : {}) });
    if (dormant) p.dormant++;
    else p.active++;
    byDoc.set(d.id, { by: r.by, hue: p.hue, dormant, message: r.message, sinceDays: info.sinceDays });
  }
  for (const p of people.values()) p.docs.sort((a, b) => Number(a.dormant) - Number(b.dormant) || a.name.localeCompare(b.name));
  const list = [...people.values()].sort((a, b) => Number(b.active > 0) - Number(a.active > 0) || Number(b.me) - Number(a.me) || a.name.localeCompare(b.name));
  const free = input.documents.filter((d) => !byDoc.has(d.id));
  return { people: list, free, byDoc };
}
