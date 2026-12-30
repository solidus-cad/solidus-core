import type { SketchData } from "./sketch.ts";
import type { PluginFeatureData } from "./geometry.ts";
import type { Sketch3DData } from "./sketch3d.ts";
import type { FrameStepData } from "./frame.ts";
import type { DatumPlaneDef } from "./datum.ts";
import type { Material } from "./materials.ts";
import type { Finish } from "./finishes.ts";
import type { AnalysisStudies } from "./analysis.ts";
import type { PartInterface } from "./interfaces.ts";
import type { DeriveDef } from "./derive.ts";
import { derivedParameters } from "./derive.ts";

/** Expression: a value or a formula ("2 * H + 10"), evaluated by the kernel. */
export type Expr = string;

export interface Parameter {
  name: string;
  expr: Expr;
}

export interface Feature {
  id: string;
  type: string;
  name: string;
  suppressed?: boolean;
  /** Numeric parameters (expressions) or enumerated values (raw identifiers). */
  params: Record<string, Expr>;
  /** Sketch data, for "sketch" type features. */
  sketch?: SketchData;
  /** 3D sketch data, for "sketch3d" type features (skeleton parts). */
  sketch3d?: Sketch3DData;
  /** Welded frame step ("frameMembers" features): dressed lines and node settings. */
  frame?: FrameStepData;
  /** Construction of a datum plane ("plane" features). */
  datum?: DatumPlaneDef;
  /** Interfaces of another part brought in as reference geometry ("derive" features, derive.ts). */
  derive?: DeriveDef;
  /** References to edges or faces of the model (geometric signatures). */
  refs?: GeomRef[];
  /** Imported body: the STEP file ("importStep" features) or the triangles of a mesh ("importMesh", mesh.ts), embedded in the part. */
  imported?: ImportedBody;
  /** Feature provided by a plugin: its geometric recipe, built by the plugin and interpreted by the kernel. */
  plugin?: PluginFeatureData;
  /**
   * Target body (multi-body): identifier of a body, i.e. of the feature that created it. Absent: the active body
   * (last created or modified), which gives the behavior of single-body parts.
   */
  body?: string;
}

/**
 * Imported CAD file, embedded in the document (base64) so that the part stays self-contained: it is saved,
 * copied into a CAM program or a quote, and reopened without the original file.
 */
export interface ImportedBody {
  /** "step": STEP file; "iges": IGES file; "brep": OCCT BRep, text or binary (shapes of a FreeCAD file); "mesh": its triangles in the SMSH format (mesh.ts). */
  format: "step" | "iges" | "brep" | "mesh";
  fileName: string;
  /** Content fingerprint: kernel cache key (avoids hashing the file at each recompute). */
  hash: string;
  data: string;
}

/**
 * Reference to an edge or a face: its topological name (cad-core) when the kernel provides one, and its geometry
 * (type, midpoint, normal or tangent, size), which serves as a fallback and for a kernel without naming.
 */
export interface GeomRef {
  /**
   * Stable topological name (core/NAMING.md), read from MeshPayload.names at picking. Takes precedence over the geometry:
   * it follows the element when the model changes upstream. Absent with a kernel without naming.
   */
  name?: string;
  /** Vertex: limit of an extrusion « up to a vertex » (named by the faces that meet there). */
  kind: "edge" | "face" | "vertex";
  /** Representative point (edge midpoint, face center, the vertex). */
  p: [number, number, number];
  /** Face normal or edge direction (optional). */
  d?: [number, number, number];
  /** Characteristic size (edge length, face area). */
  size: number;
  /** Cylindrical face: `d` is its axis (CAM picking). */
  axis?: boolean;
  /** Index of the face in the mesh at the time of picking (switch of a picking). */
  face?: number;
  /** Body of the element (multi-body): restricts the geometric fallback to this body. */
  body?: string;
  /** Picking group (RefGroup.key); absent: default group (FeatureDefinition.refs). */
  group?: string;
  /** Setting of the element in its group (RefGroup.choice); absent: the default of the group. */
  choice?: string;
}

export interface PartDocument {
  format: "cad.part";
  formatVersion: 1;
  /** Stable identifier of the document (referenced from assemblies and drawings). */
  id?: string;
  name: string;
  units: "mm";
  parameters: Parameter[];
  features: Feature[];
  /** Part family (configurations), optional. */
  family?: PartFamily;
  /** Library family published from this document: the next publication proposes a new version. */
  publication?: { library: string; family: string };
  /** Configuration taken from a family (replacement in an assembly): document of the original family. */
  familyOrigin?: string;
  /** Rollback bar: only features with index < rollback are computed. */
  rollback: number;
  appearance: Appearance;
  /** Material: copy of the selected data sheet (older documents only have the name and the density). */
  material?: Material;
  /** Document properties, used by the title block and the BOM. */
  properties?: DocumentProperties;
  /** Welded frame: skeleton part whose lines carry the profiles. */
  frameSource?: { partId: string };
  /** Mirrored version of a part (opposite-hand mirror pattern): regenerated when the source part changes (`hash`). */
  mirrorSource?: { partId: string; hash: string };
  /** Analysis studies (beams on a skeleton, finite elements on the body). */
  analysis?: AnalysisStudies;
  /** Display (does not affect the geometry or the recompute). */
  display?: DisplaySettings;
  /** Bodies of the part (multi-body): name, color, visibility, per body identifier. No effect on the recompute. */
  bodies?: Record<string, BodyDisplay>;
  /** Discussion and to-do list of the document (Comments tab of the left panel). No effect on the recompute. */
  comments?: DocComment[];
  /** PMI annotations: 3D dimensions kept on the model (Tools tab). No effect on the recompute. */
  pmi?: PmiNote[];
  /**
   * Published interfaces (skeleton above all): faces, edges, axes, planes, sketches and parameters that the other
   * documents may target (assembly constraints, derived features), by a stable id. No effect on the recompute.
   */
  interfaces?: PartInterface[];
}

/**
 * PMI annotation: 3D dimension kept on the model and shown in the view (product and manufacturing information).
 * Its anchors follow the faces of the part, or the occurrences of an assembly; its value is measured again from them.
 */
export interface PmiNote {
  id: string;
  kind: "distance" | "diameter" | "radius" | "angle";
  /** Anchors: distance, the two points; diameter / radius, a point of the circle; angle, a point on each element. */
  at: PmiAnchor[];
  /** Distance: offset of the dimension line from the measured points (coordinates of the document). Diameter / radius: direction of the dimension line in the plane of the circle (coordinates of the anchor). */
  offset?: [number, number, number];
  /** Distance: measured direction of a horizontal / vertical dimension (unit, coordinates of the document); absent: point to point. */
  dir?: [number, number, number];
  /** Diameter / radius: axis of the circle (coordinates of the anchor) and radius (mm). */
  normal?: [number, number, number];
  radius?: number;
  /** Angle: kind and direction of the two elements (edge or axis direction, outward normal of a face; coordinates of each anchor). */
  elements?: [PmiAngleElement, PmiAngleElement];
  /** Tolerance or fit written after the value ("±0.1", "H7", "+0.2/0"). */
  tol?: string;
}

/**
 * Point of a PMI annotation. Part: picked point and face closest to it, the point follows the face when the model
 * changes. Assembly: path of the occurrence and point in the coordinate system of its part.
 */
export interface PmiAnchor {
  p: [number, number, number];
  ref?: GeomRef;
  occ?: string;
}

/** Element of a PMI angle: straight edge (with its ends), cylinder axis or planar face. */
export interface PmiAngleElement {
  kind: "edge" | "face" | "axis";
  dir: [number, number, number];
  ends?: [[number, number, number], [number, number, number]];
}

/** Message or task of a document discussion, saved in the .vpart / .vasm. */
export interface DocComment {
  id: string;
  text: string;
  /** User name of the profile at the time of writing (absent: anonymous). */
  author?: string;
  /** Creation date (ISO). */
  at: string;
  /** Task of the to-do list (check box); absent: plain message. */
  task?: boolean;
  done?: boolean;
  /** Pin in the 3D view (absent: comment not attached to the model). */
  anchor?: CommentAnchor;
}

/**
 * Place of a comment pinned in the 3D view. Part: picked point and face under it, the pin follows the face when the
 * model changes. Assembly: path of the occurrence and point in the coordinate system of its part, the pin follows
 * the occurrence when it moves.
 */
export interface CommentAnchor {
  /** Picked point (coordinates of the part, also inside an assembly occurrence). */
  p: [number, number, number];
  /** Face under the point (part). */
  ref?: GeomRef;
  /** Path of the occurrence (assembly leaf key). */
  occ?: string;
}

/** Display settings of a body. */
export interface BodyDisplay {
  name?: string;
  /** Body color (replaces the part color, not those of features or faces). */
  color?: string;
  /** Chosen visibility; absent: visible, except a consumed body (thickened surface...), hidden by default. */
  hidden?: boolean;
}

/**
 * Part colors: general color, replaced on the faces created by some features,
 * itself replaced on faces picked one by one (priority: face, then feature, then part).
 */
export interface Appearance {
  color: string;
  /** Part finish (rendered surface appearance); absent: color only. Faces colored separately have none. */
  finish?: Finish;
  /** Color of the faces created by a feature (feature identifier → color). */
  features?: Record<string, string>;
  /** Color of picked faces (geometric reference, like the edges of a fillet). */
  faces?: { ref: GeomRef; color: string }[];
  /**
   * Opacity of the part, display only (MIN_OPACITY to 1; absent: opaque). Inherited by its assembly occurrences unless
   * they set their own; ignored by drawings, mass properties and interferences.
   */
  opacity?: number;
}

/**
 * Lowest opacity that can be set (5 %): a part stays visible, and so selectable in the view; hiding it is what the
 * visibility is for.
 */
export const MIN_OPACITY = 0.05;

/**
 * Opacity as stored in a document: bounded to [MIN_OPACITY, 1], rounded to the percent; undefined for opaque (1) or an
 * invalid value, so that the field is left out (documents without it stay unchanged).
 */
export function normOpacity(v: number | null | undefined): number | undefined {
  if (v == null || !Number.isFinite(v)) return undefined;
  const o = Math.round(Math.min(1, Math.max(MIN_OPACITY, v)) * 100) / 100;
  return o >= 1 ? undefined : o;
}

/** Opacity given in percent (0–100) or as a fraction (0–1): a value above 1 is read as a percentage. */
export function opacityFromInput(v: number): number | undefined {
  return normOpacity(v > 1 ? v / 100 : v);
}

/** Visibility of the elements of a document: datum planes, sketches, bodies. */
export interface DisplaySettings {
  planes?: Partial<Record<"XY" | "XZ" | "YZ", boolean>>;
  /** Datum planes ("plane" features) hidden. */
  hiddenDatums?: string[];
  /** Sketches: true = always shown, false = hidden; absent = automatic (shown if unused). */
  sketches?: Record<string, boolean>;
  bodyHidden?: boolean;
}

export interface DocumentProperties {
  reference: string;
  designation: string;
  author: string;
  revision: string;
  /**
   * Characteristics of the part, free label / value pairs (filled by the user or by a module that generates
   * the part: profile, length and teeth of a belt…).
   */
  custom?: CustomProperty[];
}

/** Text properties of a document (all of them except the characteristics). */
export type TextProperty = Exclude<keyof DocumentProperties, "custom">;

/** Characteristic of a part: label, value (free text, unit included). */
export interface CustomProperty {
  label: string;
  value: string;
}

/**
 * Part family: one row per configuration, one column per global parameter.
 * The values of the active configuration replace those of the parameters (importable/exportable as .xlsx).
 */
export interface PartFamily {
  columns: string[];
  rows: { name: string; values: Expr[] }[];
  active: number;
}

/** Effective parameters: those of the document, replaced or completed by the active configuration of the family. */
export function effectiveParameters(doc: Pick<PartDocument, "parameters" | "family"> & { features?: readonly Feature[]; rollback?: number }): Parameter[] {
  const row = doc.family?.rows[doc.family.active];
  let out = doc.parameters;
  if (doc.family && row) {
    const overrides = new Map(doc.family.columns.map((c, i) => [c, row.values[i] ?? ""] as const).filter(([, v]) => v.trim() !== ""));
    out = doc.parameters.map((p) => (overrides.has(p.name) ? { name: p.name, expr: overrides.get(p.name)! } : p));
    for (const [name, expr] of overrides) if (!out.some((p) => p.name === name)) out.push({ name, expr });
  }
  // Read-only parameters of the derive features (published parameters of another part); the part's own win.
  const derived = doc.features?.some((f) => f.type === "derive") ? derivedParameters(doc.features, doc.rollback) : [];
  const extra = derived.filter((d) => !out.some((p) => p.name === d.name));
  return extra.length ? [...out, ...extra] : out;
}

export function createPartDocument(name: string): PartDocument {
  return {
    format: "cad.part",
    formatVersion: 1,
    id: newId(),
    name,
    units: "mm",
    parameters: [],
    features: [],
    rollback: 0,
    appearance: { color: "#8fa8c8" },
  };
}

/** Features actually computed: before the rollback bar and not suppressed. */
export function activeFeatures(doc: PartDocument): Feature[] {
  return doc.features.slice(0, doc.rollback).filter((f) => !f.suppressed);
}

export function newId(): string {
  return crypto.randomUUID();
}

/** Stable identifier derived from parts (version and configuration of a library part, family row…): the same parts give the same identifier. */
export async function stableId(...parts: string[]): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\u0000"))));
  const h = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  // UUID format (version 8: "custom").
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** FNV-1a 64-bit fingerprint (hexadecimal): cache key, not a cryptographic hash. */
export function contentHash(bytes: Uint8Array): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const b of bytes) h = ((h ^ BigInt(b)) * prime) & mask;
  return h.toString(16).padStart(16, "0");
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

export function fromBase64(data: string): Uint8Array {
  const s = atob(data);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Part made of a single body imported from a STEP file (name: the file name without extension). */
export function createImportedPart(fileName: string, bytes: Uint8Array): PartDocument {
  return createImportedBodiesPart(fileName.replace(/\.(step|stp)$/i, ""), [{ name: fileName, format: "step", bytes }]);
}

/** A body read from another CAD file: its geometry as STEP or BRep. */
export interface ImportedSource {
  /** Feature name (shown in the tree). */
  name: string;
  format: ImportedBody["format"];
  bytes: Uint8Array;
}

/**
 * Part made of imported bodies, one feature per body: the first one becomes the body of the part, the following
 * ones are new bodies (they are not merged: two objects of a FreeCAD file can overlap or touch).
 */
export function createImportedBodiesPart(name: string, sources: ImportedSource[]): PartDocument {
  const doc = createPartDocument(name);
  sources.forEach((s, i) => {
    doc.features.push({
      id: newId(),
      type: "importStep",
      name: s.name,
      params: i === 0 ? {} : { op: "new" },
      imported: { format: s.format, fileName: s.name, hash: contentHash(s.bytes), data: toBase64(s.bytes) },
    });
  });
  doc.rollback = doc.features.length;
  return doc;
}
