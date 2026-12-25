import { SKETCH_AXIS_H, SKETCH_AXIS_V, SKETCH_ORIGIN, type Scope, type SketchData, type SkBSpline, type SkGeometry } from "@solidus-cad/sdk";
import { evaluate, flatten } from "./bspline.ts";
import type { SketchSolver, SolveResult } from "./solver.ts";

/**
 * Constraint diagnosis: says WHY a sketch is over-constrained, and which elements can still move.
 *
 * The solver (PlaneGCS) only reports that the system is over-constrained, with a broad list of constraints. Here:
 * 1. A consistent state G* is found: the sketch solves as is, or the constraints that make it fail are set aside one by
 *    one (the first one, in creation order, whose addition breaks the solve: dichotomy on the prefixes).
 * 2. At G*, the Jacobian of the equations (numerical differences, one equation set per solver primitive) is reduced row
 *    by row in creation order (elimination with pivoting, rows normalized). A row that reduces to zero depends on the
 *    earlier ones: the combination that expresses it (fundamental circuit) is the minimal set of constraints that
 *    over-determine the same thing. Redundant if the row is satisfied at G* (it agrees), conflicting if it was set aside.
 * 3. The null space of the independent rows gives, for each point, its remaining degrees of freedom (0, 1 with a
 *    direction, 2) and the circles whose radius is free.
 *
 * Run on demand or when the solve fails, never during a drag.
 */

export interface DiagnosisGroup {
  /** conflicting: the constraints contradict each other; redundant: they agree but one is in excess. */
  kind: "conflicting" | "redundant";
  /** Constraints and dimensions (identifiers) of the minimal set, in creation order; `extra` is one of them. */
  items: string[];
  /** The constraint or dimension in excess: the last added of the set. */
  extra: string;
}

export interface FreePoint {
  id: string;
  /** Remaining degrees of freedom of the point: 1 (slides along `dir`) or 2 (moves freely). */
  dof: 1 | 2;
  dir?: { x: number; y: number };
}

export interface SketchDiagnosis {
  /** The sketch, with all its constraints, solves. */
  ok: boolean;
  /** Remaining degrees of freedom of the consistent state (constraints in conflict set aside). */
  dof: number;
  groups: DiagnosisGroup[];
  /** Constraints that cannot be satisfied with the others, without a minimal set found (rare, non-linear case). */
  unsatisfiable: string[];
  freePoints: FreePoint[];
  /** Circles whose radius is not set. */
  freeRadii: string[];
  /** Solver primitives the diagnosis does not model (ignored). */
  unsupported: string[];
  /** Computation time (ms). */
  ms: number;
}

export interface DiagnoseOptions {
  scope?: Scope;
  /** Result of the solve of the whole sketch, when already known (saves a solve, the slowest when it fails). */
  solved?: SolveResult;
  /** Maximum number of conflicting constraints looked for (each costs a few solves). */
  maxConflicts?: number;
}

type Dict = Record<string, unknown>;

/** Diagnoses the constraints of a sketch. */
export function diagnoseSketch(solver: SketchSolver, sketch: SketchData, opts: DiagnoseOptions = {}): SketchDiagnosis {
  const t0 = performance.now();
  const scope = opts.scope;
  // User items in creation order: constraints, then driving dimensions (a dimension is usually the last added).
  const items = [...sketch.constraints.map((c) => c.id), ...sketch.dimensions.filter((d) => d.driving).map((d) => d.id)];
  const subset = (drop: Set<string>): SketchData =>
    drop.size === 0
      ? sketch
      : { ...sketch, constraints: sketch.constraints.filter((c) => !drop.has(c.id)), dimensions: sketch.dimensions.filter((d) => !drop.has(d.id)) };
  const solves = (drop: Set<string>) => solver.solve(subset(drop), { scope });

  // 1. Consistent state: conflicting constraints set aside. The search first runs on the items linked (through shared
  // elements) to those the solver points at: the rest of the sketch does not change the result and slows each solve.
  const first = opts.solved ?? solves(new Set());
  const removed = new Set<string>();
  let state = first;
  const maxConflicts = opts.maxConflicts ?? 12;
  const search = (scopeItems: string[]) => {
    const outside = items.filter((id) => !scopeItems.includes(id));
    const fails = (drop: string[]) => !solves(new Set([...outside, ...removed, ...drop])).ok;
    while (removed.size < maxConflicts && fails([])) {
      // Smallest k such that scopeItems[0..k] (minus those set aside) does not solve.
      if (fails(scopeItems)) return false; // fails without any of these items: nothing to set aside here
      let lo = 0;
      let hi = scopeItems.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (fails(scopeItems.slice(mid + 1))) hi = mid;
        else lo = mid + 1;
      }
      if (removed.has(scopeItems[lo]!)) return false;
      removed.add(scopeItems[lo]!);
    }
    return true;
  };
  if (!first.ok) {
    const pointed = first.conflicting.filter((id) => items.includes(id));
    if (pointed.length) search(linkedItems(sketch, items, pointed));
    state = solves(removed);
    if (!state.ok) {
      search(items);
      state = solves(removed);
    }
  }
  const consistent = state.ok;
  const geometry = consistent ? state.geometry : sketch.geometry;

  // 2. Jacobian at G*: the solver rebuilds its primitives from the consistent geometry (all constraints).
  solver.solve({ ...sketch, geometry }, { scope });
  const model = buildModel(sketch, solver.lastPrimitives as unknown as readonly Dict[], solver.lastParams);
  const owner = ownerOf(sketch);
  const rank = (r: Row) => {
    const o = owner(r.prim);
    // Structural equations first, then the user items in order, the items set aside last.
    return o === null ? -1 : removed.has(o) ? items.length + items.indexOf(o) : items.indexOf(o);
  };
  const rows = model.rows.map((r) => ({ r, o: owner(r.prim), k: rank(r) })).sort((a, b) => a.k - b.k);
  const n = model.n;
  const x = model.x;
  const basis: { v: Float64Array; piv: number; combo: Map<number, number> }[] = [];
  const groups: DiagnosisGroup[] = [];
  const unsatisfiable: string[] = [];
  const seen = new Set<string>();
  const tol = 1e-7;
  const unmet = new Set<number>();
  rows.forEach(({ r, o }, idx) => {
    const v = gradient(r, x, n);
    let norm = 0;
    for (const j of r.vars) norm += v[j]! * v[j]!;
    norm = Math.sqrt(norm);
    // Not satisfied at G* (e.g. equation between fixed elements, which the solver skips): its set is in conflict.
    if (Math.abs(r.f(x)) > 1e-6 * Math.max(norm, 1e-3)) unmet.add(idx);
    const combo = new Map<number, number>([[idx, 1]]);
    if (norm > 0) {
      for (const j of r.vars) v[j] = v[j]! / norm;
      for (const b of basis) {
        const f = v[b.piv]!;
        if (f === 0) continue;
        const k = f / b.v[b.piv]!;
        for (let j = 0; j < n; j++) if (b.v[j] !== 0) v[j] = v[j]! - k * b.v[j]!;
        v[b.piv] = 0;
        for (const [i, c] of b.combo) combo.set(i, (combo.get(i) ?? 0) - k * c);
      }
      let piv = -1;
      let max = 0;
      for (let j = 0; j < n; j++) if (Math.abs(v[j]!) > max) (max = Math.abs(v[j]!)), (piv = j);
      if (max > tol) return void basis.push({ v, piv, combo });
    }
    // Dependent row: the minimal set is the support of its combination.
    if (o === null || seen.has(o)) return;
    seen.add(o);
    const big = Math.max(...[...combo.values()].map(Math.abs));
    const set = new Set<string>();
    let conflict = removed.has(o);
    for (const [i, c] of combo) {
      const oi = rows[i]!.o;
      if (Math.abs(c) <= 1e-6 * big) continue;
      if (unmet.has(i)) conflict = true;
      if (oi !== null) set.add(oi);
    }
    set.add(o);
    groups.push({ kind: conflict ? "conflicting" : "redundant", items: items.filter((id) => set.has(id)), extra: o });
  });
  // Items set aside whose equations stay independent (non-linear incompatibility): minimal set by deletion.
  for (const o of removed) {
    if (seen.has(o)) continue;
    // Candidates: those the solver points at, otherwise all the consistent items.
    const pointed = items.filter((id) => !removed.has(id) && id !== o && first.conflicting.includes(id));
    const others = pointed.length ? pointed : items.filter((id) => !removed.has(id) && id !== o);
    const keep = new Set(others);
    const fails = (ks: Set<string>) => !solves(new Set(items.filter((id) => id !== o && others.includes(id) && !ks.has(id)).concat([...removed].filter((r) => r !== o)))).ok;
    if (!fails(keep)) {
      unsatisfiable.push(o);
      continue;
    }
    for (const id of others) {
      keep.delete(id);
      if (!fails(keep)) keep.add(id);
    }
    groups.push({ kind: "conflicting", items: items.filter((id) => keep.has(id) || id === o), extra: o });
  }

  // 3. Null space of the independent rows of the consistent system (the items set aside excluded): free points.
  const indep = basis.filter((b) => {
    for (const i of b.combo.keys()) if (rows[i]!.o !== null && removed.has(rows[i]!.o!)) return false;
    return true;
  });
  // Reduced row echelon form: each pivot column only in its own row.
  for (let bi = indep.length - 1; bi >= 0; bi--) {
    const b = indep[bi]!;
    for (let ai = 0; ai < bi; ai++) {
      const a = indep[ai]!;
      const f = a.v[b.piv]!;
      if (f === 0) continue;
      const k = f / b.v[b.piv]!;
      for (let j = 0; j < n; j++) if (b.v[j] !== 0) a.v[j] = a.v[j]! - k * b.v[j]!;
      a.v[b.piv] = 0;
    }
  }
  const pivotRow = new Map(indep.map((b) => [b.piv, b]));
  const free = [...Array(n).keys()].filter((j) => !pivotRow.has(j));
  /** Components of the null space basis along the variable j (one per free column). */
  const nullRow = (j: number): number[] => {
    const b = pivotRow.get(j);
    if (!b) return free.map((f) => (f === j ? 1 : 0));
    return free.map((f) => -b.v[f]! / b.v[j]!);
  };
  const freePoints: FreePoint[] = [];
  for (const [id, [sx, sy]] of model.points) {
    if (sx < 0 || !model.sketchPoints.has(id)) continue;
    const u = nullRow(sx);
    const w = nullRow(sy);
    const a = dot(u, u);
    const c = dot(w, w);
    const bxy = dot(u, w);
    // Eigenvalues of the 2x2 Gram matrix [[a, b], [b, c]].
    const tr = a + c;
    const det = a * c - bxy * bxy;
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const l1 = tr / 2 + disc;
    const l2 = tr / 2 - disc;
    if (l1 < 1e-10) continue;
    if (l2 > 1e-8 * Math.max(1, l1)) {
      freePoints.push({ id, dof: 2 });
      continue;
    }
    // Direction: eigenvector of the largest eigenvalue.
    let dx = bxy;
    let dy = l1 - a;
    if (Math.hypot(dx, dy) < 1e-12) (dx = l1 - c), (dy = bxy);
    if (Math.hypot(dx, dy) < 1e-12) (dx = a >= c ? 1 : 0), (dy = a >= c ? 0 : 1);
    const L = Math.hypot(dx, dy);
    freePoints.push({ id, dof: 1, dir: { x: dx / L, y: dy / L } });
  }
  const freeRadii = [...model.radii].filter(([, j]) => j >= 0 && nullRow(j).some((v) => Math.abs(v) > 1e-8)).map(([id]) => id);

  return {
    ok: first.ok && removed.size === 0,
    dof: consistent ? free.length : -1,
    groups,
    unsatisfiable,
    freePoints,
    freeRadii,
    unsupported: model.unsupported,
    ms: performance.now() - t0,
  };
}

/** Items linked to `seeds` through shared elements (points, curves); the fixed origin and axes do not link. */
function linkedItems(sketch: SketchData, items: string[], seeds: string[]): string[] {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(a, r);
    return r;
  };
  const join = (a: string, b: string) => {
    if (a === SKETCH_ORIGIN || b === SKETCH_ORIGIN || a === SKETCH_AXIS_H || a === SKETCH_AXIS_V || b === SKETCH_AXIS_H || b === SKETCH_AXIS_V) return;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const g of sketch.geometry) for (const p of pointsOf(g)) join(g.id, p);
  for (const id of items) for (const e of itemElements(sketch, id)) join(`item:${id}`, e);
  const roots = new Set(seeds.map((id) => find(`item:${id}`)));
  return items.filter((id) => roots.has(find(`item:${id}`)));
}

const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);

/** Owner of a solver primitive: the user constraint or dimension it comes from, null for structural equations. */
function ownerOf(sketch: SketchData): (prim: string) => string | null {
  const ids = new Set([...sketch.constraints.map((c) => c.id), ...sketch.dimensions.map((d) => d.id)]);
  return (prim) => {
    if (ids.has(prim)) return prim;
    const i = prim.indexOf(":");
    if (i > 0 && ids.has(prim.slice(0, i))) return prim.slice(0, i);
    return null;
  };
}

interface Row {
  prim: string;
  /** Variable indices the residual depends on. */
  vars: number[];
  f: (x: Float64Array) => number;
}

interface Model {
  n: number;
  x: Float64Array;
  rows: Row[];
  /** Point → [x slot, y slot]; slot < 0: fixed. */
  points: Map<string, [number, number]>;
  /** Points of the sketch itself (not the reference points). */
  sketchPoints: Set<string>;
  /** Circle → radius slot. */
  radii: Map<string, number>;
  unsupported: string[];
}

/** Equations of the solver primitives, over the free parameters (point coordinates, radii, arc angles, spline params). */
function buildModel(sketch: SketchData, prims: readonly Dict[], params: ReadonlyMap<string, number>): Model {
  const vals: number[] = [];
  const consts: number[] = [];
  const slot = (v: number, free: boolean) => (free ? vals.push(v) - 1 : -consts.push(v));
  const fixedByUser = new Map<string, string>();
  const projected = new Set<string>();
  for (const g of sketch.geometry) {
    if (!g.projected) continue;
    if (g.type === "point") projected.add(g.id);
    else for (const p of pointsOf(g)) projected.add(p);
  }
  for (const c of sketch.constraints) if (c.type === "fix" && !projected.has(c.point)) fixedByUser.set(c.point, c.id);
  const sketchPoints = new Set(sketch.geometry.filter((g) => g.type === "point" && !g.projected).map((g) => g.id));

  const points = new Map<string, [number, number]>();
  const curves = new Map<string, Dict>();
  const radii = new Map<string, number>();
  const arcs = new Map<string, { r: number; a0: number; a1: number }>();
  const rows: Row[] = [];
  const unsupported: string[] = [];
  const paramSlots = new Map<string, number>();
  for (const [name, v] of params) paramSlots.set(name, slot(v, true));

  for (const p of prims) {
    const id = p.id as string;
    if (p.type === "point") {
      const free = !p.fixed || fixedByUser.has(id);
      points.set(id, [slot(p.x as number, free), slot(p.y as number, free)]);
    } else if (p.type === "line" || p.type === "bspline") curves.set(id, p);
    else if (p.type === "circle") {
      curves.set(id, p);
      radii.set(id, slot(p.radius as number, true));
    } else if (p.type === "arc") {
      curves.set(id, p);
      arcs.set(id, { r: slot(p.radius as number, true), a0: slot(p.start_angle as number, true), a1: slot(p.end_angle as number, true) });
    }
  }
  const n = vals.length;
  const x = Float64Array.from(vals);
  const V = (xs: Float64Array, s: number) => (s >= 0 ? xs[s]! : consts[-s - 1]!);

  // User fixes: two equations on the point, owned by the fix constraint.
  for (const [pt, cid] of fixedByUser) {
    const s = points.get(pt);
    if (!s) continue;
    const [x0, y0] = [V(x, s[0]), V(x, s[1])];
    rows.push({ prim: `${cid}:x`, vars: [s[0]], f: (xs) => V(xs, s[0]) - x0 });
    rows.push({ prim: `${cid}:y`, vars: [s[1]], f: (xs) => V(xs, s[1]) - y0 });
  }

  type P = { sx: number; sy: number };
  const P = (id: unknown): P => {
    const s = points.get(id as string);
    if (!s) throw new Error(`point ${String(id)}`);
    return { sx: s[0], sy: s[1] };
  };
  const line = (id: unknown): [P, P] => {
    const l = curves.get(id as string);
    if (!l || l.type !== "line") throw new Error(`line ${String(id)}`);
    return [P(l.p1_id), P(l.p2_id)];
  };
  /** Centre and radius slot of a circle or an arc. */
  const round = (id: unknown): { c: P; r: number; arc?: { a0: number; a1: number }; start?: P; end?: P } => {
    const g = curves.get(id as string);
    if (g?.type === "circle") return { c: P(g.c_id), r: radii.get(id as string)! };
    if (g?.type === "arc") {
      const a = arcs.get(id as string)!;
      return { c: P(g.c_id), r: a.r, arc: a, start: P(g.start_id), end: P(g.end_id) };
    }
    throw new Error(`curve ${String(id)}`);
  };
  const vs = (...ps: (P | number)[]) => {
    const out: number[] = [];
    for (const p of ps) {
      if (typeof p === "number") p >= 0 && out.push(p);
      else for (const s of [p.sx, p.sy]) if (s >= 0) out.push(s);
    }
    return [...new Set(out)];
  };
  const add = (prim: string, vars: number[], f: (xs: Float64Array) => number) => rows.push({ prim, vars, f });
  const xy = (xs: Float64Array, p: P) => [V(xs, p.sx), V(xs, p.sy)] as const;
  const cross = (xs: Float64Array, a: P, b: P, c: P, d: P) => {
    const [ax, ay] = xy(xs, a);
    const [bx, by] = xy(xs, b);
    const [cx, cy] = xy(xs, c);
    const [dx, dy] = xy(xs, d);
    const ux = bx - ax, uy = by - ay, wx = dx - cx, wy = dy - cy;
    return { cr: ux * wy - uy * wx, dt: ux * wx + uy * wy, lu: Math.hypot(ux, uy) || 1e-12, lw: Math.hypot(wx, wy) || 1e-12 };
  };
  /** Signed distance from p to the line a-b. */
  const sdist = (xs: Float64Array, p: P, a: P, b: P) => {
    const k = cross(xs, a, b, a, p);
    return k.cr / k.lu;
  };
  const dist = (xs: Float64Array, a: P, b: P) => {
    const [ax, ay] = xy(xs, a);
    const [bx, by] = xy(xs, b);
    return Math.hypot(bx - ax, by - ay);
  };
  /** Tangency of two round curves: external or internal, chosen from the current layout. */
  const tangentRound = (id: string, A: ReturnType<typeof round>, B: ReturnType<typeof round>) => {
    const d0 = dist(x, A.c, B.c);
    const ra = V(x, A.r);
    const rb = V(x, B.r);
    const internal = Math.abs(d0 - Math.abs(ra - rb)) < Math.abs(d0 - (ra + rb));
    add(id, vs(A.c, B.c, A.r, B.r), (xs) => dist(xs, A.c, B.c) - (internal ? Math.abs(V(xs, A.r) - V(xs, B.r)) : V(xs, A.r) + V(xs, B.r)));
  };

  for (const p of prims) {
    const id = p.id as string;
    try {
      switch (p.type) {
        case "point":
        case "line":
        case "circle":
        case "arc":
        case "bspline":
          break;
        case "horizontal_l":
        case "vertical_l": {
          const [a, b] = line(p.l_id);
          const k = p.type === "horizontal_l" ? 1 : 0;
          add(id, vs(a, b), (xs) => xy(xs, b)[k] - xy(xs, a)[k]);
          break;
        }
        case "horizontal_pp":
        case "vertical_pp": {
          const a = P(p.p1_id);
          const b = P(p.p2_id);
          const k = p.type === "horizontal_pp" ? 1 : 0;
          add(id, vs(a, b), (xs) => xy(xs, b)[k] - xy(xs, a)[k]);
          break;
        }
        case "parallel":
        case "perpendicular_ll":
        case "equal_length": {
          const [a, b] = line(p.l1_id);
          const [c, d] = line(p.l2_id);
          if (p.type === "equal_length") add(id, vs(a, b, c, d), (xs) => dist(xs, a, b) - dist(xs, c, d));
          else
            add(id, vs(a, b, c, d), (xs) => {
              const k = cross(xs, a, b, c, d);
              return (p.type === "parallel" ? k.cr : k.dt) / (k.lu * k.lw);
            });
          break;
        }
        case "perpendicular_pppp": {
          const [a, b, c, d] = [P(p.l1p1_id), P(p.l1p2_id), P(p.l2p1_id), P(p.l2p2_id)];
          add(id, vs(a, b, c, d), (xs) => {
            const k = cross(xs, a, b, c, d);
            return k.dt / (k.lu * k.lw);
          });
          break;
        }
        case "l2l_angle_ll": {
          const [a, b] = line(p.l1_id);
          const [c, d] = line(p.l2_id);
          const ang = p.angle as number;
          add(id, vs(a, b, c, d), (xs) => {
            const k = cross(xs, a, b, c, d);
            return (k.cr * Math.cos(ang) - k.dt * Math.sin(ang)) / (k.lu * k.lw);
          });
          break;
        }
        case "equal_radius_cc":
        case "equal_radius_aa":
        case "equal_radius_ca": {
          const A = round(p.c1_id ?? p.a1_id);
          const B = round(p.c2_id ?? p.a2_id);
          add(id, vs(A.r, B.r), (xs) => V(xs, A.r) - V(xs, B.r));
          break;
        }
        case "tangent_lc":
        case "tangent_la": {
          const [a, b] = line(p.l_id);
          const C = round(p.c_id ?? p.a_id);
          add(id, vs(a, b, C.c, C.r), (xs) => Math.abs(sdist(xs, C.c, a, b)) - V(xs, C.r));
          break;
        }
        case "tangent_cc":
          tangentRound(id, round(p.c1_id), round(p.c2_id));
          break;
        case "tangent_ca":
          tangentRound(id, round(p.c_id), round(p.a_id));
          break;
        case "tangent_aa":
          tangentRound(id, round(p.a1_id), round(p.a2_id));
          break;
        case "point_on_line_pl":
        case "point_on_line_ppp": {
          const q = P(p.p_id);
          const [a, b] = p.type === "point_on_line_pl" ? line(p.l_id) : [P(p.lp1_id), P(p.lp2_id)];
          add(id, vs(q, a, b), (xs) => sdist(xs, q, a, b));
          break;
        }
        case "point_on_circle":
        case "point_on_arc": {
          const q = P(p.p_id);
          const C = round(p.c_id ?? p.a_id);
          add(id, vs(q, C.c, C.r), (xs) => dist(xs, q, C.c) - V(xs, C.r));
          break;
        }
        case "p2p_coincident": {
          const a = P(p.p1_id);
          const b = P(p.p2_id);
          for (const k of [0, 1]) add(`${id}`, vs(a, b), (xs) => xy(xs, b)[k] - xy(xs, a)[k]);
          break;
        }
        case "p2p_symmetric_ppp": {
          const a = P(p.p1_id);
          const b = P(p.p2_id);
          const m = P(p.p_id);
          for (const k of [0, 1]) add(id, vs(a, b, m), (xs) => xy(xs, a)[k] + xy(xs, b)[k] - 2 * xy(xs, m)[k]);
          break;
        }
        case "p2p_symmetric_ppl": {
          const a = P(p.p1_id);
          const b = P(p.p2_id);
          const [la, lb] = line(p.l_id);
          add(id, vs(a, b, la, lb), (xs) => {
            const [ax, ay] = xy(xs, a);
            const [bx, by] = xy(xs, b);
            const [px, py] = xy(xs, la);
            const [qx, qy] = xy(xs, lb);
            const ux = qx - px, uy = qy - py;
            return (ux * ((ay + by) / 2 - py) - uy * ((ax + bx) / 2 - px)) / (Math.hypot(ux, uy) || 1e-12);
          });
          add(id, vs(a, b, la, lb), (xs) => {
            const k = cross(xs, la, lb, a, b);
            return k.dt / k.lu;
          });
          break;
        }
        case "p2p_distance": {
          const a = P(p.p1_id);
          const b = P(p.p2_id);
          const d = p.distance as number;
          add(id, vs(a, b), (xs) => dist(xs, a, b) - d);
          break;
        }
        case "p2l_distance": {
          const q = P(p.p_id);
          const [a, b] = line(p.l_id);
          const d = p.distance as number;
          add(id, vs(q, a, b), (xs) => Math.abs(sdist(xs, q, a, b)) - d);
          break;
        }
        case "difference": {
          const p1 = p.param1 as { o_id: string; prop: "x" | "y" };
          const p2 = p.param2 as { o_id: string; prop: "x" | "y" };
          const a = P(p1.o_id);
          const b = P(p2.o_id);
          const s1 = p1.prop === "x" ? a.sx : a.sy;
          const s2 = p2.prop === "x" ? b.sx : b.sy;
          const d = p.difference as number;
          add(id, vs(s1, s2), (xs) => V(xs, s2) - V(xs, s1) - d);
          break;
        }
        case "circle_radius":
        case "circle_diameter":
        case "arc_radius":
        case "arc_diameter": {
          const C = round(p.c_id ?? p.a_id);
          const k = String(p.type).endsWith("diameter") ? 2 : 1;
          const v = (p.radius ?? p.diameter) as number;
          add(id, vs(C.r), (xs) => k * V(xs, C.r) - v);
          break;
        }
        case "arc_rules": {
          const A = round(p.a_id);
          const { a0, a1 } = A.arc!;
          for (const [q, s] of [[A.start!, a0], [A.end!, a1]] as const)
            for (const k of [0, 1])
              add(id, vs(q, A.c, A.r, s), (xs) => {
                const ang = V(xs, s);
                return xy(xs, q)[k] - xy(xs, A.c)[k] - V(xs, A.r) * (k === 0 ? Math.cos(ang) : Math.sin(ang));
              });
          break;
        }
        case "point_on_bspline": {
          const q = P(p.p_id);
          const b = curves.get(p.b_id as string)!;
          const poles = (b.pole_ids as string[]).map(P);
          const ts = paramSlots.get(p.pointparam as string) ?? -1;
          const g: SkBSpline = {
            id: b.id as string,
            type: "bspline",
            poles: b.pole_ids as string[],
            degree: b.degree as number,
            periodic: !!b.periodic,
            weights: b.weights as number[],
            knots: b.knots as number[],
            mults: b.mult as number[],
          };
          const at = (xs: Float64Array) => {
            const m = new Map((b.pole_ids as string[]).map((pid, i) => [pid, { x: xy(xs, poles[i]!)[0], y: xy(xs, poles[i]!)[1] }]));
            return evaluate(flatten(g, m), V(xs, ts));
          };
          add(id, vs(q, ...poles, ts), (xs) => xy(xs, q)[0] - at(xs).x);
          add(id, vs(q, ...poles, ts), (xs) => xy(xs, q)[1] - at(xs).y);
          break;
        }
        default:
          unsupported.push(id);
      }
    } catch {
      unsupported.push(id);
    }
  }
  return { n, x, rows, points, sketchPoints, radii, unsupported };
}

function pointsOf(g: SkGeometry): string[] {
  if (g.type === "point") return [g.id];
  if (g.type === "circle") return [g.c];
  if (g.type === "arc") return [g.c, g.start, g.end];
  if (g.type === "bspline") return g.poles;
  return [g.p1, g.p2];
}

/** Gradient of a residual (central differences), dense over the n variables. */
function gradient(r: Row, x: Float64Array, n: number): Float64Array {
  const g = new Float64Array(n);
  for (const j of r.vars) {
    const v = x[j]!;
    const h = 1e-6 * Math.max(1, Math.abs(v));
    x[j] = v + h;
    const fp = r.f(x);
    x[j] = v - h;
    const fm = r.f(x);
    x[j] = v;
    g[j] = (fp - fm) / (2 * h);
  }
  return g;
}

/** Short names of the elements of a sketch: L1, L2 (lines), C1 (circles), A1 (arcs), S1 (splines), P1 (points). */
export function sketchEntityNames(sketch: SketchData): Map<string, string> {
  const count: Record<string, number> = {};
  const prefix: Record<SkGeometry["type"], string> = { line: "L", circle: "C", arc: "A", bspline: "S", point: "P" };
  const out = new Map<string, string>([
    [SKETCH_ORIGIN, "O"],
    [SKETCH_AXIS_H, "X"],
    [SKETCH_AXIS_V, "Y"],
  ]);
  for (const g of sketch.geometry) {
    const p = prefix[g.type];
    count[p] = (count[p] ?? 0) + 1;
    out.set(g.id, `${p}${count[p]}`);
  }
  return out;
}

/** Elements touched by a constraint or a dimension (for highlighting). */
export function itemElements(sketch: SketchData, id: string): string[] {
  const c = sketch.constraints.find((k) => k.id === id);
  if (c) {
    if ("point" in c) return "curve" in c ? [c.point, c.curve] : [c.point];
    if (c.type === "symmetric") return [c.a, c.b, c.axis];
    return "b" in c ? [c.a, c.b] : [c.a];
  }
  const d = sketch.dimensions.find((k) => k.id === id);
  return d ? (d.b ? [d.a, d.b] : [d.a]) : [];
}
