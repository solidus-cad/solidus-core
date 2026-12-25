import { CLEARANCE, ISO_4032, ISO_7089, lengthsOf, PITCH, SIZES, TAP_DRILL, type ScrewStandard, type Size } from "./standards.ts";

/**
 * Analysis of a bolted joint along one hole axis.
 *
 * The caller lists the bores (inner cylindrical faces) of all occurrences that share the axis, as intervals of the
 * axial coordinate t (mm along the axis). The analysis finds the size of the screw, whether the joint is bolted
 * through (nut) or screwed into a tapped hole, the clamped length (grip) and the side of the head.
 */

export interface Bore {
  /** Occurrence that carries the bore. */
  occ: string;
  /** Face index in the mesh of the occurrence's part (designation of the constraint). */
  face: number;
  /** Radius (mm). */
  r: number;
  /** Axial extent: t0 < t1. */
  t0: number;
  t1: number;
}

export type JointKind = "through" | "tapped";

export interface Joint {
  d: Size;
  kind: JointKind;
  /** Insertion direction along t: +1 = head at the low end, screw going toward +t. */
  dir: 1 | -1;
  /** Bearing plane of the head (outer face of the first clamped part, or bottom of its counterbore). */
  seat: number;
  /** Far face of the clamped stack (nut side, or entry of the tapped hole). */
  end: number;
  /** Clamped length (mm). */
  grip: number;
  counterbore: boolean;
  /** Tapped hole: usable thread length (mm). */
  threadLength?: number;
  /** Bore under the head and bore at the far end (nut side or tapped hole): references of the constraints. */
  headBore: Bore;
  farBore: Bore;
  /** Occurrences clamped, in insertion order (tapped part last). */
  parts: string[];
}

export class JointError extends Error {}

/** Diameter tolerance of the size recognition (mm): the kernel meshes holes on their exact cylinder. */
const TOL = 0.03;
/** Axial gap still considered as contact between two stacked parts (mm). */
const CONTACT = 0.05;

const near = (a: number, b: number) => Math.abs(a - b) <= TOL;

/** Sizes whose clearance hole (any ISO 273 series) has this diameter. */
export const clearanceSizes = (D: number): Size[] =>
  // Medium series first, then fine, then coarse (Ø21: M20 fine rather than M18 coarse).
  [1, 0, 2].flatMap((s) => SIZES.filter((d) => near(CLEARANCE[d][s]!, D))).filter((d, i, all) => all.indexOf(d) === i);
/** Sizes whose tap drill has this diameter. */
export const tapSizes = (D: number): Size[] => SIZES.filter((d) => near(TAP_DRILL[d], D));

/** Bores of one occurrence split by the kernel (seam, several faces) merged when they touch, with the same radius. */
export function mergeBores(bores: Bore[]): Bore[] {
  const sorted = [...bores].sort((a, b) => a.t0 - b.t0);
  const out: Bore[] = [];
  for (const b of sorted) {
    const prev = out.find((o) => o.occ === b.occ && Math.abs(o.r - b.r) <= TOL / 2 && b.t0 <= o.t1 + CONTACT && b.t1 >= o.t0 - CONTACT);
    if (prev) {
      prev.t0 = Math.min(prev.t0, b.t0);
      prev.t1 = Math.max(prev.t1, b.t1);
    } else out.push({ ...b });
  }
  return out.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
}

/** Bore that a screw of size d passes through (clearance hole, larger bore of a spacer or counterbore). */
const passes = (b: Bore, d: Size) => 2 * b.r >= CLEARANCE[d][0] - TOL && 2 * b.r <= 3 * d;
const tapped = (b: Bore, d: Size) => near(2 * b.r, TAP_DRILL[d]);

/** Neighbour of `b` in contact on the given side (smallest gap), among `list`. */
function neighbour(list: Bore[], b: Bore, side: 1 | -1, accept: (x: Bore) => boolean): Bore | undefined {
  let best: Bore | undefined;
  let gap = Infinity;
  for (const x of list) {
    if (x === b || !accept(x)) continue;
    const g = side > 0 ? x.t0 - b.t1 : b.t0 - x.t1;
    if (g >= -CONTACT && g <= CONTACT && Math.abs(g) < gap) {
      gap = Math.abs(g);
      best = x;
    }
  }
  return best;
}

/** Contiguous chain of bores the screw passes through, from `start` going toward `side`. */
function chain(list: Bore[], start: Bore, side: 1 | -1, d: Size): Bore[] {
  const out: Bore[] = [];
  let cur = start;
  for (let n = 0; n < list.length; n++) {
    const next = neighbour(list, cur, side, (x) => passes(x, d) && !out.includes(x));
    if (!next) break;
    out.push(next);
    cur = next;
  }
  return out;
}

/**
 * Joint through the picked bore. `headAt`: preferred side of the head for a through bolt (the one facing the
 * viewer), "min" (low t) or "max"; a tapped hole fixes it.
 */
export function analyzeJoint(input: Bore[], picked: Bore, headAt: "min" | "max" = "min", size?: Size): Joint {
  const list = mergeBores(input);
  const pick = list.find((b) => b.occ === picked.occ && b.t0 <= (picked.t0 + picked.t1) / 2 + CONTACT && b.t1 >= (picked.t0 + picked.t1) / 2 - CONTACT && Math.abs(b.r - picked.r) <= TOL) ?? picked;
  const D = 2 * pick.r;
  const sizes: { d: Size; tap: boolean }[] = [
    ...clearanceSizes(D).map((d) => ({ d, tap: false })),
    ...tapSizes(D).map((d) => ({ d, tap: true })),
    ...(size ? [{ d: size, tap: near(TAP_DRILL[size], D) }] : []),
  ].filter((s) => !size || s.d === size);
  if (!sizes.length) throw new JointError(`Ø${round(D)}`);
  let fallback: Joint | null = null;
  for (const s of sizes) {
    const j = s.tap ? fromTapped(list, pick, s.d, headAt) : fromClearance(list, pick, s.d, headAt);
    if (!j) continue;
    if (j.kind === "tapped" || s.tap) return j;
    fallback ??= j;
  }
  if (fallback) return fallback;
  throw new JointError(`Ø${round(D)}`);
}

function fromClearance(list: Bore[], pick: Bore, d: Size, headAt: "min" | "max"): Joint | null {
  if (!passes(pick, d)) return null;
  const lo = chain(list, pick, -1, d).reverse();
  const hi = chain(list, pick, 1, d);
  const stack = [...lo, pick, ...hi];
  const first = stack[0]!;
  const last = stack[stack.length - 1]!;
  const tapLo = neighbour(list, first, -1, (x) => tapped(x, d));
  const tapHi = neighbour(list, last, 1, (x) => tapped(x, d));
  // Tapped hole on one side: the head goes on the other one.
  if (tapHi && (!tapLo || headAt === "min")) return build(stack, 1, d, tapHi);
  if (tapLo) return build([...stack].reverse(), -1, d, tapLo);
  return build(headAt === "min" ? stack : [...stack].reverse(), headAt === "min" ? 1 : -1, d);
}

function fromTapped(list: Bore[], pick: Bore, d: Size, headAt: "min" | "max"): Joint | null {
  if (!tapped(pick, d)) return null;
  const below = chain(list, pick, -1, d);
  const above = chain(list, pick, 1, d);
  if (!below.length && !above.length) return null;
  // Head on the side of the clearance holes (the one facing the viewer when both have some).
  const useBelow = below.length > 0 && (!above.length || headAt === "min");
  return useBelow ? build([...below].reverse(), 1, d, pick) : build([...above].reverse(), -1, d, pick);
}

/** `stack`: bores in insertion order; `dir`: insertion direction along t. */
function build(stack: Bore[], dir: 1 | -1, d: Size, thread?: Bore): Joint {
  const entry = (b: Bore) => (dir > 0 ? b.t0 : b.t1);
  const exit = (b: Bore) => (dir > 0 ? b.t1 : b.t0);
  // Counterbore: a bore wider than the coarse clearance hole followed by the clearance hole of the same part.
  let k = 0;
  while (k < stack.length - 1 && 2 * stack[k]!.r > CLEARANCE[d][2] + TOL && stack[k + 1]!.occ === stack[k]!.occ && 2 * stack[k + 1]!.r < 2 * stack[k]!.r) k++;
  const clamp = stack.slice(k);
  const head = clamp[0]!;
  const lastClamp = clamp[clamp.length - 1]!;
  const seat = entry(head);
  const end = thread ? entry(thread) : exit(lastClamp);
  const parts = [...new Set([...stack.map((b) => b.occ), ...(thread ? [thread.occ] : [])])];
  return {
    d,
    kind: thread ? "tapped" : "through",
    dir,
    seat,
    end,
    grip: Math.abs(end - seat),
    counterbore: k > 0,
    ...(thread ? { threadLength: thread.t1 - thread.t0 } : {}),
    headBore: head,
    farBore: thread ?? lastClamp,
    parts,
  };
}

// --- Length of the screw ---------------------------------------------------------------------

export interface LengthOptions {
  standard: ScrewStandard;
  washerHead: boolean;
  /** Through bolt: washer under the nut. */
  washerNut: boolean;
  /** Tapped hole: aimed thread engagement, in diameters (1 for steel, 1.5 to 2 for cast iron or aluminium). */
  engagement: number;
}

export interface LengthChoice {
  /** Nominal length (mm). */
  length: number;
  /** Lowest acceptable length before rounding (mm). */
  required: number;
  /** Through bolt: protrusion beyond the nut; tapped hole: actual thread engagement (mm). */
  protrusion?: number;
  engagement?: number;
  /** Warnings (keys of the module texts): "short" (minimum not reached), "long" (no standard length short enough). */
  warnings: ("short" | "long" | "range")[];
}

export const washerThickness = (d: Size): number => ISO_7089[d][2];
export const nutHeight = (d: Size): number => ISO_4032[d][1];

/**
 * Normalized length:
 * - through bolt: grip + washers + nut height + protrusion of 2 pitches, rounded up to the standard series;
 * - tapped hole: grip + washer + aimed engagement (rounded up), but never longer than the threaded length
 *   (the screw does not bottom); at least one diameter of engagement.
 */
export function chooseLength(j: Joint, o: LengthOptions): LengthChoice {
  const series = lengthsOf(o.standard, j.d);
  const wh = o.washerHead ? washerThickness(j.d) : 0;
  const P = PITCH[j.d];
  if (j.kind === "through") {
    const wn = o.washerNut ? washerThickness(j.d) : 0;
    const required = j.grip + wh + wn + nutHeight(j.d) + 2 * P;
    const length = series.find((l) => l >= required - 1e-6);
    if (length === undefined) return { length: series[series.length - 1]!, required, protrusion: series[series.length - 1]! - (required - 2 * P), warnings: ["range"] };
    return { length, required, protrusion: length - (required - 2 * P), warnings: [] };
  }
  const base = j.grip + wh;
  const min = base + j.d;
  const target = base + Math.max(1, o.engagement) * j.d;
  const max = base + (j.threadLength ?? Infinity);
  const up = series.find((l) => l >= target - 1e-6);
  let length: number;
  const warnings: LengthChoice["warnings"] = [];
  if (up !== undefined && up <= max + 1e-6) length = up;
  else {
    const fit = [...series].reverse().find((l) => l <= max + 1e-6);
    if (fit === undefined) {
      length = series[0]!;
      warnings.push("long");
    } else length = fit;
    if (up === undefined && fit === series[series.length - 1]) warnings.push("range");
  }
  if (length < min - 1e-6) warnings.push("short");
  return { length, required: min, engagement: length - base, warnings };
}

const round = (v: number) => Math.round(v * 100) / 100;
