import type { AssemblyComponent, AssemblyDocument, ComponentPattern, DatumRef, Matrix4, Scope } from "@solidus-cad/sdk";
import { evaluate } from "@solidus-cad/sdk";
import { mul4, rotationAbout, translation } from "./kinematics.ts";

/**
 * Associative patterns of occurrences: linear, circular, on the points of a sketch, along a curve, mirror.
 * The copies are ordinary occurrences (`AssemblyComponent.pattern`) whose matrix is
 *   M(copy) = T(copy) · M(seed)           (patterns)
 *   M(copy) = S · M(seed) · L            (mirror: S reflection, L local reflection, det(M) stays +1)
 * Pure functions: the application provides the world matrices of the occurrences and the assembly planes.
 */

type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(...a);
const normalize = (a: V3): V3 => scale(a, 1 / (len(a) || 1));

const point = (m: Matrix4, p: V3): V3 => [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as V3;
const dir = (m: Matrix4, d: V3): V3 => [0, 1, 2].map((i) => m[i]! * d[0] + m[4 + i]! * d[1] + m[8 + i]! * d[2]) as V3;

export interface PatternContext {
  /** World matrix of an occurrence path ("occurrence/part/…"). */
  matrix(key: string): Matrix4 | undefined;
  /** World frame of an assembly reference plane. */
  datum(id: string): { origin: V3; normal: V3 } | undefined;
  /** Center of the bounding box of a part, in its own frame (same-part mirror); unknown: its origin is used. */
  center?(partId: string): V3 | undefined;
  /**
   * Center of the bounding box of a sub-assembly occurrence, in its own frame (its internal poses included):
   * mirror of a sub-assembly, about its mid-plane rather than its origin; unknown: its origin is used.
   */
  occurrenceCenter?(c: AssemblyComponent): V3 | undefined;
  scope?: Scope;
}

/** Line or plane of a reference, in world coordinates. */
export interface ResolvedRef {
  kind: "axis" | "plane";
  p: V3;
  /** Axis direction or plane normal (unit). */
  d: V3;
}

const BASE: Record<string, ResolvedRef> = {
  X: { kind: "axis", p: [0, 0, 0], d: [1, 0, 0] },
  Y: { kind: "axis", p: [0, 0, 0], d: [0, 1, 0] },
  Z: { kind: "axis", p: [0, 0, 0], d: [0, 0, 1] },
  XY: { kind: "plane", p: [0, 0, 0], d: [0, 0, 1] },
  XZ: { kind: "plane", p: [0, 0, 0], d: [0, 1, 0] },
  YZ: { kind: "plane", p: [0, 0, 0], d: [1, 0, 0] },
};

/** World line or plane designated by a reference (null: element not found or not usable). */
export function resolvePatternRef(ref: DatumRef | null | undefined, ctx: PatternContext): ResolvedRef | null {
  if (!ref) return null;
  if (ref.kind === "base") return BASE[ref.name] ?? null;
  if (ref.kind === "datum") {
    const f = ctx.datum(ref.id);
    return f ? { kind: "plane", p: f.origin, d: normalize(f.normal) } : null;
  }
  if (ref.kind === "point") return null;
  const m = ref.component ? ctx.matrix(ref.component) : undefined;
  if (ref.component && !m) return null;
  const P = (p: V3) => (m ? point(m, p) : p);
  const D = (d: V3) => normalize(m ? dir(m, d) : d);
  if (ref.kind === "plane") return { kind: "plane", p: P(ref.p), d: D(ref.n) };
  return { kind: "axis", p: P(ref.p), d: D(ref.d) };
}

function num(expr: string | undefined, fallback: number, scope: Scope): number {
  if (expr === undefined || expr.trim() === "") return fallback;
  return evaluate(expr, scope);
}

function countOf(expr: string | undefined, fallback: number, scope: Scope): number {
  const n = Math.round(num(expr, fallback, scope));
  if (!(n >= 1 && n <= 500)) throw new Error("count");
  return n;
}

/** Reflection about the plane (p, n), as a 4×4 matrix (det −1). */
export function reflection(p: V3, n: V3): Matrix4 {
  const [a, b, c] = normalize(n);
  const r: Matrix4 = [1 - 2 * a * a, -2 * a * b, -2 * a * c, 0, -2 * a * b, 1 - 2 * b * b, -2 * b * c, 0, -2 * a * c, -2 * b * c, 1 - 2 * c * c, 0, 0, 0, 0, 1];
  return mul4(translation(...p), mul4(r, translation(-p[0], -p[1], -p[2])));
}

/** Shortest rotation taking unit vector `a` to unit vector `b` (3×3 in a 4×4, about the origin). */
function rotationBetween(a: V3, b: V3): Matrix4 {
  const c = Math.max(-1, Math.min(1, dot(a, b)));
  let axis = cross(a, b);
  if (len(axis) < 1e-9) {
    if (c > 0) return translation(0, 0, 0);
    // Half turn: any axis perpendicular to a.
    axis = Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]);
  }
  return rotationAbout([0, 0, 0], normalize(axis), (Math.acos(c) * 180) / Math.PI);
}

/** Point and tangent at curvilinear abscissa `s` of a polyline. */
function along(pts: V3[], cum: number[], s: number): { p: V3; t: V3 } {
  const total = cum[cum.length - 1]!;
  const x = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < pts.length - 1 && cum[i]! < x) i++;
  const a = pts[i - 1]!;
  const b = pts[i]!;
  const l = cum[i]! - cum[i - 1]!;
  const k = l > 0 ? (x - cum[i - 1]!) / l : 0;
  return { p: add(a, scale(sub(b, a), k)), t: normalize(sub(b, a)) };
}

/**
 * Chains polylines end to end (each piece reversed if needed), from the first one: the pieces that do not
 * touch the chain are ignored. `closed` when the chain comes back to its start.
 */
export function chainPolylines(pieces: V3[][], tol = 1e-4): { polyline: V3[]; closed: boolean } | null {
  const rest = pieces.filter((q) => q.length >= 2).map((q) => [...q]);
  if (!rest.length) return null;
  let chain = rest.shift()!;
  const near = (a: V3, b: V3) => len(sub(a, b)) <= tol;
  for (let grew = true; grew; ) {
    grew = false;
    const head = chain[0]!;
    const tail = chain[chain.length - 1]!;
    if (chain.length > 2 && near(head, tail)) break;
    for (let i = 0; i < rest.length; i++) {
      const q = rest[i]!;
      const a = q[0]!;
      const b = q[q.length - 1]!;
      if (near(a, tail)) chain = [...chain, ...q.slice(1)];
      else if (near(b, tail)) chain = [...chain, ...[...q].reverse().slice(1)];
      else if (near(b, head)) chain = [...q.slice(0, -1), ...chain];
      else if (near(a, head)) chain = [...[...q].reverse().slice(0, -1), ...chain];
      else continue;
      rest.splice(i, 1);
      grew = true;
      break;
    }
  }
  const closed = chain.length > 2 && near(chain[0]!, chain[chain.length - 1]!);
  return { polyline: chain, closed };
}

/** Normal of a plane polyline (Newell), null if it is straight or not plane. */
export function planeNormalOf(pts: V3[], tol = 1e-3): V3 | null {
  if (pts.length < 3) return null;
  let n: V3 = [0, 0, 0];
  const c = scale(pts.reduce((s, p) => add(s, p), [0, 0, 0] as V3), 1 / pts.length);
  for (let i = 0; i < pts.length; i++) {
    const a = sub(pts[i]!, c);
    const b = sub(pts[(i + 1) % pts.length]!, c);
    n = add(n, cross(a, b));
  }
  if (len(n) < 1e-12) return null;
  n = normalize(n);
  const size = Math.max(...pts.map((p) => len(sub(p, c))), 1e-9);
  return pts.every((p) => Math.abs(dot(sub(p, c), n)) <= tol * size) ? n : null;
}

/** Curvilinear abscissa of the point of a polyline closest to `q`. */
export function abscissaOf(pts: V3[], q: V3): number {
  let best = Infinity;
  let at = 0;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const ab = sub(pts[i]!, a);
    const l = len(ab);
    const u = l > 0 ? Math.max(0, Math.min(1, dot(sub(q, a), ab) / (l * l))) : 0;
    const d = len(sub(add(a, scale(ab, u)), q));
    if (d < best) {
      best = d;
      at = acc + u * l;
    }
    acc += l;
  }
  return at;
}

export interface PatternTransforms {
  /** World transforms of the copies, by index − 1 (pattern) or the reflection (mirror: a single element). */
  transforms: Matrix4[];
  /** Error code (i18n key suffix): missing reference, invalid count, curve too short… */
  error?: "ref" | "count" | "sketch" | "edges" | "start" | "tooLong" | "value";
}

/**
 * Transforms of the copies of a pattern (world frame), seed excluded.
 * `seedOrigin`: world origin of the first seed (points pattern, "seed" reference).
 */
export function patternTransforms(p: ComponentPattern, ctx: PatternContext, seedOrigin: V3 = [0, 0, 0]): PatternTransforms {
  const scope = ctx.scope ?? new Map();
  try {
    switch (p.kind) {
      case "linear": {
        const r1 = resolvePatternRef(p.ref, ctx);
        if (!r1) return { transforms: [], error: "ref" };
        const d1 = scale(r1.d, p.reverse ? -1 : 1);
        const n1 = countOf(p.count, 3, scope);
        const s1 = num(p.spacing, 20, scope);
        const r2 = p.ref2 ? resolvePatternRef(p.ref2, ctx) : null;
        if (p.ref2 && !r2) return { transforms: [], error: "ref" };
        const d2 = r2 ? scale(r2.d, p.reverse2 ? -1 : 1) : ([0, 0, 0] as V3);
        const n2 = r2 ? countOf(p.count2, 2, scope) : 1;
        const s2 = r2 ? num(p.spacing2, 20, scope) : 0;
        const out: Matrix4[] = [];
        for (let i = 0; i < n1; i++) {
          for (let j = 0; j < n2; j++) {
            if (i === 0 && j === 0) continue;
            out.push(translation(...add(scale(d1, i * s1), scale(d2, j * s2))));
          }
        }
        return { transforms: out };
      }
      case "circular": {
        const r = resolvePatternRef(p.ref, ctx);
        if (!r) return { transforms: [], error: "ref" };
        const n = countOf(p.count, 6, scope);
        const total = num(p.angle, 360, scope);
        if (!(total > 0 && total <= 360)) return { transforms: [], error: "value" };
        const step = total >= 360 ? total / n : n > 1 ? total / (n - 1) : 0;
        const axis = scale(r.d, p.reverse ? -1 : 1);
        return { transforms: Array.from({ length: n - 1 }, (_, k) => rotationAbout(r.p, axis, step * (k + 1))) };
      }
      case "points": {
        const res = p.resolved?.points;
        const m = p.sketch ? ctx.matrix(p.sketch.component) : undefined;
        if (!p.sketch || !m || !res?.length) return { transforms: [], error: "sketch" };
        const pts = res.map((q) => point(m, q));
        const ref = p.reference ?? "seed";
        const base = ref === "first" ? pts[0]! : ref === "origin" ? point(m, p.resolved?.origin ?? [0, 0, 0]) : seedOrigin;
        const list = ref === "first" ? pts.slice(1) : pts;
        return { transforms: list.filter((q) => len(sub(q, base)) > 1e-6).map((q) => translation(...sub(q, base))) };
      }
      case "curve": {
        const byEdges = p.path === "edges";
        const res = p.resolved?.polyline;
        const src = byEdges ? p.edges?.component : p.sketch?.component;
        const m = src ? ctx.matrix(src) : undefined;
        if (!src || !m || !res || res.length < 2) return { transforms: [], error: byEdges ? "edges" : "sketch" };
        let pts = res.map((q) => point(m, q));
        if (p.reverse) pts = [...pts].reverse();
        const cum = [0];
        for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + len(sub(pts[i]!, pts[i - 1]!)));
        const total = cum[cum.length - 1]!;
        if (total < 1e-6) return { transforms: [], error: byEdges ? "edges" : "sketch" };
        const n = countOf(p.count, 4, scope);
        if (n < 2) return { transforms: [] };
        const closed = !!p.resolved?.closed || len(sub(pts[0]!, pts[pts.length - 1]!)) < 1e-6;
        // Start point: projected on the path; the copies go from there in the path direction.
        const sm = p.start ? ctx.matrix(p.start.component) : undefined;
        if (p.start && !sm) return { transforms: [], error: "start" };
        const s0 = p.start && sm ? abscissaOf(pts, point(sm, p.start.p)) : 0;
        const room = closed ? total : total - s0;
        if (!closed && room < 1e-6) return { transforms: [], error: "tooLong" };
        let step: number;
        if (p.spacingMode === "pitch") {
          step = num(p.spacing, 20, scope);
          if (!(step > 0)) return { transforms: [], error: "value" };
          if (step * (n - 1) > room + 1e-6) return { transforms: [], error: "tooLong" };
        } else step = closed ? total / n : room / (n - 1);
        const at = (s: number) => along(pts, cum, closed ? ((s % total) + total) % total : s);
        const start = at(s0);
        const pn = p.resolved?.planeNormal;
        const normal = pn ? normalize(dir(m, pn)) : null;
        const out: Matrix4[] = [];
        for (let k = 1; k < n; k++) {
          const q = at(s0 + k * step);
          if (p.orientation !== "tangent") {
            out.push(translation(...sub(q.p, start.p)));
            continue;
          }
          let R: Matrix4;
          if (normal) {
            // Plane curve: turn about its normal (also for a half turn).
            const ang = Math.atan2(dot(cross(start.t, q.t), normal), dot(start.t, q.t));
            R = rotationAbout([0, 0, 0], normal, (ang * 180) / Math.PI);
          } else R = rotationBetween(start.t, q.t);
          out.push(mul4(translation(...q.p), mul4(R, translation(-start.p[0], -start.p[1], -start.p[2]))));
        }
        return { transforms: out };
      }
      case "mirror": {
        const r = resolvePatternRef(p.ref, ctx);
        if (!r || r.kind !== "plane") return { transforms: [], error: "ref" };
        const off = num(p.offset, 0, scope);
        return { transforms: [reflection(add(r.p, scale(r.d, off)), r.d)] };
      }
    }
  } catch (e) {
    return { transforms: [], error: (e as Error).message === "count" ? "count" : "value" };
  }
  return { transforms: [] };
}

/** Local reflection of the axis `k` (0: x, 1: y, 2: z) of the part frame, about the local plane at `c` on that axis. */
function localReflection(k: number, c = 0): Matrix4 {
  const m = translation(0, 0, 0);
  m[k * 5] = -1;
  m[12 + k] = 2 * c;
  return m;
}

/**
 * Matrix of a mirrored copy (det +1): S · M · L.
 * Same part: L reflects the local axis most aligned with the plane normal, about the mid-plane of the part's
 * bounding box (`center`, in the part frame; its origin if unknown): exact for a part symmetric about that plane
 * (block, screw, bearing…), whatever its origin. Opposite hand: the mirrored part is the YZ reflection of the
 * original, L = Lx.
 */
export function mirroredMatrix(S: Matrix4, seed: Matrix4, normal: V3, opposite: boolean, center?: V3): Matrix4 {
  let k = 0;
  if (!opposite) {
    const al = [0, 1, 2].map((i) => Math.abs(dot(normalize([seed[i * 4]!, seed[i * 4 + 1]!, seed[i * 4 + 2]!]), normal)));
    k = al.indexOf(Math.max(...al));
  }
  return mul4(S, mul4(seed, localReflection(k, opposite ? 0 : (center?.[k] ?? 0))));
}

/** Copy expected by a pattern. */
export interface PatternCopy {
  id: string;
  pattern: string;
  seed: string;
  index: number;
  matrix: Matrix4;
  /** Part shown (mirrored part for an opposite-hand mirror). */
  partId: string;
}

/** Stable identifier of a copy. */
export const patternCopyId = (pattern: string, seed: string, index: number) => `${pattern}~${seed}~${index}`;

/** True if this occurrence can be repeated (top level, not itself a copy, not a skeleton). */
export const isPatternSeed = (c: AssemblyComponent | undefined): boolean => !!c && !c.pattern && !c.skeleton;

/** Copies expected by all the active patterns of an assembly, and the error of each pattern. */
export function expectedCopies(a: AssemblyDocument, ctx: PatternContext): { copies: PatternCopy[]; errors: Record<string, string> } {
  const copies: PatternCopy[] = [];
  const errors: Record<string, string> = {};
  const byId = new Map(a.components.map((c) => [c.id, c]));
  for (const p of a.patterns ?? []) {
    if (p.suppressed) continue;
    const seeds = p.seeds.map((id) => byId.get(id)).filter(isPatternSeed) as AssemblyComponent[];
    if (!seeds.length) {
      errors[p.id] = "seeds";
      continue;
    }
    const seedMatrix = (s: AssemblyComponent) => ctx.matrix(s.id) ?? s.matrix;
    const m0 = seedMatrix(seeds[0]!);
    const r = patternTransforms(p, ctx, [m0[12]!, m0[13]!, m0[14]!]);
    if (r.error) errors[p.id] = r.error;
    const skip = new Set(p.skip ?? []);
    const mirror = p.kind === "mirror" ? resolvePatternRef(p.ref, ctx) : null;
    for (const s of seeds) {
      const M = seedMatrix(s);
      r.transforms.forEach((T, k) => {
        const index = k + 1;
        if (skip.has(index)) return;
        let matrix: Matrix4;
        let partId = s.partId;
        if (p.kind === "mirror") {
          const mirrored = p.hand === "opposite" && !s.assemblyId ? p.mirroredParts?.[s.partId] : undefined;
          if (mirrored) partId = mirrored;
          const center = mirrored ? undefined : s.assemblyId ? ctx.occurrenceCenter?.(s) : ctx.center?.(s.partId);
          matrix = mirroredMatrix(T, M, mirror!.d, !!mirrored, center);
        } else matrix = mul4(T, M);
        copies.push({ id: patternCopyId(p.id, s.id, index), pattern: p.id, seed: s.id, index, matrix, partId });
      });
    }
  }
  return { copies, errors };
}

/**
 * Brings the copies of the assembly in line with its patterns (mutates `a`): creates the missing copies,
 * updates the position and the part of the others, removes those no longer expected (and their constraints).
 * Returns the identifiers of the copies created, moved or removed.
 */
export function syncPatternCopies(a: AssemblyDocument, ctx: PatternContext): { changed: string[]; errors: Record<string, string> } {
  const { copies, errors } = expectedCopies(a, ctx);
  const want = new Map(copies.map((c) => [c.id, c]));
  const byId = new Map(a.components.map((c) => [c.id, c]));
  const changed: string[] = [];
  const removed = new Set(a.components.filter((c) => c.pattern && !want.has(c.id)).map((c) => c.id));
  if (removed.size) {
    a.components = a.components.filter((c) => !removed.has(c.id));
    a.mates = a.mates.filter((m) => !removed.has(m.a.component.split("/")[0]!) && !removed.has(m.b.component.split("/")[0]!));
    changed.push(...removed);
  }
  for (const w of copies) {
    const seed = byId.get(w.seed)!;
    const cur = byId.get(w.id);
    if (!cur) {
      const c: AssemblyComponent = {
        id: w.id,
        name: `${seed.name} (${w.index + 1})`,
        partId: w.partId,
        matrix: w.matrix,
        pattern: { id: w.pattern, seed: w.seed, index: w.index },
      };
      if (seed.assemblyId) c.assemblyId = seed.assemblyId;
      if (seed.flexible) c.flexible = true;
      if (seed.flex) c.flex = JSON.parse(JSON.stringify(seed.flex)) as Record<string, Matrix4>;
      // After the seed and the copies of lower index of the same pattern (tree, BOM order).
      const at = a.components.findIndex((x) => x.id === w.seed);
      const last = a.components.reduce((k, x, i) => (x.pattern?.id === w.pattern && x.pattern.seed === w.seed && x.pattern.index < w.index ? i : k), at);
      a.components.splice(last + 1, 0, c);
      byId.set(c.id, c);
      changed.push(c.id);
      continue;
    }
    const moved = cur.matrix.some((v, i) => Math.abs(v - w.matrix[i]!) > 1e-9);
    if (moved) cur.matrix = w.matrix;
    if (cur.partId !== w.partId) cur.partId = w.partId;
    if ((cur.assemblyId ?? "") !== (seed.assemblyId ?? "")) {
      if (seed.assemblyId) cur.assemblyId = seed.assemblyId;
      else delete cur.assemblyId;
    }
    if (seed.flex && JSON.stringify(cur.flex) !== JSON.stringify(seed.flex)) cur.flex = JSON.parse(JSON.stringify(seed.flex)) as Record<string, Matrix4>;
    if (moved) changed.push(cur.id);
  }
  return { changed, errors };
}
