import { newId, type SkConstraint, type SkGeometry } from "@solidus-cad/sdk";
import { interpolate } from "./bspline.ts";

/**
 * DXF import into a 2D sketch: reading of an ASCII DXF (R12 and 2000+), blocks flattened, then cleanup of the
 * geometry (duplicates and overlaps, tiny segments, near-coincident ends welded, collinear lines merged) and
 * conversion to sketch geometry whose connected ends share their points (coincidence).
 * DWG is a closed format: it is only detected (see `detectCadFormat`), the user is asked to convert it to DXF.
 */

export interface V2 {
  x: number;
  y: number;
}

/** Curve read from the drawing (drawing units, blocks flattened, projected on the XY plane). */
export type DxfPrimitive =
  | { kind: "line"; layer: string; a: V2; b: V2 }
  /** Arc traversed counterclockwise from `a0` to `a1` (radians, a0 < a1 <= a0 + 2π). */
  | { kind: "arc"; layer: string; c: V2; r: number; a0: number; a1: number }
  | { kind: "circle"; layer: string; c: V2; r: number }
  /** Clamped B-spline: `knots` is the full knot vector (poles.length + degree + 1 values). */
  | { kind: "spline"; layer: string; poles: V2[]; weights?: number[]; degree: number; knots: number[] }
  /** Curve defined by points it goes through (fit points, closed curves). */
  | { kind: "fit"; layer: string; points: V2[]; closed: boolean };

export interface DxfLayer {
  name: string;
  /** Curves of the layer in the drawing. */
  count: number;
  /** Layer off or frozen in the drawing. */
  hidden: boolean;
}

export interface DxfDrawing {
  /** $ACADVER (AC1009 = R12, AC1015 = 2000…). */
  version: string;
  /** $INSUNITS (0: unitless). */
  insunits: number;
  /** Millimetres per drawing unit given by $INSUNITS, or null when the drawing has no unit. */
  unitScale: number | null;
  layers: DxfLayer[];
  primitives: DxfPrimitive[];
  /** Entities not imported, by type (texts, dimensions, hatches…). */
  skipped: Record<string, number>;
}

export type CadFileFormat = "dxf" | "binaryDxf" | "dwg" | "unknown";

/** Format of a file from its first bytes. */
export function detectCadFormat(bytes: Uint8Array): CadFileFormat {
  const head = String.fromCharCode(...bytes.subarray(0, 22));
  if (/^AC10\d\d/.test(head) || /^AC1\.\d/.test(head)) return "dwg";
  if (head.startsWith("AutoCAD Binary DXF")) return "binaryDxf";
  const text = String.fromCharCode(...bytes.subarray(0, 2048));
  if (/^\s*0\s*\r?\n\s*SECTION/m.test(text) || /^\s*999\s*\r?\n/.test(text)) return "dxf";
  return "unknown";
}

/** Text of a DXF file: UTF-8 (2007+), otherwise Windows-1252 (older drawings). */
export function decodeDxf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Millimetres per unit of $INSUNITS. */
const INSUNITS_MM: Record<number, number> = {
  1: 25.4,
  2: 304.8,
  3: 1609344,
  4: 1,
  5: 10,
  6: 1000,
  7: 1e6,
  8: 25.4e-6,
  9: 0.0254,
  10: 914.4,
  11: 1e-7,
  12: 1e-6,
  13: 1e-3,
  14: 100,
  15: 1e4,
  16: 1e5,
};

export function insunitsScale(code: number): number | null {
  return INSUNITS_MM[code] ?? null;
}

// --- Reading ------------------------------------------------------------------------------

type Group = [number, string];

interface Rec {
  type: string;
  g: Group[];
}

/** 2D affine transform: x' = a x + c y + e, y' = b x + d y + f. */
interface M {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const I: M = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function mul(p: M, q: M): M {
  return {
    a: p.a * q.a + p.c * q.b,
    b: p.b * q.a + p.d * q.b,
    c: p.a * q.c + p.c * q.d,
    d: p.b * q.c + p.d * q.d,
    e: p.a * q.e + p.c * q.f + p.e,
    f: p.b * q.e + p.d * q.f + p.f,
  };
}

const ap = (m: M, p: V2): V2 => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
const vec = (m: M, p: V2): V2 => ({ x: m.a * p.x + m.c * p.y, y: m.b * p.x + m.d * p.y });

function groups(text: string): Group[] {
  const lines = text.split(/\r\n|\n|\r/);
  const out: Group[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (Number.isNaN(code)) {
      i--; // tolerate a stray blank line
      continue;
    }
    out.push([code, lines[i + 1]!.trim()]);
  }
  return out;
}

const num = (r: Rec, code: number, def = 0): number => {
  const g = r.g.find((x) => x[0] === code);
  const v = g ? Number(g[1]) : def;
  return Number.isFinite(v) ? v : def;
};
const str = (r: Rec, code: number, def = ""): string => r.g.find((x) => x[0] === code)?.[1] ?? def;
const nums = (r: Rec, code: number): number[] => r.g.filter((x) => x[0] === code).map((x) => Number(x[1]));

/** Object coordinate system: only normals along ±Z are kept (mirror in X for -Z); null otherwise. */
function ocs(r: Rec): M | null {
  const nz = num(r, 230, 1);
  const nx = num(r, 210, 0);
  const ny = num(r, 220, 0);
  if (Math.abs(nx) > 1e-9 || Math.abs(ny) > 1e-9 || Math.abs(nz) < 1e-9) return null;
  return nz > 0 ? I : { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

function similarity(m: M): { s: number; rot: number; mirror: boolean } | null {
  const s1 = Math.hypot(m.a, m.b);
  const s2 = Math.hypot(m.c, m.d);
  if (Math.abs(s1 - s2) > 1e-9 * Math.max(s1, s2) || Math.abs(m.a * m.c + m.b * m.d) > 1e-9 * s1 * s2) return null;
  return { s: s1, rot: Math.atan2(m.b, m.a), mirror: m.a * m.d - m.b * m.c < 0 };
}

/**
 * Exact rational quadratic B-spline of the elliptical arc c + u cos t + v sin t, t from t0 to t1 (affine image of a circle).
 */
function ellipseSpline(layer: string, c: V2, u: V2, v: V2, t0: number, t1: number): DxfPrimitive {
  const k = Math.max(1, Math.ceil((t1 - t0) / (Math.PI / 2) - 1e-9));
  const dt = (t1 - t0) / k;
  const w = Math.cos(dt / 2);
  const E = (t: number, s = 1): V2 => ({ x: c.x + (u.x * Math.cos(t) + v.x * Math.sin(t)) * s, y: c.y + (u.y * Math.cos(t) + v.y * Math.sin(t)) * s });
  const poles: V2[] = [E(t0)];
  const weights = [1];
  const knots = [0, 0, 0];
  for (let i = 0; i < k; i++) {
    const ta = t0 + i * dt;
    poles.push(E(ta + dt / 2, 1 / w), E(ta + dt));
    weights.push(w, 1);
    knots.push(...(i === k - 1 ? [k, k, k] : [i + 1, i + 1]));
  }
  return { kind: "spline", layer, poles, weights, degree: 2, knots };
}

/** Ellipse (or elliptical arc) as one or two open splines (a closed ellipse is cut in two halves). */
function ellipse(layer: string, c: V2, u: V2, v: V2, t0: number, t1: number): DxfPrimitive[] {
  while (t1 <= t0 + 1e-12) t1 += 2 * Math.PI;
  if (t1 - t0 >= 2 * Math.PI - 1e-9) return [ellipseSpline(layer, c, u, v, t0, t0 + Math.PI), ellipseSpline(layer, c, u, v, t0 + Math.PI, t0 + 2 * Math.PI)];
  return [ellipseSpline(layer, c, u, v, t0, t1)];
}

/** Arc (or circle when full) through the transform `m`; an arc becomes an elliptical spline under a non-uniform scale. */
function arcThrough(m: M, layer: string, c: V2, r: number, a0: number, a1: number, full: boolean): DxfPrimitive[] {
  const sim = similarity(m);
  if (sim) {
    const cc = ap(m, c);
    const rr = r * sim.s;
    if (full) return [{ kind: "circle", layer, c: cc, r: rr }];
    let [b0, b1] = sim.mirror ? [sim.rot - a1, sim.rot - a0] : [a0 + sim.rot, a1 + sim.rot];
    b0 = ((b0 % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    b1 = b0 + (a1 - a0);
    return [{ kind: "arc", layer, c: cc, r: rr, a0: b0, a1: b1 }];
  }
  // Non-uniform scale: ellipse with conjugate half-diameters m·(r, 0) and m·(0, r).
  return ellipse(layer, ap(m, c), vec(m, { x: r, y: 0 }), vec(m, { x: 0, y: r }), full ? 0 : a0, full ? 2 * Math.PI : a1);
}

/** Arc of a polyline segment from p to q with a bulge (tan of a quarter of the included angle, > 0: counterclockwise). */
function bulgeArc(p: V2, q: V2, bulge: number): { c: V2; r: number; a0: number; a1: number } | null {
  const d = Math.hypot(q.x - p.x, q.y - p.y);
  if (d < 1e-12) return null;
  const theta = 4 * Math.atan(bulge);
  const h = d / 2 / Math.tan(theta / 2);
  const n = { x: -(q.y - p.y) / d, y: (q.x - p.x) / d };
  const c = { x: (p.x + q.x) / 2 + n.x * h, y: (p.y + q.y) / 2 + n.y * h };
  const r = Math.abs(d / 2 / Math.sin(theta / 2));
  const ang = (v: V2) => Math.atan2(v.y - c.y, v.x - c.x);
  const [s, e] = bulge > 0 ? [p, q] : [q, p];
  const a0 = ang(s);
  let a1 = ang(e);
  while (a1 <= a0) a1 += 2 * Math.PI;
  return { c, r, a0, a1 };
}

interface Block {
  base: V2;
  ents: Rec[];
}

/** Entities never imported (annotation, fills): counted in `skipped`. */
const MAX_DEPTH = 12;

/** Reads an ASCII DXF. Throws on a file that is not a DXF. */
export function parseDxf(text: string): DxfDrawing {
  const gs = groups(text);
  if (!gs.some((g) => g[0] === 0 && g[1] === "SECTION")) throw new Error("not a DXF file");
  // Records: each starts at a group 0.
  const recs: { section: string; rec: Rec }[] = [];
  let section = "";
  let header: Group[] = [];
  let cur: Rec | null = null;
  let expectName = false;
  for (const g of gs) {
    if (g[0] === 0) {
      cur = null;
      if (g[1] === "SECTION") {
        expectName = true;
        continue;
      }
      if (g[1] === "ENDSEC") {
        section = "";
        continue;
      }
      if (g[1] === "EOF") break;
      cur = { type: g[1], g: [] };
      recs.push({ section, rec: cur });
      continue;
    }
    if (expectName && g[0] === 2) {
      section = g[1];
      expectName = false;
      continue;
    }
    if (section === "HEADER") header.push(g);
    else if (cur) cur.g.push(g);
  }
  const hv = (name: string, code: number): string | undefined => {
    const i = header.findIndex((g) => g[0] === 9 && g[1] === name);
    if (i < 0) return undefined;
    for (let j = i + 1; j < header.length && header[j]![0] !== 9; j++) if (header[j]![0] === code) return header[j]![1];
    return undefined;
  };
  header = header.length ? header : [];
  const version = hv("$ACADVER", 1) ?? "";
  const insunits = Number(hv("$INSUNITS", 70) ?? 0) || 0;

  const layerHidden = new Map<string, boolean>();
  const blocks = new Map<string, Block>();
  const model: Rec[] = [];
  let block: Block | null = null;
  for (const { section: sec, rec } of recs) {
    if (sec === "TABLES" && rec.type === "LAYER") layerHidden.set(str(rec, 2), (num(rec, 70) & 1) === 1 || num(rec, 62, 7) < 0);
    else if (sec === "BLOCKS") {
      if (rec.type === "BLOCK") {
        block = { base: { x: num(rec, 10), y: num(rec, 20) }, ents: [] };
        blocks.set(str(rec, 2), block);
      } else if (rec.type === "ENDBLK") block = null;
      else block?.ents.push(rec);
    } else if (sec === "ENTITIES") model.push(rec);
  }

  const prims: DxfPrimitive[] = [];
  const skipped: Record<string, number> = {};
  const skip = (t: string) => (skipped[t] = (skipped[t] ?? 0) + 1);

  const emitList = (ents: Rec[], m: M, inherit: string | null, depth: number) => {
    for (let i = 0; i < ents.length; i++) {
      const r = ents[i]!;
      if (num(r, 67) === 1) continue; // paper space
      const own = str(r, 8, "0");
      const layer = inherit !== null && own === "0" ? inherit : own;
      switch (r.type) {
        case "LINE":
          prims.push({ kind: "line", layer, a: ap(m, { x: num(r, 10), y: num(r, 20) }), b: ap(m, { x: num(r, 11), y: num(r, 21) }) });
          break;
        case "CIRCLE":
        case "ARC": {
          const o = ocs(r);
          if (!o) {
            skip("outOfPlane");
            break;
          }
          const mm = mul(m, o);
          const c = { x: num(r, 10), y: num(r, 20) };
          const rad = num(r, 40);
          if (!(rad > 0)) break;
          if (r.type === "CIRCLE") prims.push(...arcThrough(mm, layer, c, rad, 0, 2 * Math.PI, true));
          else {
            const a0 = (num(r, 50) * Math.PI) / 180;
            let a1 = (num(r, 51) * Math.PI) / 180;
            while (a1 <= a0) a1 += 2 * Math.PI;
            prims.push(...arcThrough(mm, layer, c, rad, a0, a1, false));
          }
          break;
        }
        case "ELLIPSE": {
          const nz = num(r, 230, 1);
          if (Math.abs(num(r, 210)) > 1e-9 || Math.abs(num(r, 220)) > 1e-9) {
            skip("outOfPlane");
            break;
          }
          const u = { x: num(r, 11), y: num(r, 21) };
          const ratio = num(r, 40, 1);
          const s = nz < 0 ? -1 : 1;
          const v = { x: -u.y * ratio * s, y: u.x * ratio * s };
          const c = ap(m, { x: num(r, 10), y: num(r, 20) });
          prims.push(...ellipse(layer, c, vec(m, u), vec(m, v), num(r, 41, 0), num(r, 42, 2 * Math.PI)));
          break;
        }
        case "LWPOLYLINE": {
          const o = ocs(r);
          if (!o) {
            skip("outOfPlane");
            break;
          }
          const pts: { p: V2; b: number }[] = [];
          for (const [code, val] of r.g) {
            if (code === 10) pts.push({ p: { x: Number(val), y: 0 }, b: 0 });
            else if (code === 20 && pts.length) pts[pts.length - 1]!.p.y = Number(val);
            else if (code === 42 && pts.length) pts[pts.length - 1]!.b = Number(val);
          }
          polyline(pts, (num(r, 70) & 1) === 1, mul(m, o), layer);
          break;
        }
        case "POLYLINE": {
          const flags = num(r, 70);
          const verts: Rec[] = [];
          while (i + 1 < ents.length && ents[i + 1]!.type === "VERTEX") verts.push(ents[++i]!);
          if (i + 1 < ents.length && ents[i + 1]!.type === "SEQEND") i++;
          if (flags & (16 | 64)) {
            skip("MESH");
            break;
          }
          const o = flags & 8 ? I : ocs(r);
          if (!o) {
            skip("outOfPlane");
            break;
          }
          const pts = verts.filter((v) => !(num(v, 70) & 16)).map((v) => ({ p: { x: num(v, 10), y: num(v, 20) }, b: flags & 8 ? 0 : num(v, 42) }));
          polyline(pts, (flags & 1) === 1, mul(m, o), layer);
          break;
        }
        case "SPLINE": {
          const flags = num(r, 70);
          const degree = num(r, 71, 3);
          const knots = nums(r, 40);
          const xs = nums(r, 10);
          const ys = nums(r, 20);
          const poles = xs.map((x, k) => ap(m, { x, y: ys[k] ?? 0 }));
          const w = nums(r, 41);
          const fx = nums(r, 11);
          const fy = nums(r, 21);
          const fit = fx.map((x, k) => ap(m, { x, y: fy[k] ?? 0 }));
          const closed = (flags & 3) !== 0;
          if (poles.length >= degree + 1 && knots.length === poles.length + degree + 1) {
            const weights = w.length === poles.length && w.some((x) => Math.abs(x - 1) > 1e-12) ? w : undefined;
            const clamped = knots.slice(0, degree + 1).every((k) => k === knots[0]) && knots.slice(-degree - 1).every((k) => k === knots.at(-1));
            const sp: DxfPrimitive = { kind: "spline", layer, poles, ...(weights ? { weights } : {}), degree, knots };
            if (clamped && !(closed && dist(poles[0]!, poles.at(-1)!) < 1e-9)) prims.push(sp);
            else prims.push({ kind: "fit", layer, points: sampleSpline(sp, closed), closed: closed || dist(poles[0]!, poles.at(-1)!) < 1e-9 });
          } else if (fit.length >= 2) prims.push({ kind: "fit", layer, points: fit, closed });
          else skip("SPLINE");
          break;
        }
        case "INSERT": {
          const b = blocks.get(str(r, 2));
          if (!b) {
            skip("INSERT");
            break;
          }
          if (depth >= MAX_DEPTH) {
            skip("INSERT");
            break;
          }
          const o = ocs(r);
          if (!o) {
            skip("outOfPlane");
            break;
          }
          const sx = num(r, 41, 1);
          const sy = num(r, 42, 1);
          const rot = (num(r, 50) * Math.PI) / 180;
          const cols = Math.max(1, num(r, 70, 1));
          const rows = Math.max(1, num(r, 71, 1));
          const R: M = { a: Math.cos(rot), b: Math.sin(rot), c: -Math.sin(rot), d: Math.cos(rot), e: num(r, 10), f: num(r, 20) };
          const S: M = { a: sx, b: 0, c: 0, d: sy, e: -sx * b.base.x, f: -sy * b.base.y };
          for (let ci = 0; ci < cols; ci++)
            for (let ri = 0; ri < rows; ri++) {
              const T: M = { ...I, e: ci * num(r, 44), f: ri * num(r, 45) };
              emitList(b.ents, mul(m, mul(o, mul(R, mul(T, S)))), layer, depth + 1);
            }
          break;
        }
        case "ATTRIB":
        case "ATTDEF":
        case "SEQEND":
        case "VERTEX":
          break;
        default:
          skip(r.type);
      }
    }
  };

  const polyline = (pts: { p: V2; b: number }[], closed: boolean, m: M, layer: string) => {
    const n = pts.length;
    const segs = closed ? n : n - 1;
    for (let k = 0; k < segs; k++) {
      const p = pts[k]!;
      const q = pts[(k + 1) % n]!;
      if (Math.abs(p.b) > 1e-12) {
        const a = bulgeArc(p.p, q.p, p.b);
        if (a) prims.push(...arcThrough(m, layer, a.c, a.r, a.a0, a.a1, false));
      } else prims.push({ kind: "line", layer, a: ap(m, p.p), b: ap(m, q.p) });
    }
  };

  emitList(model, I, null, 0);

  const counts = new Map<string, number>();
  for (const p of prims) counts.set(p.layer, (counts.get(p.layer) ?? 0) + 1);
  const layers = [...counts].map(([name, count]) => ({ name, count, hidden: layerHidden.get(name) ?? false })).sort((a, b) => a.name.localeCompare(b.name));
  return { version, insunits, unitScale: insunitsScale(insunits), layers, primitives: prims, skipped };
}

const dist = (a: V2, b: V2) => Math.hypot(a.x - b.x, a.y - b.y);

/** Point of a NURBS (de Boor on homogeneous poles). */
function nurbsAt(s: { poles: V2[]; weights?: number[]; degree: number; knots: number[] }, u: number): V2 {
  const p = s.degree;
  const n = s.poles.length;
  let k = p;
  while (k < n - 1 && u >= s.knots[k + 1]!) k++;
  const d = Array.from({ length: p + 1 }, (_, j) => {
    const q = s.poles[k - p + j]!;
    const w = s.weights?.[k - p + j] ?? 1;
    return [q.x * w, q.y * w, w];
  });
  for (let r = 1; r <= p; r++)
    for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const den = s.knots[i + p - r + 1]! - s.knots[i]!;
      const al = den === 0 ? 0 : (u - s.knots[i]!) / den;
      for (let c = 0; c < 3; c++) d[j]![c] = (1 - al) * d[j - 1]![c]! + al * d[j]![c]!;
    }
  const h = d[p]!;
  return { x: h[0]! / h[2]!, y: h[1]! / h[2]! };
}

/** Points along a spline (for unclamped or closed splines, rebuilt through these points). */
function sampleSpline(s: { poles: V2[]; weights?: number[]; degree: number; knots: number[] }, closed: boolean): V2[] {
  const u0 = s.knots[s.degree]!;
  const u1 = s.knots[s.poles.length]!;
  const count = Math.min(60, Math.max(12, s.poles.length * 2));
  const pts = Array.from({ length: count + 1 }, (_, i) => nurbsAt(s, u0 + ((u1 - u0) * i) / count));
  if (closed || dist(pts[0]!, pts[count]!) < 1e-9) pts.pop();
  return pts;
}

// --- Transform, bounds ----------------------------------------------------------------------

/** Scales then moves the curves (sketch millimetres). */
export function transformPrimitives(prims: DxfPrimitive[], scale: number, offset: V2): DxfPrimitive[] {
  const T = (p: V2): V2 => ({ x: p.x * scale + offset.x, y: p.y * scale + offset.y });
  return prims.map((p): DxfPrimitive => {
    switch (p.kind) {
      case "line":
        return { ...p, a: T(p.a), b: T(p.b) };
      case "arc":
      case "circle":
        return { ...p, c: T(p.c), r: p.r * scale };
      case "spline":
        return { ...p, poles: p.poles.map(T) };
      case "fit":
        return { ...p, points: p.points.map(T) };
    }
  });
}

const arcPt = (c: V2, r: number, a: number): V2 => ({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });

/** Bounding box of the curves (poles for splines). */
export function primitivesBounds(prims: DxfPrimitive[]): { min: V2; max: V2 } | null {
  let min = { x: Infinity, y: Infinity };
  let max = { x: -Infinity, y: -Infinity };
  const add = (p: V2) => {
    min = { x: Math.min(min.x, p.x), y: Math.min(min.y, p.y) };
    max = { x: Math.max(max.x, p.x), y: Math.max(max.y, p.y) };
  };
  for (const p of prims) {
    if (p.kind === "line") (add(p.a), add(p.b));
    else if (p.kind === "circle") (add({ x: p.c.x - p.r, y: p.c.y - p.r }), add({ x: p.c.x + p.r, y: p.c.y + p.r }));
    else if (p.kind === "arc") {
      add(arcPt(p.c, p.r, p.a0));
      add(arcPt(p.c, p.r, p.a1));
      for (let q = Math.ceil(p.a0 / (Math.PI / 2)); q * (Math.PI / 2) < p.a1; q++) add(arcPt(p.c, p.r, (q * Math.PI) / 2));
    } else if (p.kind === "spline") p.poles.forEach(add);
    else p.points.forEach(add);
  }
  return Number.isFinite(min.x) ? { min, max } : null;
}

// --- Cleanup and conversion -------------------------------------------------------------------

export interface DxfCleanupOptions {
  /** Duplicate curves and overlapping collinear lines / arcs of the same circle removed or merged. */
  duplicates: boolean;
  /** Curves shorter than `tinyLength` removed, their ends glued together. */
  tiny: boolean;
  tinyLength: number;
  /** Ends closer than `weldTolerance` welded into one point. */
  weld: boolean;
  weldTolerance: number;
  /** Consecutive collinear lines (junction of exactly two lines) merged into one. */
  collinear: boolean;
  /** Horizontal / vertical constraints on the lines that are (within 0.05°). */
  horizontalVertical: boolean;
}

export const DEFAULT_DXF_CLEANUP: DxfCleanupOptions = {
  duplicates: true,
  tiny: true,
  tinyLength: 0.05,
  weld: true,
  weldTolerance: 0.01,
  collinear: true,
  horizontalVertical: false,
};

export interface DxfImportReport {
  lines: number;
  arcs: number;
  circles: number;
  splines: number;
  /** Duplicate curves removed. */
  duplicates: number;
  /** Overlapping curves merged. */
  overlaps: number;
  /** Tiny curves removed. */
  tiny: number;
  /** Groups of distinct ends welded into one point. */
  welded: number;
  /** Lines removed by merging collinear lines. */
  collinear: number;
  /** Junctions: points shared by two curves or more (coincidences). */
  junctions: number;
  /** Horizontal / vertical constraints added. */
  hv: number;
  /** Free ends left (open contours). */
  openEnds: number;
}

/** Working curve: ends are node indices once welded. */
type W = DxfPrimitive & { dead?: boolean; ea?: number; eb?: number };

const TAU = 2 * Math.PI;

function ends(p: DxfPrimitive): [V2, V2] | null {
  switch (p.kind) {
    case "line":
      return [p.a, p.b];
    case "arc":
      return [arcPt(p.c, p.r, p.a0), arcPt(p.c, p.r, p.a1)];
    case "spline":
      return [p.poles[0]!, p.poles.at(-1)!];
    case "fit":
      return p.closed ? null : [p.points[0]!, p.points.at(-1)!];
    case "circle":
      return null;
  }
}

function length(p: DxfPrimitive): number {
  switch (p.kind) {
    case "line":
      return dist(p.a, p.b);
    case "arc":
      return p.r * (p.a1 - p.a0);
    case "circle":
      return TAU * p.r;
    case "spline":
    case "fit": {
      const pts = p.kind === "spline" ? p.poles : p.points;
      let s = 0;
      for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1]!, pts[i]!);
      return s;
    }
  }
}

/** Removes duplicates, merges overlapping collinear lines and overlapping arcs of the same circle. */
function dedupe(ws: W[], tol: number, rep: DxfImportReport): void {
  // Lines.
  let changed = true;
  const lines = ws.filter((w): w is W & { kind: "line" } => w.kind === "line");
  while (changed) {
    changed = false;
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i]!;
      if (L.dead) continue;
      const len = dist(L.a, L.b);
      if (len < 1e-12) continue;
      const u = { x: (L.b.x - L.a.x) / len, y: (L.b.y - L.a.y) / len };
      const off = (p: V2) => Math.abs((p.x - L.a.x) * u.y - (p.y - L.a.y) * u.x);
      const along = (p: V2) => (p.x - L.a.x) * u.x + (p.y - L.a.y) * u.y;
      for (let j = i + 1; j < lines.length; j++) {
        const K = lines[j]!;
        if (K.dead || off(K.a) > tol || off(K.b) > tol) continue;
        const t0 = Math.min(along(K.a), along(K.b));
        const t1 = Math.max(along(K.a), along(K.b));
        if (Math.min(t1, len) - Math.max(t0, 0) <= tol) continue; // no overlap (at most touching)
        const same = Math.abs(t0) <= tol && Math.abs(t1 - len) <= tol;
        if (same) rep.duplicates++;
        else {
          rep.overlaps++;
          const lo = Math.min(0, t0);
          const hi = Math.max(len, t1);
          const a = { x: L.a.x + u.x * lo, y: L.a.y + u.y * lo };
          const b = { x: L.a.x + u.x * hi, y: L.a.y + u.y * hi };
          L.a = a;
          L.b = b;
          changed = true;
        }
        K.dead = true;
        if (changed) break;
      }
      if (changed) break;
    }
  }
  // Arcs and circles of the same circle.
  const round = ws.filter((w): w is W & ({ kind: "arc" } | { kind: "circle" }) => !w.dead && (w.kind === "arc" || w.kind === "circle"));
  const used = new Set<W>();
  for (const r of round) {
    if (used.has(r)) continue;
    const group = round.filter((q) => !used.has(q) && dist(q.c, r.c) <= tol && Math.abs(q.r - r.r) <= tol);
    group.forEach((q) => used.add(q));
    if (group.length < 2) continue;
    const circle = group.find((q) => q.kind === "circle");
    if (circle) {
      for (const q of group) if (q !== circle) ((q.dead = true), rep.duplicates++);
      continue;
    }
    const arcs = group as (W & { kind: "arc" })[];
    const iv = arcs.map((a) => ({ s: ((a.a0 % TAU) + TAU) % TAU, w: a.a1 - a.a0, a })).sort((x, y) => x.s - y.s);
    const angTol = tol / r.r;
    const merged: { s: number; e: number; src: (typeof iv)[number][] }[] = [];
    for (const x of iv) {
      const last = merged.at(-1);
      if (last && x.s < last.e - angTol) {
        last.e = Math.max(last.e, x.s + x.w);
        last.src.push(x);
      } else merged.push({ s: x.s, e: x.s + x.w, src: [x] });
    }
    if (merged.length > 1) {
      const first = merged[0]!;
      const last = merged.at(-1)!;
      if (first.s + TAU < last.e - angTol) {
        last.e = Math.max(last.e, first.e + TAU);
        last.src.push(...first.src);
        merged.shift();
      }
    }
    for (const m of merged) {
      if (m.src.length < 2) continue;
      const keep = m.src[0]!.a;
      const dup = m.src.every((x) => Math.abs(x.w - (m.e - m.s)) <= angTol);
      for (const x of m.src.slice(1)) ((x.a.dead = true), dup ? rep.duplicates++ : rep.overlaps++);
      if (m.e - m.s >= TAU - angTol) Object.assign(keep, { kind: "circle" as const, a0: undefined, a1: undefined });
      else ((keep.a0 = m.s), (keep.a1 = m.e));
    }
  }
  // Splines and fit curves: same points within the tolerance, in either direction.
  const curves = ws.filter((w) => !w.dead && (w.kind === "spline" || w.kind === "fit"));
  const pts = (w: W) => (w.kind === "spline" ? w.poles : w.kind === "fit" ? w.points : []);
  for (let i = 0; i < curves.length; i++)
    for (let j = i + 1; j < curves.length; j++) {
      const A = curves[i]!;
      const B = curves[j]!;
      if (A.dead || B.dead || A.kind !== B.kind) continue;
      const pa = pts(A);
      const pb = pts(B);
      if (pa.length !== pb.length) continue;
      const fwd = pa.every((p, k) => dist(p, pb[k]!) <= tol);
      const bwd = !fwd && A.kind === "spline" && pa.every((p, k) => dist(p, pb[pb.length - 1 - k]!) <= tol);
      if (fwd || bwd) ((B.dead = true), rep.duplicates++);
    }
}

/**
 * Cleans the curves (sketch millimetres) and turns them into sketch geometry: connected ends share one point
 * (coincidence), spline inner poles are construction points.
 */
export function primitivesToSketch(input: DxfPrimitive[], o: DxfCleanupOptions): { geometry: SkGeometry[]; constraints: SkConstraint[]; report: DxfImportReport } {
  const rep: DxfImportReport = { lines: 0, arcs: 0, circles: 0, splines: 0, duplicates: 0, overlaps: 0, tiny: 0, welded: 0, collinear: 0, junctions: 0, hv: 0, openEnds: 0 };
  const ws: W[] = input.map((p) => JSON.parse(JSON.stringify(p)) as W);
  const weldTol = o.weld ? Math.max(o.weldTolerance, 1e-9) : 1e-6;
  if (o.duplicates) dedupe(ws, weldTol, rep);

  // Ends → nodes (union-find).
  const endPts: V2[] = [];
  const parent: number[] = [];
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (const w of ws) {
    if (w.dead) continue;
    if (o.tiny && length(w) < o.tinyLength) {
      if (w.kind !== "circle" && !(w.kind === "fit" && w.closed)) {
        const e = ends(w)!;
        const i = endPts.push(e[0]) - 1;
        const j = endPts.push(e[1]) - 1;
        parent.push(i, j);
        union(i, j);
      }
      w.dead = true;
      rep.tiny++;
      continue;
    }
    const e = ends(w);
    if (!e) continue;
    w.ea = endPts.push(e[0]) - 1;
    w.eb = endPts.push(e[1]) - 1;
    parent.push(w.ea, w.eb);
  }
  // Welding: grid of cells of the tolerance size.
  const cell = weldTol;
  const grid = new Map<string, number[]>();
  endPts.forEach((p, i) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (dist(p, endPts[j]!) <= weldTol) union(i, j);
    const k = `${cx},${cy}`;
    grid.set(k, [...(grid.get(k) ?? []), i]);
  });
  // Node positions: mean of the ends of the group.
  const members = new Map<number, number[]>();
  endPts.forEach((_, i) => {
    const r = find(i);
    members.set(r, [...(members.get(r) ?? []), i]);
  });
  const nodePos = new Map<number, V2>();
  for (const [r, ms] of members) {
    const pos = { x: ms.reduce((s, i) => s + endPts[i]!.x, 0) / ms.length, y: ms.reduce((s, i) => s + endPts[i]!.y, 0) / ms.length };
    nodePos.set(r, pos);
    if (ms.some((i) => dist(endPts[i]!, endPts[ms[0]!]!) > 1e-9)) rep.welded++;
  }
  const live = () => ws.filter((w) => !w.dead);
  for (const w of live()) if (w.ea !== undefined) ((w.ea = find(w.ea)), (w.eb = find(w.eb!)));

  // Curves whose ends now meet: arcs become circles, splines are closed, short loops dropped.
  for (const w of live()) {
    if (w.ea === undefined || w.ea !== w.eb) continue;
    if (w.kind === "line") ((w.dead = true), rep.tiny++);
    else if (w.kind === "arc") {
      if (w.a1 - w.a0 > Math.PI) Object.assign(w, { kind: "circle", ea: undefined, eb: undefined });
      else ((w.dead = true), rep.tiny++);
    } else if (w.kind === "spline" || w.kind === "fit") {
      const pts = w.kind === "spline" ? sampleSpline(w, true) : w.points.slice(0, -1);
      Object.assign(w, { kind: "fit", points: pts, closed: true, ea: undefined, eb: undefined });
    }
  }
  // Lines joining the same two nodes: duplicates.
  if (o.duplicates) {
    const seen = new Set<string>();
    for (const w of live()) {
      if (w.kind !== "line") continue;
      const k = `${Math.min(w.ea!, w.eb!)}-${Math.max(w.ea!, w.eb!)}`;
      if (seen.has(k)) ((w.dead = true), rep.duplicates++);
      else seen.add(k);
    }
  }
  // Collinear merge at nodes of exactly two lines.
  if (o.collinear) {
    const colTol = Math.max(weldTol, 1e-6);
    let again = true;
    while (again) {
      again = false;
      const inc = new Map<number, W[]>();
      for (const w of live()) if (w.ea !== undefined) for (const n of [w.ea, w.eb!]) inc.set(n, [...(inc.get(n) ?? []), w]);
      for (const [n, cs] of inc) {
        if (cs.length !== 2 || cs[0]!.kind !== "line" || cs[1]!.kind !== "line") continue;
        const [A, B] = cs as [W, W];
        const oa = A.ea === n ? A.eb! : A.ea!;
        const ob = B.ea === n ? B.eb! : B.ea!;
        if (oa === ob) continue;
        const P = nodePos.get(oa)!;
        const Q = nodePos.get(ob)!;
        const N = nodePos.get(n)!;
        const len = dist(P, Q);
        if (len < 1e-12) continue;
        const off = Math.abs((N.x - P.x) * (Q.y - P.y) - (N.y - P.y) * (Q.x - P.x)) / len;
        const t = ((N.x - P.x) * (Q.x - P.x) + (N.y - P.y) * (Q.y - P.y)) / (len * len);
        if (off > colTol || t <= 0 || t >= 1) continue;
        A.ea = oa;
        A.eb = ob;
        B.dead = true;
        rep.collinear++;
        again = true;
        break;
      }
    }
  }

  // Geometry.
  const geometry: SkGeometry[] = [];
  const constraints: SkConstraint[] = [];
  const nodeId = new Map<number, string>();
  const nodeUse = new Map<number, number>();
  const node = (n: number): string => {
    nodeUse.set(n, (nodeUse.get(n) ?? 0) + 1);
    let id = nodeId.get(n);
    if (!id) {
      id = newId();
      const p = nodePos.get(n)!;
      geometry.push({ id, type: "point", x: p.x, y: p.y });
      nodeId.set(n, id);
    }
    return id;
  };
  const point = (p: V2, construction = false): string => {
    const id = newId();
    geometry.push({ id, type: "point", x: p.x, y: p.y, ...(construction ? { construction: true } : {}) });
    return id;
  };
  const HV = Math.tan((0.05 * Math.PI) / 180);
  for (const w of live()) {
    switch (w.kind) {
      case "line": {
        const id = newId();
        const p1 = node(w.ea!);
        const p2 = node(w.eb!);
        geometry.push({ id, type: "line", p1, p2 });
        rep.lines++;
        if (o.horizontalVertical) {
          const a = nodePos.get(w.ea!)!;
          const b = nodePos.get(w.eb!)!;
          const dx = Math.abs(b.x - a.x);
          const dy = Math.abs(b.y - a.y);
          if (dy <= HV * dx) (constraints.push({ id: newId(), type: "horizontal", a: id }), rep.hv++);
          else if (dx <= HV * dy) (constraints.push({ id: newId(), type: "vertical", a: id }), rep.hv++);
        }
        break;
      }
      case "arc": {
        const c = point(w.c);
        geometry.push({ id: newId(), type: "arc", c, start: node(w.ea!), end: node(w.eb!) });
        rep.arcs++;
        break;
      }
      case "circle":
        geometry.push({ id: newId(), type: "circle", c: point(w.c), r: w.r });
        rep.circles++;
        break;
      case "spline": {
        const n = w.poles.length;
        const poles = w.poles.map((p, i) => (i === 0 ? node(w.ea!) : i === n - 1 ? node(w.eb!) : point(p, true)));
        const knots: number[] = [];
        const mults: number[] = [];
        for (const k of w.knots) {
          if (knots.length && Math.abs(k - knots.at(-1)!) < 1e-12) mults[mults.length - 1]!++;
          else (knots.push(k), mults.push(1));
        }
        geometry.push({ id: newId(), type: "bspline", poles, degree: w.degree, ...(w.weights ? { weights: w.weights } : {}), knots, mults });
        rep.splines++;
        break;
      }
      case "fit": {
        const fit = interpolate(w.points, w.closed);
        if (!fit) break;
        const n = fit.poles.length;
        const poles = fit.poles.map((p, i) => (!w.closed && i === 0 ? node(w.ea!) : !w.closed && i === n - 1 ? node(w.eb!) : point(p, true)));
        geometry.push({ id: newId(), type: "bspline", poles, degree: fit.degree, ...(w.closed ? { periodic: true } : {}) });
        rep.splines++;
        break;
      }
    }
  }
  for (const u of nodeUse.values()) {
    if (u >= 2) rep.junctions++;
    else rep.openEnds++;
  }
  return { geometry, constraints, report: rep };
}

export interface DxfImportOptions extends DxfCleanupOptions {
  /** Layers to import (null: all). */
  layers: string[] | null;
  /** Millimetres per drawing unit. */
  scale: number;
  /** Translation after scaling (sketch millimetres). */
  offset: V2;
}

/** Curves of the chosen layers, scaled and moved, then cleaned and converted. */
export function dxfToSketch(d: DxfDrawing, o: DxfImportOptions): { geometry: SkGeometry[]; constraints: SkConstraint[]; report: DxfImportReport } {
  const prims = d.primitives.filter((p) => !o.layers || o.layers.includes(p.layer));
  return primitivesToSketch(transformPrimitives(prims, o.scale, o.offset), o);
}
