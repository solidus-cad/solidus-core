import { createEffect, createSignal, on } from "solid-js";
import { unwrap } from "solid-js/store";
import { evaluate, type Feature, type MeshPayload } from "@solidus-cad/sdk";
import type { SnapPoint, Viewer } from "@solidus-cad/viewer";
import { editingFeature, parameterScope, setFeatureParam, setVertexLimit, state } from "./store.ts";
import { frameOf, sketchSegments } from "./sketch/segments.ts";
import { isInch, lenExpr } from "./units.ts";
import { analyzeProfiles } from "@solidus-cad/sketch";

/**
 * Length of an extrusion following the pointer (automatic mode, the default for a new extrusion, and for a new base
 * flange of an open profile in sheet metal): while the
 * feature is being created, the length follows the pointer along the extrusion direction; a vertex, an edge or a face
 * under the pointer is highlighted and gives the exact length up to it. A click fixes the length (the pointer no longer
 * changes it); the panel can turn the mode on again, and typing a length turns it off. A click on a vertex sets the
 * limit « up to a vertex » (extrusions): the length then follows the vertex when the model changes, and another
 * vertex clicked replaces it.
 *
 * Edge flange (sheet metal): once an edge is picked, the length of the straight part and the side of the bend follow
 * the pointer, at the angle of the panel; an edge under the pointer is still picked (added or removed) by a click, a
 * vertex clicked gives the limit « up to a vertex », a click elsewhere fixes the length and the side.
 */

type V3 = [number, number, number];

/**
 * Features whose length can follow the pointer: `depth` parameter, mode parameter (its one-sided and mid-plane values)
 * and whether `reverse` flips the direction (extrusions) or something else (sheet metal: material side).
 */
const TRACKED: Record<string, { mode: string; one: string; mid: string; reverse: boolean; openProfile?: boolean; vertex?: boolean }> = {
  extrude: { mode: "mode", one: "blind", mid: "symmetric", reverse: true, vertex: true },
  thinExtrude: { mode: "mode", one: "blind", mid: "symmetric", reverse: true, vertex: true },
  twistExtrude: { mode: "mode", one: "blind", mid: "symmetric", reverse: true },
  // Base flange of an open profile (bent sheet): extruded along the normal of its sketch.
  sheetBase: { mode: "depthMode", one: "oneSide", mid: "symmetric", reverse: false, openProfile: true },
};

/** Edge flange: length of the straight part and side of the bend (`direction`), see `flangeAxes`. */
const FLANGE = "edgeFlange";

const [follow, setFollow] = createSignal(false);
export { follow as trackFollow };
export const setTrackFollow = (on: boolean) => setFollow(on);

/** The edited feature can follow the pointer (extrusion with a length). */
export function trackable(): boolean {
  const f = editingFeature();
  if (f?.type === FLANGE) return (f.params.lengthMode ?? "length") === "length" && !!f.refs?.some((r) => r.kind === "edge" && !r.group);
  const spec = f && TRACKED[f.type];
  if (!f || !spec) return false;
  const mode = f.params[spec.mode] ?? spec.one;
  if (mode !== spec.one && mode !== spec.mid) return false;
  // Closed contour of a base flange: a flat sheet, without depth.
  const info = spec.openProfile ? state.sketchInfos[f.params.sketch ?? ""] : null;
  return !info || !analyzeProfiles(info.geometry).regions.length;
}

/** Parameter of the limit of the edited feature that takes the value « upToVertex », null: no such limit. */
function vertexModeKey(f: Feature | null | undefined): string | null {
  if (!f) return null;
  if (f.type === FLANGE) return "lengthMode";
  return TRACKED[f.type]?.vertex ? "mode" : null;
}

/** Length parameter followed by the pointer. */
const lengthKey = (f: Feature | null | undefined) => (f?.type === FLANGE ? "length" : "depth");

/** The edited feature is limited « up to a vertex » (a click on another vertex replaces it). */
function vertexMode(): boolean {
  const f = editingFeature();
  const key = vertexModeKey(f);
  return !!f && !!key && f.params[key] === "upToVertex";
}

/** Click on a vertex: associative limit « up to a vertex ». */
function pickVertex(v: Viewer, p: SnapPoint | null): boolean {
  const key = vertexModeKey(editingFeature());
  if (!key || p?.kind !== "vertex") return false;
  const ref = v.vertexRefAt(p.point);
  if (!ref) return false;
  pending = null;
  setVertexLimit(ref, key);
  return true;
}

/**
 * Depth last written by the tracking (or the initial one): a different depth comes from the panel (typed), which
 * stops the tracking.
 */
let written: string | null = null;
/**
 * Values waiting for the end of the recomputation in progress (the preview is not recomputed more than once at a
 * time): the length, then the side (`reverse` of the extrusions, `direction` of the edge flange).
 */
let pending: { length: string; side?: [string, string, string] } | null = null;

function write(v: { length: string; side?: [key: string, value: string, fallback: string] }): void {
  if (state.kernel === "busy") {
    pending = v;
    return;
  }
  const f = editingFeature();
  if (!f) return;
  written = v.length;
  if (v.side && (f.params[v.side[0]] ?? v.side[2]) !== v.side[1]) setFeatureParam(v.side[0], v.side[1]);
  if (f.params[lengthKey(f)] !== v.length) setFeatureParam(lengthKey(f), v.length);
}

/** Extrusion axis: through the center of the profile, along the normal of its sketch plane. */
function axis(): { c: V3; n: V3 } | null {
  const f = editingFeature();
  const sketchId = f?.params.sketch;
  if (!sketchId) return null;
  const frame = frameOf(unwrap(state.doc), sketchId);
  if (!frame) return null;
  const n: V3 = [frame.normal.x, frame.normal.y, frame.normal.z];
  const info = state.sketchInfos[sketchId];
  const pts: number[] = [];
  if (info) sketchSegments(info.geometry, frame, pts);
  if (!pts.length) return { c: [frame.origin.x, frame.origin.y, frame.origin.z], n };
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k]!, pts[i + k]!);
      hi[k] = Math.max(hi[k]!, pts[i + k]!);
    }
  return { c: [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2], n };
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * Signed distance along the axis from the sketch plane: up to the snapped point, otherwise to the point of the axis
 * closest to the pointer ray (rounded to a step that grows with the length); seen along the axis, the distance from
 * the pointer to the axis.
 */
export function trackDistance(a: { c: V3; n: V3 }, p: SnapPoint | null, ray: { origin: V3; dir: V3 }): number {
  if (p) return dot(sub(p.point, a.c), a.n);
  const b = dot(a.n, ray.dir);
  const denom = 1 - b * b;
  const w = sub(a.c, ray.origin);
  let t: number;
  if (denom < 1e-2) {
    // Seen along the axis (view facing the sketch): distance from the pointer to the axis.
    const along = dot(w, ray.dir);
    t = Math.hypot(w[0] - along * ray.dir[0], w[1] - along * ray.dir[1], w[2] - along * ray.dir[2]);
  } else t = (b * dot(ray.dir, w) - dot(a.n, w)) / denom;
  return roundLength(t);
}

/** Length rounded to a step that grows with it (1/16 in in inches). */
function roundLength(t: number): number {
  const step = isInch() ? 25.4 / 16 : Math.abs(t) < 2 ? 0.1 : Math.abs(t) < 20 ? 0.5 : 1;
  return Math.round(t / step) * step;
}

const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** Component of `a` across the unit directions `dirs`. */
const across = (a: V3, ...dirs: V3[]): V3 => dirs.reduce((r, d) => add(r, d, -dot(r, d)), a);

/** Terms of an edge name `e(A|B)` (the face names contain brackets and bars themselves). */
export function edgeFaces(name: string): string[] {
  if (!name.startsWith("e(") || !name.endsWith(")")) return [];
  const out: string[] = [];
  let depth = 0;
  let from = 2;
  for (let i = 2; i < name.length - 1; i++) {
    const c = name[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "|" && depth === 0) {
      out.push(name.slice(from, i));
      from = i + 1;
    }
  }
  out.push(name.slice(from, name.length - 1));
  return out;
}

/** Points of the mesh edge `e` (polyline). */
function edgePoints(m: Readonly<MeshPayload>, e: number): V3[] {
  const start = m.edgeGroups[e * 3]!;
  const count = m.edgeGroups[e * 3 + 1]!;
  const out: V3[] = [];
  for (let k = start; k < start + count; k++) out.push([m.edges[k * 3]!, m.edges[k * 3 + 1]!, m.edges[k * 3 + 2]!]);
  return out;
}

/**
 * Geometry of the first flange of the edited edge flange, read from the preview: the bend starts on the sheet along
 * two lines (edges between the bend and the faces of the sheet), one on the face carrying the picked edge (its name is
 * in the name of the edge). `q`: middle of that line, `u` its direction, `n` normal of the sheet towards that face,
 * `w` across the edge out of the material (the bend lies there). Each side of the bend (same, opposite): start of the
 * straight part and its direction, as computed by the kernel (core/part/sheetmetal.cpp, bendFrom).
 */
export function flangeAxes(
  m: Readonly<MeshPayload>,
  id: string,
  angleDeg: number,
  radius: number,
): { same: { c: V3; n: V3 }; opposite: { c: V3; n: V3 } } | null {
  const names = m.names;
  if (!names) return null;
  const own = `${id}/`;
  const bendOf = (face: string) => (face.startsWith(`${own}bend(`) ? face.slice(own.length + 5, face.lastIndexOf(")")) : null);
  let key: string | null = null;
  const lines: { sheetFace: string; pts: V3[] }[] = [];
  for (let e = 0; e < m.edgeGroups.length / 3; e++) {
    const faces = edgeFaces(names.edges[m.edgeGroups[e * 3 + 2]!] ?? "");
    if (faces.length !== 2) continue;
    const k = faces.map(bendOf);
    const i = k[0] !== null ? 0 : k[1] !== null ? 1 : -1;
    const other = faces[1 - i];
    if (i < 0 || !other || other.startsWith(own)) continue;
    key ??= k[i]!;
    if (k[i] === key) lines.push({ sheetFace: other, pts: edgePoints(m, e) });
  }
  if (!key) return null;
  const terms = edgeFaces(key);
  const top = lines.find((l) => terms.includes(l.sheetFace));
  const bottom = lines.find((l) => !terms.includes(l.sheetFace));
  if (!top || !bottom || top.pts.length < 2 || !bottom.pts.length) return null;
  const a = top.pts[0]!;
  const b = top.pts[top.pts.length - 1]!;
  const u = unit(sub(b, a));
  const q: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const toTop = across(sub(q, bottom.pts[0]!), u);
  const T = len(toTop);
  if (T < 1e-6) return null;
  const n = unit(toTop);
  // The bend lies beyond the edge: mean of the points of its faces.
  const pts: number[] = [];
  for (let f = 0; f < m.faceGroups.length / 3; f++) {
    if (bendOf(names.faces[m.faceGroups[f * 3 + 2]!] ?? "") !== key) continue;
    const start = m.faceGroups[f * 3]!;
    for (let k = start; k < start + m.faceGroups[f * 3 + 1]!; k++) pts.push(m.indices[k]!);
  }
  if (!pts.length) return null;
  let c: V3 = [0, 0, 0];
  for (const i of pts) c = add(c, [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!], 1 / pts.length);
  const out = across(sub(c, q), u, n);
  if (len(out) < 1e-9) return null;
  const w = unit(out);
  const th = (angleDeg * Math.PI) / 180;
  const [cs, sn] = [Math.cos(th), Math.sin(th)];
  const R = radius;
  // Towards the face of the edge: centre q + nR; on the other side: centre q − n(T + R).
  const same = { c: add(add(add(q, n, R), w, R * sn), n, -R * cs), n: add(add([0, 0, 0], w, cs), n, sn) };
  const r2 = T + R;
  const opposite = { c: add(add(add(q, n, -r2), w, r2 * sn), n, r2 * cs), n: add(add([0, 0, 0], w, cs), n, -sn) };
  return { same, opposite };
}

/** Position along the axis (from its point `c`) closest to the snapped point or to the ray, and distance to the axis. */
function along(a: { c: V3; n: V3 }, p: SnapPoint | null, ray: { origin: V3; dir: V3 }): { t: number; dist: number } | null {
  if (p) {
    const t = dot(sub(p.point, a.c), a.n);
    return { t, dist: len(across(sub(p.point, a.c), a.n)) };
  }
  const b = dot(a.n, ray.dir);
  const denom = 1 - b * b;
  if (denom < 1e-2) return null;
  const w = sub(a.c, ray.origin);
  const t = (b * dot(ray.dir, w) - dot(a.n, w)) / denom;
  const s = (dot(ray.dir, w) - b * dot(a.n, w)) / denom;
  return { t, dist: len(sub(add(a.c, a.n, t), add(ray.origin, ray.dir, s))) };
}

/** Value of an expression of the edited feature (mm, degrees), NaN if it does not evaluate. */
function valueOf(expr: string | undefined, fallback: number): number {
  if (expr === undefined || expr === "") return fallback;
  try {
    return evaluate(expr, parameterScope());
  } catch {
    return NaN;
  }
}

/** Inner bend radius of the sheet: that of the last base flange before the edited feature. */
function sheetRadius(id: string): number {
  const fs = state.doc.features;
  const at = fs.findIndex((x) => x.id === id);
  for (let i = (at < 0 ? fs.length : at) - 1; i >= 0; i--) if (fs[i]!.type === "sheetBase" || fs[i]!.type === "sheetFromSolid") return valueOf(fs[i]!.params.radius, 2);
  return NaN;
}

/** Edge flange: the side whose axis passes closest to the pointer (beyond the bend) and the length up to it. */
function applyFlange(v: Viewer, f: Feature, snap: SnapPoint | null, ray: { origin: V3; dir: V3 }): boolean {
  // The faces and edges of the sheet itself are everywhere under the flange: only points (vertices, middles, centres).
  const p = snap && snap.kind !== "face" && snap.kind !== "edge" ? snap : null;
  const m = v.meshShown();
  const angle = valueOf(f.params.angle, 90);
  const radius = sheetRadius(f.id);
  if (!m || !Number.isFinite(angle) || !Number.isFinite(radius)) return false;
  const axes = flangeAxes(m, f.id, angle, radius);
  if (!axes) return false;
  const sides = [
    { a: axes.same, value: "same" },
    { a: axes.opposite, value: "opposite" },
  ];
  let best: { t: number; dist: number; value: string } | null = null;
  for (const s of sides) {
    const h = along(s.a, p, ray);
    if (h && h.t > 1e-3 && (!best || h.dist < best.dist)) best = { ...h, value: s.value };
  }
  if (!best) return false;
  const t = p ? best.t : roundLength(best.t);
  if (t < 1e-3) return false;
  write({ length: lenExpr(t), side: ["direction", best.value, "same"] });
  return true;
}

function apply(v: Viewer, p: SnapPoint | null, ray: { origin: V3; dir: V3 }): boolean {
  const f = editingFeature();
  if (f?.type === FLANGE) return applyFlange(v, f, p, ray);
  const a = axis();
  if (!f || !a) return false;
  const t = trackDistance(a, p, ray);
  if (Math.abs(t) < 1e-3) return false;
  const spec = TRACKED[f.type]!;
  if ((f.params[spec.mode] ?? spec.one) === spec.mid) write({ length: lenExpr(2 * Math.abs(t)) });
  else if (spec.reverse) write({ length: lenExpr(Math.abs(t)), side: ["reverse", t < 0 ? "yes" : "no", "no"] });
  // One side only, along the normal.
  else if (t > 0) write({ length: lenExpr(t) });
  else return false;
  return true;
}

export function bindExtrudeTrack(v: Viewer): void {
  // A new extrusion starts in the automatic mode; another edit (existing feature) does not.
  createEffect(
    on(
      () => state.editing?.featureId,
      () => {
        written = null;
        pending = null;
        // The feature is added to the document just after: its type is checked by `trackable()`.
        setFollow(!!state.editing?.isNew);
      },
    ),
  );
  // Recomputation done: the last position waiting is applied.
  createEffect(() => {
    if (state.kernel !== "ready" || !pending) return;
    const p = pending;
    pending = null;
    write(p);
  });
  // Length typed in the panel: the pointer no longer changes it.
  createEffect(() => {
    const f = editingFeature();
    const d = f?.params[lengthKey(f)];
    if (d === undefined) return;
    if (written === null) written = d;
    else if (follow() && d !== written && !pending) setFollow(false);
  });
  createEffect(() => {
    const f = editingFeature();
    const tracking = follow() && trackable();
    const vertices = vertexMode();
    v.setTrackPicking(
      (tracking || vertices) && f
        ? {
            exclude: f.id,
            // Edge flange: the edges stay pickable (added or removed by a click).
            edges: f.type === FLANGE,
            // « Up to a vertex »: the pointer only shows the vertices; the length comes from the one clicked.
            move: (p, ray) => void (tracking && apply(v, p, ray)),
            click: (p, ray) => {
              if (pickVertex(v, p) || (tracking && apply(v, p, ray))) setFollow(false);
            },
          }
        : null,
    );
  });
}
