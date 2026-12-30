import { createSignal } from "solid-js";
import { unwrap } from "solid-js/store";
import {
  newId,
  publishedParameter,
  sketch3DSegments,
  uniqueInterfaceName,
  type GeomRef,
  type MateRefKind,
  type MateTopo,
  type MeshPayload,
  type PartDocument,
  type PartInterface,
  type PartInterfaceKind,
  type PartInterfaceRef,
  type SketchSolveInfo,
} from "@solidus-cad/sdk";
import { edgePoints, edgeRef, locateNamed, nameOf, type AnalysisOverlay, type SnapPoint } from "@solidus-cad/viewer";
import { lang, t, type TKey } from "./i18n.ts";
import { frameOf, sketch3DOf, sketchPoints, sketchSegments, skeletonEntities } from "./sketch/segments.ts";
import { commitAnnotation, consumedSketches, getViewer, onPartRecomputed, setMessage, state } from "./store.ts";

/**
 * Published interfaces of a part (PartDocument.interfaces): resolution against the recomputed part, and the actions
 * of the Interfaces section of the part tree. The assembly resolves the interfaces of its occurrences the same way
 * (workspace.ts, before each solve).
 */

type V3 = [number, number, number];

/**
 * Interface resolved in its part (part frame): constraint geometry, or value of a parameter; otherwise why it does
 * not resolve: "missing" (element, plane or parameter gone), "nogeom" (element present but neither plane, axis nor
 * point), "pending" (part not computed yet, or kernel without naming).
 */
export type IfaceResolution =
  | { ok: true; kind: MateRefKind; p: V3; d: V3; element?: "face" | "edge" | "vertex"; index?: number }
  | { ok: true; kind: "param"; value: number }
  | { ok: true; kind: "body"; body: string }
  | { ok: false; reason: "missing" | "nogeom" | "pending" };

const hasName = (m: MeshPayload, topo: MateTopo) => (topo.element === "face" ? m.names?.faces : m.names?.edges)?.includes(topo.name) ?? false;

/** Resolves an interface of `doc` against its mesh and its solved sketches (last recompute). */
export function resolveInterface(doc: PartDocument, iface: PartInterface, mesh: MeshPayload | null | undefined, sketches: Record<string, SketchSolveInfo> | undefined): IfaceResolution {
  const ref = iface.ref;
  if (iface.kind === "body") {
    // A body: present in the last recompute (identifier of the feature that created it).
    if (!mesh) return { ok: false, reason: "pending" };
    return ref.body && mesh.bodies?.some((b) => b.id === ref.body) ? { ok: true, kind: "body", body: ref.body } : { ok: false, reason: mesh.bodies ? "missing" : "pending" };
  }
  if (iface.kind === "param") {
    const r = publishedParameter(doc, iface.id);
    return r.ok ? { ok: true, kind: "param", value: r.value } : { ok: false, reason: "missing" };
  }
  if (ref.topo) {
    if (!mesh) return { ok: false, reason: "pending" };
    const hit = locateNamed(ref.topo, mesh);
    if (hit === undefined) return { ok: false, reason: "pending" };
    if (!hit) return { ok: false, reason: hasName(mesh, ref.topo) ? "nogeom" : "missing" };
    // An axis published on a circular edge: the axis of the circle (its center, its normal).
    const kind: MateRefKind = iface.kind === "axis" && hit.kind === "point" && hit.element === "edge" ? "axis" : hit.kind;
    return { ok: true, kind, p: hit.p, d: hit.d, element: hit.element, index: hit.index };
  }
  if (ref.sketch && ref.entity) {
    const base = /^@(XY|XZ|YZ)$/.test(ref.sketch);
    if (!base && !sketches) return { ok: false, reason: "pending" };
    // Point of a sketch (2D or 3D): its position in the part frame.
    const pt = iface.kind === "point" ? sketchPoints(unwrap(doc), sketches ?? {}, (f) => f.id === ref.sketch).find((x) => x.entity === ref.entity) : undefined;
    const e = pt ? { kind: "point" as const, p: pt.p, d: [0, 0, 1] as V3 } : iface.kind === "point" ? undefined : skeletonEntities(unwrap(doc), sketches ?? {}, lang()).find((x) => x.sketch === ref.sketch && x.entity === ref.entity);
    if (!e) {
      // A sketch not solved yet: wait; a plane or sketch removed (or suppressed): missing.
      const f = doc.features.find((x) => x.id === ref.sketch);
      return { ok: false, reason: f?.type === "sketch" && !f.suppressed && !sketches?.[f.id] ? "pending" : "missing" };
    }
    return { ok: true, kind: e.kind, p: [...e.p], d: [...e.d] };
  }
  return { ok: false, reason: "missing" };
}

/** Icon of an interface kind (tree rows). */
export const IFACE_ICONS: Record<PartInterfaceKind, string> = { face: "▰", edge: "╱", vertex: "•", axis: "⊙", plane: "▱", sketch: "✎", point: "∙", param: "#", body: "⬚" };

/** Label of an interface kind. */
export const ifaceKindLabel = (k: PartInterfaceKind) => t(`iface.kind.${k}` as TKey);

/** Short text of a resolution failure. */
export const ifaceProblem = (r: IfaceResolution) => (r.ok ? "" : t(r.reason === "nogeom" ? "iface.nogeom" : r.reason === "pending" ? "iface.pending" : "iface.missing"));

// --- Active part ---------------------------------------------------------------------------------------------

/** Last complete mesh of the active part (not the state before a feature being edited). */
const [partMesh, setPartMesh] = createSignal<MeshPayload | null>(null, { equals: false });
onPartRecomputed((r) => {
  if (!r.bodiesBefore) setPartMesh(r.mesh ?? null);
});
/** Last complete mesh of the active part (null before the first recompute). */
export const activePartMesh = (): MeshPayload | null => partMesh();

/** Interfaces of the active part, resolved (refreshed on each recompute). */
export function partInterfaces(): { iface: PartInterface; res: IfaceResolution }[] {
  const mesh = partMesh();
  const doc = state.doc;
  void state.sketchInfos;
  return (doc.interfaces ?? []).map((iface) => ({ iface, res: resolveInterface(doc, iface, mesh, state.sketchInfos) }));
}

/** Publishes an element of the active part; returns the new interface (null: the name is already taken). */
export function publishInterface(kind: PartInterfaceKind, ref: PartInterfaceRef, name?: string, note?: string): PartInterface | null {
  const doc = state.doc;
  const wanted = name?.trim();
  if (wanted && (doc.interfaces ?? []).some((i) => i.name.toLowerCase() === wanted.toLowerCase())) return null;
  const iface: PartInterface = { id: newId(), name: wanted || uniqueInterfaceName(doc, t(`iface.kind.${kind}` as TKey)), kind, ref: structuredClone(ref), ...(note ? { note } : {}) };
  commitAnnotation((d) => {
    d.interfaces = [...(d.interfaces ?? []), iface];
  });
  return iface;
}

/** Renames an interface; false if the name is empty or already used by another interface of the part. */
export function renameInterface(id: string, name: string): boolean {
  const n = name.trim();
  const list = state.doc.interfaces ?? [];
  if (!n || list.some((i) => i.id !== id && i.name.toLowerCase() === n.toLowerCase())) {
    if (n) setMessage(t("iface.nameTaken").replace("{name}", n));
    return false;
  }
  if (list.find((i) => i.id === id)?.name === n) return true;
  commitAnnotation((d) => {
    const i = d.interfaces?.find((x) => x.id === id);
    if (i) i.name = n;
  });
  return true;
}

export function deleteInterface(id: string): void {
  commitAnnotation((d) => {
    d.interfaces = (d.interfaces ?? []).filter((i) => i.id !== id);
    if (!d.interfaces.length) delete d.interfaces;
  });
}

/** Element of the active part designated from the current selection (face, plane, sketch); null if none. */
export function selectionInterface(): { kind: PartInterfaceKind; ref: PartInterfaceRef; name?: string } | null {
  const mesh = getViewer()?.meshShown() ?? null;
  const face = state.selection[0];
  if (face && mesh) {
    const name = nameOf(mesh, "face", face.index);
    return name ? { kind: "face", ref: { topo: { element: "face", name } } } : null;
  }
  const plane = state.selectedPlane;
  if (plane) {
    const base = plane === "XY" || plane === "XZ" || plane === "YZ";
    return { kind: "plane", ref: { sketch: base ? `@${plane}` : plane, entity: "plane" }, name: base ? t(`sk.plane${plane}` as TKey) : state.doc.features.find((f) => f.id === plane)?.name };
  }
  const f = state.doc.features.find((x) => x.id === state.activeFeatureId);
  if (f?.type === "sketch") return { kind: "sketch", ref: { sketch: f.id, entity: "plane" }, name: f.name };
  if (f?.type === "plane") return { kind: "plane", ref: { sketch: f.id, entity: "plane" }, name: f.name };
  return null;
}

/** Publishes the selected element (face, plane, sketch); message when nothing suitable is selected. */
export function publishSelection(): PartInterface | null {
  const s = selectionInterface();
  if (!s) {
    setMessage(t("iface.selectFirst"));
    return null;
  }
  const same = (state.doc.interfaces ?? []).find((i) => JSON.stringify(i.ref) === JSON.stringify(s.ref));
  if (same) {
    setMessage(t("iface.already").replace("{name}", same.name));
    return null;
  }
  return publishInterface(s.kind, s.ref, s.name && !(state.doc.interfaces ?? []).some((i) => i.name === s.name) ? s.name : undefined);
}

/** Picking of an edge, a face or a vertex / sketch point in the view, published at the click (null: off). */
const [ifacePicking, setIfacePicking] = createSignal<"edge" | "face" | "vertex" | null>(null);
export { ifacePicking };
export function startIfacePicking(kind: "edge" | "face" | "vertex" | null): void {
  setIfacePicking((k) => (k === kind ? null : kind));
}

/** Topological name of a vertex of the mesh at `p` (end of a named open edge), null if none. */
export function vertexTopoAt(m: MeshPayload, p: V3): MateTopo | null {
  const tol = 1e-5 * (1 + Math.hypot(...p));
  for (let e = 0; e < m.edgeGroups.length / 3; e++) {
    const pts = edgePoints(m, e);
    const name = pts.length >= 2 ? nameOf(m, "edge", e) : undefined;
    if (!name) continue;
    const a = pts[0]!;
    const b = pts[pts.length - 1]!;
    if (a.distanceTo(b) <= 1e-9) continue;
    if (Math.hypot(a.x - p[0], a.y - p[1], a.z - p[2]) <= tol) return { element: "vertex", name, end: "start" };
    if (Math.hypot(b.x - p[0], b.y - p[1], b.z - p[2]) <= tol) return { element: "vertex", name, end: "end" };
  }
  return null;
}

/** Sketches drawn in the part view (as Viewport shows them): not consumed by a feature, or shown on purpose, or active. */
function shownSketch(id: string, consumed: Set<string>): boolean {
  const forced = state.doc.display?.sketches?.[id];
  if (state.activeFeatureId === id) return true;
  return forced ?? !consumed.has(id);
}

/** Point of a sketch shown in the view within `tolPx` pixels of the clicked ray, the nearest one (null: none). */
function sketchPointNear(ray: { origin: V3; dir: V3 }, tolPx = 10): { sketch: string; entity: string } | null {
  const v = getViewer();
  if (!v) return null;
  const consumed = consumedSketches(state.doc.features);
  let best: { sketch: string; entity: string; d: number } | null = null;
  for (const q of sketchPoints(unwrap(state.doc), state.sketchInfos, (f) => shownSketch(f.id, consumed))) {
    // Foot of the point on the ray: projected on the screen at the clicked pixel.
    const w = [0, 1, 2].map((i) => q.p[i]! - ray.origin[i]!);
    const along = w[0]! * ray.dir[0] + w[1]! * ray.dir[1] + w[2]! * ray.dir[2];
    const foot = [0, 1, 2].map((i) => ray.origin[i]! + ray.dir[i]! * along) as V3;
    const a = v.worldToScreen({ x: q.p[0], y: q.p[1], z: q.p[2] });
    const b = v.worldToScreen({ x: foot[0], y: foot[1], z: foot[2] });
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d <= tolPx && (!best || d < best.d)) best = { sketch: q.sketch, entity: q.entity, d };
  }
  return best ? { sketch: best.sketch, entity: best.entity } : null;
}

/**
 * Click while picking a vertex: the snapped vertex of the part (topological name), otherwise the point of a shown
 * sketch under the pointer, is published; nothing suitable: a message, the picking goes on.
 */
export function pickIfacePoint(p: SnapPoint | null, ray: { origin: V3; dir: V3 }): void {
  const mesh = activePartMesh();
  const topo = p?.kind === "vertex" && mesh ? vertexTopoAt(mesh, p.point) : null;
  const sk = topo ? null : sketchPointNear(ray);
  if (!topo && !sk) return setMessage(t("iface.pickVertexMiss"));
  setIfacePicking(null);
  const ref: PartInterfaceRef = topo ? { topo } : { sketch: sk!.sketch, entity: sk!.entity };
  const same = (state.doc.interfaces ?? []).find((i) => JSON.stringify(i.ref) === JSON.stringify(ref));
  if (same) return setMessage(t("iface.already").replace("{name}", same.name));
  publishInterface(topo ? "vertex" : "point", ref);
}

/** Element clicked while picking (viewer GeomRef): published, the picking ends. */
export function pickIfaceRef(g: GeomRef): void {
  setIfacePicking(null);
  if (!g.name || g.kind === "vertex") return setMessage(t("iface.noName"));
  const topo: MateTopo = { element: g.kind, name: g.name };
  const same = (state.doc.interfaces ?? []).find((i) => i.ref.topo && i.ref.topo.element === topo.element && i.ref.topo.name === topo.name && !i.ref.topo.end);
  if (same) return setMessage(t("iface.already").replace("{name}", same.name));
  publishInterface(g.axis ? "axis" : g.kind, { topo });
}

/** Pointer over an interface row: its face or edge highlighted in the part view (null: cleared). */
export function hoverPartInterface(iface: PartInterface | null): void {
  const v = getViewer();
  const m = v?.meshShown();
  if (!v) return;
  const topo = iface?.ref.topo;
  const hit = topo && m ? locateNamed(topo, m as MeshPayload) : null;
  if (hit?.element === "face") v.highlightFaces([hit.index]);
  else v.highlightFaces([]);
  if (!state.editing) v.setMarkedRefs(hit?.element === "edge" && m ? [edgeRef(m as MeshPayload, hit.index)] : []);
  // Plane, sketch, axis or point (vertex too): drawn alone, over the part.
  const res = iface && hit?.element !== "face" && hit?.element !== "edge" ? resolveInterface(unwrap(state.doc), iface, m as MeshPayload | null, state.sketchInfos) : null;
  v.setAnalysisLayer(IFACE_HOVER_LAYER, iface && res ? ifaceOverlay(unwrap(state.doc), iface, res, state.sketchInfos, (m as MeshPayload | null) ?? null) : null);
}

/** Layer of the viewer showing the hovered interface (plane, sketch, axis, point). */
export const IFACE_HOVER_LAYER = "iface-hover";

const HOVER = 0xf2a33a;

/** Size of a part (diagonal of its mesh bounding box), scale of the plane and axis marks. */
function partSize(m: MeshPayload | null): number {
  if (!m || !m.positions.length) return 100;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k]!, m.positions[i + k]!);
      hi[k] = Math.max(hi[k]!, m.positions[i + k]!);
    }
  }
  return Math.max(Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!), 10);
}

/**
 * Drawing of a resolved interface that is not a face or an edge of the mesh: outline of the plane, curves of the
 * sketch, the line of an axis, a point; `matrix` (column-major) places the part (assembly occurrence). null: nothing
 * to draw (face, edge, parameter, not resolved).
 */
export function ifaceOverlay(doc: PartDocument, iface: PartInterface, res: IfaceResolution, sketches: Record<string, SketchSolveInfo> | undefined, mesh: MeshPayload | null, matrix?: readonly number[]): AnalysisOverlay | null {
  if (!res.ok || res.kind === "param" || res.kind === "body" || res.element === "face" || res.element === "edge") return null;
  const size = partSize(mesh);
  const seg: number[] = [];
  const ref = iface.ref;
  const f = ref.sketch ? doc.features.find((x) => x.id === ref.sketch) : undefined;
  if (iface.kind === "sketch" && f) {
    const s3 = sketch3DOf(doc, f);
    const info = sketches?.[f.id];
    const frame = info ? frameOf(doc, f.id) : null;
    if (s3) sketch3DSegments(s3, seg);
    else if (info && frame) sketchSegments(info.geometry, frame, seg, true);
  } else if (res.kind === "plane") {
    const n = res.d;
    const k: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = norm(cross(n, k));
    const w = cross(n, u);
    const h = size * 0.35;
    const c = (a: number, b: number): V3 => [0, 1, 2].map((i) => res.p[i]! + (u[i]! * a + w[i]! * b) * h) as V3;
    const q = [c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)];
    for (let i = 0; i < 4; i++) seg.push(...q[i]!, ...q[(i + 1) % 4]!);
    seg.push(...q[0]!, ...q[2]!, ...q[1]!, ...q[3]!);
  } else if (res.kind === "axis") {
    // A sketch line: the line itself; otherwise the axis across the part.
    const line = ref.sketch && ref.entity ? sketchLineEnds(doc, sketches, ref.sketch, ref.entity) : null;
    const h = size * 0.6;
    if (line) seg.push(...line[0], ...line[1]);
    else seg.push(...res.p.map((x, i) => x - res.d[i]! * h), ...res.p.map((x, i) => x + res.d[i]! * h));
  }
  const place = (x: number, y: number, z: number): V3 => (matrix ? [0, 1, 2].map((i) => matrix[i]! * x + matrix[4 + i]! * y + matrix[8 + i]! * z + matrix[12 + i]!) : [x, y, z]) as V3;
  const out: number[] = [];
  for (let i = 0; i + 2 < seg.length; i += 3) out.push(...place(seg[i]!, seg[i + 1]!, seg[i + 2]!));
  const overlay: AnalysisOverlay = {};
  if (out.length) overlay.lines = [{ positions: new Float32Array(out), color: HOVER }];
  if (res.kind === "point") overlay.points = [{ positions: [place(...res.p)], color: HOVER, size: 9 }];
  return overlay.lines || overlay.points ? overlay : null;
}

/** Ends of a line of a sketch (2D or 3D) in the part frame. */
function sketchLineEnds(doc: PartDocument, sketches: Record<string, SketchSolveInfo> | undefined, sketch: string, entity: string): [V3, V3] | null {
  const f = doc.features.find((x) => x.id === sketch);
  if (!f) return null;
  const pts = new Map(sketchPoints(doc, sketches ?? {}, (x) => x.id === sketch).map((q) => [q.entity, q.p]));
  const g3 = sketch3DOf(doc, f)?.geometry.find((g) => g.id === entity);
  const g = g3 ?? sketches?.[sketch]?.geometry.find((x) => x.id === entity);
  if (!g || g.type !== "line") return null;
  const a = pts.get(g.p1);
  const b = pts.get(g.p2);
  return a && b ? [a, b] : null;
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
