import { evaluate, SKETCH_AXIS_H, SKETCH_AXIS_V, SKETCH_ORIGIN, type Scope, type SketchData, type SkGeometry, type SkPattern } from "@solidus-cad/sdk";

/**
 * Live patterns of a sketch (linear, circular). The copies are not solver unknowns: the solver sees the source
 * elements only, then the copies are regenerated from the solved source and the pattern parameters (expressions).
 * Copy identifiers are stable: `<pattern>~<instance>~<source>`.
 */

/** Upper bound on the number of instances of a pattern (protects the solver and the profile analysis). */
export const MAX_PATTERN_COUNT = 500;

type P = { x: number; y: number };

/** Identifier of instance `k` (1 = first copy) of the source element `id` in the pattern. */
export function patternCopyId(patternId: string, k: number, id: string): string {
  return `${patternId}~${k}~${id}`;
}

/** Pattern that generated `id` (copy), or undefined. */
export function patternOf(sketch: Pick<SketchData, "geometry">, id: string): string | undefined {
  return sketch.geometry.find((g) => g.id === id)?.pattern;
}

function refs(g: SkGeometry): string[] {
  if (g.type === "line") return [g.p1, g.p2];
  if (g.type === "circle") return [g.c];
  if (g.type === "arc") return [g.c, g.start, g.end];
  if (g.type === "bspline") return g.poles;
  return [];
}

/** Values of a pattern: number of instances and transform of instance k, or the error. */
export function patternTransforms(p: SkPattern, geometry: SkGeometry[], scope: Scope): { count: number; at: (k: number) => (q: P) => P } | { error: string } {
  const byId = new Map(geometry.map((g) => [g.id, g]));
  const pos = (id: string): P | undefined => {
    if (id === SKETCH_ORIGIN) return { x: 0, y: 0 };
    const g = byId.get(id);
    return g?.type === "point" ? { x: g.x, y: g.y } : undefined;
  };
  let count: number;
  try {
    count = Math.round(evaluate(p.count, scope));
  } catch (e) {
    return { error: `Répétition : ${(e as Error).message}` };
  }
  if (!Number.isFinite(count) || count < 1 || count > MAX_PATTERN_COUNT) return { error: `Répétition : nombre invalide (1 à ${MAX_PATTERN_COUNT})` };
  const sign = p.reverse ? -1 : 1;
  if (p.type === "linear") {
    let u: P | undefined;
    if (p.direction === SKETCH_AXIS_H) u = { x: 1, y: 0 };
    else if (p.direction === SKETCH_AXIS_V) u = { x: 0, y: 1 };
    else {
      const l = byId.get(p.direction);
      const a = l?.type === "line" ? pos(l.p1) : undefined;
      const b = l?.type === "line" ? pos(l.p2) : undefined;
      const len = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
      if (a && b && len > 1e-12) u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    }
    if (!u) return { error: "Répétition : direction introuvable" };
    let spacing: number;
    try {
      spacing = evaluate(p.spacing, scope);
    } catch (e) {
      return { error: `Répétition : ${(e as Error).message}` };
    }
    const step = p.spacingMode === "total" ? (count > 1 ? spacing / (count - 1) : 0) : spacing;
    if (count > 1 && !(Math.abs(step) > 1e-9)) return { error: "Répétition : pas nul" };
    const d = { x: u.x * step * sign, y: u.y * step * sign };
    return { count, at: (k) => (q) => ({ x: q.x + k * d.x, y: q.y + k * d.y }) };
  }
  const cg = byId.get(p.center);
  const o = cg?.type === "circle" || cg?.type === "arc" ? pos(cg.c) : pos(p.center);
  if (!o) return { error: "Répétition : centre introuvable" };
  let angle: number;
  try {
    angle = evaluate(p.angle, scope);
  } catch (e) {
    return { error: `Répétition : ${(e as Error).message}` };
  }
  const full = Math.abs(Math.abs(angle) - 360) < 1e-9;
  const step = ((full ? angle / count : count > 1 ? angle / (count - 1) : 0) * Math.PI * sign) / 180;
  if (count > 1 && !(Math.abs(step) > 1e-12)) return { error: "Répétition : angle nul" };
  return {
    count,
    at: (k) => {
      const c = Math.cos(k * step);
      const s = Math.sin(k * step);
      return (q) => ({ x: o.x + c * (q.x - o.x) - s * (q.y - o.y), y: o.y + s * (q.x - o.x) + c * (q.y - o.y) });
    },
  };
}

/**
 * Geometry with the pattern copies regenerated. `geometry`: solved geometry, where former copies may remain (they are
 * dropped, except the points still used by the sketch's own geometry that the pattern no longer produces). Patterns
 * are expanded in order: a pattern may repeat the copies of an earlier one.
 */
export function expandPatterns(geometry: SkGeometry[], patterns: SkPattern[] | undefined, scope: Scope): { geometry: SkGeometry[]; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const out = geometry.filter((g) => !g.pattern);
  for (const p of patterns ?? []) {
    const byId = new Map(out.map((g) => [g.id, g]));
    const items = p.items.map((id) => byId.get(id)).filter((g): g is SkGeometry => !!g);
    if (items.length === 0) continue;
    const tf = patternTransforms(p, out, scope);
    if ("error" in tf) {
      errors[p.id] = tf.error;
      continue;
    }
    const pos = (id: string): P | undefined => {
      if (id === SKETCH_ORIGIN) return { x: 0, y: 0 };
      const g = byId.get(id);
      return g?.type === "point" ? g : undefined;
    };
    const extent = items.flatMap((g) => [...refs(g), g.id]).map((id) => pos(id)).map((q) => (q ? Math.abs(q.x) + Math.abs(q.y) : 0));
    const scale = Math.max(1, ...extent);
    for (let k = 1; k < tf.count; k++) {
      const move = tf.at(k);
      const map = new Map<string, string>();
      const copyPoint = (id: string): string => {
        const done = map.get(id);
        if (done) return done;
        const q = pos(id);
        if (!q) return id;
        const m = move(q);
        // A point the transform leaves in place (centre of a circular pattern) is shared by the instances.
        if (Math.hypot(m.x - q.x, m.y - q.y) <= 1e-9 * scale) return map.set(id, id), id;
        const nid = patternCopyId(p.id, k, id);
        const src = byId.get(id);
        out.push({ id: nid, type: "point", x: m.x, y: m.y, pattern: p.id, ...(src?.construction ? { construction: true } : {}) });
        map.set(id, nid);
        return nid;
      };
      for (const g of items) {
        const base = { id: patternCopyId(p.id, k, g.id), pattern: p.id, ...(g.construction ? { construction: true } : {}) };
        if (g.type === "point") copyPoint(g.id);
        else if (g.type === "line") out.push({ ...base, type: "line", p1: copyPoint(g.p1), p2: copyPoint(g.p2) });
        else if (g.type === "circle") out.push({ ...base, type: "circle", c: copyPoint(g.c), r: g.r });
        else if (g.type === "arc") out.push({ ...base, type: "arc", c: copyPoint(g.c), start: copyPoint(g.start), end: copyPoint(g.end) });
        else if (g.type === "bspline") {
          const rest: Record<string, unknown> = { ...g };
          for (const k of ["projected", "external", "construction", "instance"]) delete rest[k];
          out.push({ ...(rest as unknown as typeof g), ...base, poles: g.poles.map(copyPoint) });
        }
      }
    }
  }
  // Former copy points the pattern no longer produces but that the sketch still uses: kept where they were.
  const have = new Set(out.map((g) => g.id));
  const used = new Set(out.flatMap(refs));
  for (const g of geometry) if (g.pattern && g.type === "point" && !have.has(g.id) && used.has(g.id)) out.push(g);
  return { geometry: out, errors };
}

/**
 * Sketch given to the solver: pattern copies removed, with the constraints and dimensions on them. Copy points the
 * sketch's own geometry or constraints still use are kept, fixed (`held`).
 */
export function withoutPatternCopies(sketch: SketchData): { sketch: SketchData; held: Set<string> } {
  const copies = new Set(sketch.geometry.flatMap((g) => (g.pattern ? [g.id] : [])));
  if (copies.size === 0) return { sketch, held: new Set() };
  const own = sketch.geometry.filter((g) => !g.pattern);
  const held = new Set(own.flatMap(refs).filter((id) => copies.has(id)));
  const keep = (id: string | undefined) => id === undefined || !copies.has(id) || held.has(id);
  const constraintRefs = (c: object) => Object.entries(c).flatMap(([k, v]) => (k !== "id" && k !== "type" && typeof v === "string" ? [v] : []));
  return {
    sketch: {
      ...sketch,
      geometry: sketch.geometry.filter((g) => !g.pattern || held.has(g.id)),
      constraints: sketch.constraints.filter((c) => constraintRefs(c).every(keep)),
      dimensions: sketch.dimensions.filter((d) => keep(d.a) && keep(d.b)),
    },
    held,
  };
}

/** Dissolves a pattern: its current copies become ordinary geometry of the sketch. */
export function explodePattern(sketch: SketchData, patternId: string): void {
  sketch.patterns = (sketch.patterns ?? []).filter((p) => p.id !== patternId);
  if (sketch.patterns.length === 0) delete sketch.patterns;
  for (const g of sketch.geometry) if (g.pattern === patternId) delete g.pattern;
}

/** Removes a pattern and its copies. */
export function deletePattern(sketch: SketchData, patternId: string): void {
  explodePattern(sketch, patternId);
  const gone = new Set(sketch.geometry.flatMap((g) => (g.id.startsWith(`${patternId}~`) ? [g.id] : [])));
  sketch.geometry = sketch.geometry.filter((g) => !gone.has(g.id));
}
