import { unwrap } from "solid-js/store";
import type { AssemblyDocument, ComponentPattern, GeomRef, MeshPayload } from "@solidus-cad/sdk";
import { abscissaOf, chainPolylines, planeNormalOf } from "@solidus-cad/assembly";
import { edgePoints, edgeRef, matchRef, type MatePick } from "@solidus-cad/viewer";

/**
 * Path of a curve pattern given by edges of a part of the assembly: the edges are found again in the
 * part mesh (topological name, else geometry), chained end to end; start point picked on the path.
 */

type V3 = [number, number, number];

const pointOf = (m: number[], p: V3): V3 => [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as V3;

/** Point `p` (world) in the frame of the rigid matrix `m`. */
const localOf = (m: number[], p: V3): V3 => {
  const d = [p[0] - m[12]!, p[1] - m[13]!, p[2] - m[14]!];
  return [0, 1, 2].map((i) => m[i * 4]! * d[0]! + m[i * 4 + 1]! * d[1]! + m[i * 4 + 2]! * d[2]!) as V3;
};

/** Occurrence carrying the path of a curve pattern (edges or skeleton sketch). */
const pathComponent = (p: ComponentPattern) => (p.path === "edges" ? p.edges?.component : p.sketch?.component);


/** Edge of the mesh designated by a reference (-1: not found). */
function edgeIndex(mesh: MeshPayload, ref: GeomRef): number {
  return matchRef(mesh, ref, Math.max(ref.size * 0.05, 1e-3));
}

/** Polyline of the picked edges, in the part frame (null: part not computed or no edge found). */
export function resolveEdgePath(edges: GeomRef[], mesh: MeshPayload | null): { polyline: V3[]; closed: boolean; planeNormal?: V3 } | null {
  if (!mesh || !edges.length) return null;
  const pieces = edges.flatMap((r) => {
    const e = edgeIndex(mesh, r);
    return e >= 0 ? [edgePoints(mesh, e).map((v) => [v.x, v.y, v.z] as V3)] : [];
  });
  const size = Math.max(...edges.map((r) => r.size), 1);
  const chain = chainPolylines(pieces, Math.max(size * 1e-4, 1e-4));
  if (!chain) return null;
  const n = planeNormalOf(chain.polyline);
  return { ...chain, ...(n ? { planeNormal: n } : {}) };
}

/** Edge picked in the view: added to the path, or removed if already there; another part restarts the path. */
export function toggleEdge(p: ComponentPattern, pick: MatePick, mesh: MeshPayload | null): void {
  if (!mesh || pick.element !== "edge" || pick.index < 0) return;
  const ref = edgeRef(mesh, pick.index);
  const cur = p.edges && p.edges.component === pick.key ? p.edges.edges : [];
  const same = cur.findIndex((r) => edgeIndex(mesh, r) === pick.index);
  const edges = same >= 0 ? cur.filter((_, i) => i !== same) : [...cur, JSON.parse(JSON.stringify(ref)) as GeomRef];
  // Another part: the old start point is no longer on the path.
  if (p.edges && p.edges.component !== pick.key && p.start && p.start.component !== pick.key) p.start = null;
  p.edges = edges.length ? { component: pick.key, edges } : null;
}

/** World polyline of the path of a curve pattern (resolved geometry), null if unknown. */
export function pathWorld(p: ComponentPattern, matrix: (key: string) => number[] | null): V3[] | null {
  const src = pathComponent(p);
  const m = src ? matrix(src) : null;
  const res = p.resolved?.polyline;
  return m && res && res.length >= 2 ? res.map((q) => pointOf(m, q as V3)) : null;
}

/**
 * Start point picked in the view (snapped point of an occurrence, in its frame). On an open path, the direction
 * is chosen so the copies go towards the longer side.
 */
export function setStart(p: ComponentPattern, start: { component: string; p: V3 }, matrix: (key: string) => number[] | null): boolean {
  const m = matrix(start.component);
  if (!m) return false;
  // Kept in the frame of the part carrying the path: the point may have been snapped on another occurrence
  // (a copy of this very pattern lying on the path, for instance).
  const world = pointOf(m, start.p);
  const src = pathComponent(p);
  const sm = src ? matrix(src) : null;
  if (!src || !sm) return false;
  p.start = { component: src, p: localOf(sm, world) };
  const pts = pathWorld(p, matrix);
  if (pts && !p.resolved?.closed) {
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1], pts[i]![2] - pts[i - 1]![2]);
    p.reverse = abscissaOf(pts, world) > total / 2 || undefined;
  }
  return true;
}

/**
 * Marks of the path being edited, in world coordinates: the path, the start point and an arrow giving the
 * direction of the copies. `size`: arrow length.
 */
export function pathMarks(p: ComponentPattern, matrix: (key: string) => number[] | null, size: number): { points: V3[]; segments: [V3, V3][] } {
  let pts = pathWorld(p, matrix);
  if (!pts) return { points: [], segments: [] };
  if (p.reverse) pts = [...pts].reverse();
  const segments: [V3, V3][] = [];
  for (let i = 1; i < pts.length; i++) segments.push([pts[i - 1]!, pts[i]!]);
  const sm = p.start ? matrix(p.start.component) : null;
  const startW = p.start && sm ? pointOf(sm, p.start.p) : pts[0]!;
  // Point of the path closest to the start, and tangent there.
  const s0 = abscissaOf(pts, startW);
  let acc = 0;
  let at: V3 = pts[0]!;
  let t: V3 = [1, 0, 0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...d);
    if (l <= 0) continue;
    if (acc + l >= s0 - 1e-9 || i === pts.length - 1) {
      const k = Math.max(0, Math.min(1, (s0 - acc) / l));
      at = [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
      t = [d[0] / l, d[1] / l, d[2] / l];
      break;
    }
    acc += l;
  }
  // Arrow: shaft along the tangent, two barbs.
  const tip: V3 = [at[0] + t[0] * size, at[1] + t[1] * size, at[2] + t[2] * size];
  const side: V3 = Math.abs(t[2]) < 0.9 ? [-t[1], t[0], 0] : [0, -t[2], t[1]];
  const sl = Math.hypot(...side) || 1;
  const barb = (k: number): V3 => [tip[0] - t[0] * size * 0.3 + (side[0] / sl) * size * 0.18 * k, tip[1] - t[1] * size * 0.3 + (side[1] / sl) * size * 0.18 * k, tip[2] - t[2] * size * 0.3 + (side[2] / sl) * size * 0.18 * k];
  segments.push([at, tip], [tip, barb(1)], [tip, barb(-1)]);
  return { points: [at], segments };
}

/** Occurrences whose edges can carry the path of pattern `p`: not its own copies. */
export function pathAccepts(a: AssemblyDocument | null | undefined, p: ComponentPattern, key: string): boolean {
  const top = key.split("/")[0]!;
  const c = a?.components.find((x) => x.id === top);
  return !!c && c.pattern?.id !== p.id;
}

/** Path edges of a pattern, resolved again from the meshes (before each solve). */
export function refreshEdgePath(p: ComponentPattern, partOf: (key: string) => string | undefined, meshOf: (partId: string) => MeshPayload | null): void {
  if (p.kind !== "curve" || p.path !== "edges") return;
  const partId = p.edges ? partOf(p.edges.component) : undefined;
  const mesh = partId ? meshOf(partId) : null;
  if (p.edges && !mesh) return; // part not computed yet: the last geometry is kept
  const r = p.edges ? resolveEdgePath(unwrap(p.edges).edges, mesh) : null;
  const next = r ? { polyline: r.polyline, closed: r.closed, ...(r.planeNormal ? { planeNormal: r.planeNormal } : {}) } : {};
  if (JSON.stringify(next) !== JSON.stringify(p.resolved ?? {})) p.resolved = next;
}
