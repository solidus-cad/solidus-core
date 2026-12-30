import type { GeomRef, MeshPayload } from "@solidus-cad/sdk";
import { cylinderOfFace, edgePoints, nameOf, planarFace } from "@solidus-cad/viewer";
import { t } from "./i18n.ts";
import { shownPartMesh, state } from "./store.ts";
import { activeKind, asmLeaves, partDoc, ws } from "./workspace.ts";
import { fmtArea, fmtLen, fmtMass, fmtVol, unitLabel } from "./units.ts";
import { classifyEdge, classifyPlanar, extentAlong, polylineLength, sphereOf, summaryText, trianglesArea, viewSelectionItems, type Measured, type SummaryFormat, type V3 } from "./selectionSummary.ts";

/**
 * Selection summary of the status bar (selectionSummary.ts): elements read from the displayed mesh, no kernel call.
 * Part: faces and edges selected in the view, or references picked by the feature being edited (edges, faces, vertices).
 * Assembly: volume and mass of the selected occurrences (of the whole assembly when nothing is selected).
 */

/** Above this, an assembly without selection shows no total (sum over every occurrence at each mass update). */
const TOTAL_MAX_OCCURRENCES = 400;

const at = (a: Float32Array, i: number): V3 => [a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!];

function faceTriangles(m: MeshPayload, face: number): [V3, V3, V3][] {
  const start = m.faceGroups[face * 3]!;
  const count = m.faceGroups[face * 3 + 1]!;
  const out: [V3, V3, V3][] = [];
  for (let k = start; k + 2 < start + count; k += 3) out.push([at(m.positions, m.indices[k]!), at(m.positions, m.indices[k + 1]!), at(m.positions, m.indices[k + 2]!)]);
  return out;
}

function faceVertices(m: MeshPayload, face: number): { pts: V3[]; normals: V3[] } {
  const start = m.faceGroups[face * 3]!;
  const count = m.faceGroups[face * 3 + 1]!;
  const verts = [...new Set(Array.from(m.indices.subarray(start, start + count)))];
  return { pts: verts.map((v) => at(m.positions, v)), normals: verts.map((v) => at(m.normals, v)) };
}

/** Single face: rectangle, disc, cylinder, sphere, or its area. */
function faceItem(m: MeshPayload, face: number): Measured {
  const tris = faceTriangles(m, face);
  const plane = planarFace(m, face);
  if (plane) return classifyPlanar(tris, plane.n);
  const area = trianglesArea(tris);
  const cyl = cylinderOfFace(m, face);
  const { pts, normals } = faceVertices(m, face);
  if (cyl) return { kind: "face", shape: "cylinder", area, r: cyl.r, height: extentAlong(pts, cyl.d) };
  const sphere = sphereOf(pts, normals);
  if (sphere) return { kind: "face", shape: "sphere", area, r: sphere.r };
  return { kind: "face", shape: "other", area };
}

function indexByName(m: MeshPayload, kind: "edge" | "face", name: string | undefined): number {
  if (!name) return -1;
  const n = (kind === "edge" ? m.edgeGroups : m.faceGroups).length / 3;
  for (let i = 0; i < n; i++) if (nameOf(m, kind, i) === name) return i;
  return -1;
}

/** Reference picked by a feature: measured on the mesh when it is found there, else from its size. */
function refItem(m: MeshPayload | null, r: GeomRef, detailed: boolean): Measured {
  if (r.kind === "vertex") return { kind: "vertex", p: r.p };
  if (r.kind === "edge") {
    const e = m && detailed ? indexByName(m, "edge", r.name) : -1;
    return e >= 0 ? classifyEdge(edgePoints(m!, e).map((p) => [p.x, p.y, p.z] as V3)) : { kind: "edge", shape: "curve", length: r.size };
  }
  if (m && detailed) {
    const byIndex = r.face !== undefined && r.face < m.faceGroups.length / 3 && (!r.name || nameOf(m, "face", r.face) === r.name) ? r.face : -1;
    const f = byIndex >= 0 ? byIndex : indexByName(m, "face", r.name);
    if (f >= 0) return faceItem(m, f);
  }
  return { kind: "face", shape: "other", area: r.size };
}

/** Measured elements of the active part's selection; empty when nothing is selected. */
export function partSelectionItems(): Measured[] {
  const m = shownPartMesh();
  const editing = state.editing;
  if (editing) {
    const refs = state.doc.features.find((f) => f.id === editing.featureId)?.refs ?? [];
    // Several elements: only their sum is shown, measured without the mesh (size of the reference).
    return refs.map((r) => refItem(m, r, refs.length === 1));
  }
  if (!m) return [];
  const faces = state.selection.map((s) => s.index).filter((i) => i >= 0 && i < m.faceGroups.length / 3);
  const edges = state.edgeSelection.map((s) => s.index).filter((i) => i >= 0 && i < m.edgeGroups.length / 3);
  const pts = (e: number) => edgePoints(m, e).map((p) => [p.x, p.y, p.z] as V3);
  return viewSelectionItems(faces, edges, {
    faceDetail: (f) => faceItem(m, f),
    faceArea: (f) => trianglesArea(faceTriangles(m, f)),
    edgeDetail: (e) => classifyEdge(pts(e)),
    edgeLength: (e) => polylineLength(pts(e)),
  });
}

const kg = (volume: number, density: number) => ((volume / 1000) * density) / 1000;

/** Volume and mass of the selected occurrences (whole assembly without selection, if not too large). */
export function assemblySelectionItems(): Measured[] {
  const a = ws.asm;
  if (!a) return [];
  const sel = ws.selection;
  if (sel.length === 0 && a.components.length > TOTAL_MAX_OCCURRENCES) return [];
  const leaves = asmLeaves(a).filter((l) => !l.skeleton && (sel.length === 0 || sel.some((s) => l.key === s || l.key.startsWith(`${s}/`))));
  let volume = 0;
  let mass = 0;
  let computed = 0;
  let missing = 0;
  for (const l of leaves) {
    const props = ws.masses[l.partId];
    if (!props) continue;
    computed++;
    volume += props.volume;
    const density = partDoc(l.partId)?.material?.density;
    if (density) mass += kg(props.volume, density);
    else missing++;
  }
  if (computed === 0) return [];
  return [{ kind: "body", volume, mass: missing < computed ? mass : null, partial: missing > 0 }];
}

const FORMAT: SummaryFormat = {
  len: (mm) => fmtLen(mm, { locale: true, unit: true }),
  num: (mm) => fmtLen(mm, { locale: true, fractions: false }),
  get unit() {
    return unitLabel();
  },
  area: (mm2) => fmtArea(mm2),
  vol: (mm3) => fmtVol(mm3),
  mass: (kgv) => fmtMass(kgv),
  t: (key) => t(key),
};

/** Text of the selection summary for the active document ("" when there is nothing to show). */
export function selectionSummary(): string {
  const kind = activeKind();
  if (kind === "part") return summaryText(partSelectionItems(), FORMAT);
  if (kind === "assembly") return summaryText(assemblySelectionItems(), FORMAT);
  return "";
}
