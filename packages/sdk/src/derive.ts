import type { Feature, Parameter } from "./document.ts";
import type { DatumOutcome } from "./datum.ts";
import type { PartInterfaceKind } from "./interfaces.ts";
import type { SkGeometry, Vec3 } from "./sketch.ts";
import { isValidName } from "./expr.ts";

/**
 * "Derive" feature (reference mode): published interfaces of another part (a skeleton above all) brought into the
 * part as reference geometry. Planes become reference planes (sketch planes, mirror planes, datum constructions),
 * sketches, axes and points become curves a sketch can take over (associative, as a skeleton sketch of the same
 * part), published parameters become read-only parameters of the part (named after the interface).
 *
 * The feature keeps a copy of the geometry resolved at the last update (`snapshot`, in the frame of the part): the
 * recompute only reads this copy, so that the part opens and recomputes without its source, and the kernel sees
 * nothing new (the feature goes to cad-core as a reference plane: no shape, its fingerprint enters the cache key).
 * The application compares the copy with the source (fingerprint) and offers the update.
 */

/** Frame of a plane: origin, axes and normal (unit vectors). */
export interface DerivedFrame {
  origin: Vec3;
  xDir: Vec3;
  yDir: Vec3;
  normal: Vec3;
}

/** Interface resolved in the source, brought into the frame of the part. */
export interface DerivedItem {
  /** Interface id in the source (stable). */
  id: string;
  /** Interface name at the last update (name of the derived parameter, labels). */
  name: string;
  kind: PartInterfaceKind;
  /** Plane (plane or face interface, plane of a sketch interface). */
  plane?: DerivedFrame;
  /** Point where the plane is drawn (center of the face, origin of the plane). */
  center?: Vec3;
  /** Axis (axis, straight edge, line of a skeleton sketch): point and unit direction. */
  axis?: { p: Vec3; d: Vec3 };
  /** Point (vertex, point of a skeleton sketch). */
  point?: Vec3;
  /** Published parameter: value. */
  value?: number;
  /** Curves of a sketch interface (solved geometry, coordinates in `plane`). */
  curves?: SkGeometry[];
  /**
   * Body interface (body mode): exact geometry of the body of the source, placed in the frame of the part (binary OCCT
   * BRep in base64, kernel query "bodyBrep"), the topological names of its faces in the source (TopExp::MapShapes
   * order: the derived faces keep them, a feature placed on them follows the source) and its geometric fingerprint
   * (`sig`: what the update compares, the bytes of a recomputed BRep may differ).
   */
  brep?: DerivedBrep;
  /** Interface that did not resolve at the last update: "missing" (gone), "nogeom", "pending" (source not computed). */
  error?: "missing" | "nogeom" | "pending";
}

export interface DerivedBrep {
  data: string;
  names: string[];
  sig: string;
}

/**
 * What a derived body does in the part (body mode): "new" a new body (the starting body of the part), "add" added to
 * the target body, "cut" removed from it, "intersect" intersected with it.
 */
export type DeriveBodyOp = "new" | "add" | "cut" | "intersect";
export const DERIVE_BODY_OPS: readonly DeriveBodyOp[] = ["new", "add", "cut", "intersect"];

/** Geometry resolved at the last update. */
export interface DerivedSnapshot {
  /** Fingerprint of the items (`deriveFingerprint`): compared with the source to offer the update. */
  hash: string;
  /** Date of the update (ISO). */
  at: string;
  items: DerivedItem[];
}

/** Position of the derived geometry: frame of the source part (default), or the occurrences of an assembly. */
export interface DerivePlacement {
  /** Assembly giving the relative position of the two parts. */
  asm: string;
  /** Occurrence of the source part (path in the assembly). */
  source: string;
  /** Occurrence of this part (path in the assembly). */
  target: string;
  /** Matrix applied at the last update (4×4, column-major: source frame → part frame). */
  matrix?: number[];
}

export interface DeriveDef {
  /** Identifier of the source part document. */
  source: string;
  /** Name of the source at the last update (messages, when it is not open). */
  sourceName?: string;
  /** "latest": follows the source (update offered when it changes); otherwise fingerprint of the frozen copy. */
  version: string;
  /** Imported interfaces (ids in the source), in this order. */
  ifaces: string[];
  /** Placement from an assembly; absent: the frame of the source part (part designed in place). */
  placement?: DerivePlacement;
  /** Body mode: what each derived body interface does in the part (by interface id; absent: "new"). */
  ops?: Record<string, DeriveBodyOp>;
  snapshot?: DerivedSnapshot;
}

export const DERIVE_LATEST = "latest";

/** Reference plane of a derived interface: identifier usable as a sketch plane (`SketchPlane.datum`). */
export const derivedPlaneId = (featureId: string, ifaceId: string) => `${featureId}:${ifaceId}`;

/** Identifier of the reference sketch of a derived interface (`projected: { kind: "sketch", sketch }`). */
export const derivedSketchId = derivedPlaneId;

/** Feature and interface of a derived identifier, or null. */
export function parseDerivedId(id: string): { feature: string; iface: string } | null {
  const i = id.indexOf(":");
  return i > 0 ? { feature: id.slice(0, i), iface: id.slice(i + 1) } : null;
}

const isDerive = (f: Feature) => f.type === "derive" && !f.suppressed && !!f.derive;

/** Reference planes of a derive feature (items with a plane), by derived identifier. */
export function derivedPlanes(f: Feature): [string, DatumOutcome][] {
  if (!isDerive(f)) return [];
  return (f.derive!.snapshot?.items ?? []).flatMap((it): [string, DatumOutcome][] =>
    it.plane && !it.error ? [[derivedPlaneId(f.id, it.id), { frame: it.plane, center: it.center ?? it.plane.origin }]] : [],
  );
}

/** Length of the segment that stands for a derived axis (projected into a sketch, drawn in the view). */
export const DERIVED_AXIS_HALF = 100;

/**
 * Reference sketches of a derive feature: sketch interfaces (their curves), axes (a segment centered on the point of
 * the axis) and points (a single point), each in a plane frame, as a solved skeleton sketch.
 */
export function derivedSketches(f: Feature): { id: string; name: string; kind: PartInterfaceKind; frame: DerivedFrame; geometry: SkGeometry[] }[] {
  if (!isDerive(f)) return [];
  const out: { id: string; name: string; kind: PartInterfaceKind; frame: DerivedFrame; geometry: SkGeometry[] }[] = [];
  for (const it of f.derive!.snapshot?.items ?? []) {
    if (it.error) continue;
    const id = derivedSketchId(f.id, it.id);
    if (it.curves && it.plane) out.push({ id, name: it.name, kind: it.kind, frame: it.plane, geometry: it.curves });
    else if (it.axis) {
      const d = unit(it.axis.d);
      const x = d;
      const n = unit(perpendicular(d));
      const y = cross(n, x);
      const L = DERIVED_AXIS_HALF;
      out.push({
        id,
        name: it.name,
        kind: it.kind,
        frame: { origin: it.axis.p, xDir: x, yDir: y, normal: n },
        geometry: [
          { id: "a", type: "point", x: -L, y: 0 },
          { id: "b", type: "point", x: L, y: 0 },
          { id: "axis", type: "line", p1: "a", p2: "b", construction: true },
        ],
      });
    } else if (it.point) {
      out.push({
        id,
        name: it.name,
        kind: it.kind,
        frame: { origin: it.point, xDir: { x: 1, y: 0, z: 0 }, yDir: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
        geometry: [{ id: "point", type: "point", x: 0, y: 0 }],
      });
    }
  }
  return out;
}

/** Operation of a derived body interface ("new" by default). */
export const deriveBodyOp = (d: Pick<DeriveDef, "ops">, ifaceId: string): DeriveBodyOp => d.ops?.[ifaceId] ?? "new";

/** Input of the kernel feature "deriveBody" (core/part/import.cpp), in `imported`: only `hash` enters the cache key. */
export interface DerivedBodiesInput {
  hash: string;
  bodies: { iface: string; op: DeriveBodyOp; data: string; names: string[] }[];
}

/**
 * Derived bodies of a derive feature (body mode), for the kernel; null when it derives none (reference mode only: the
 * feature goes to cad-core as a reference plane). The operations enter the fingerprint (cache key).
 */
export function derivedBodies(f: Feature): DerivedBodiesInput | null {
  if (!isDerive(f)) return null;
  const d = f.derive!;
  const bodies = (d.snapshot?.items ?? [])
    .filter((it) => it.kind === "body" && it.brep && !it.error && d.ifaces.includes(it.id))
    .map((it) => ({ iface: it.id, op: deriveBodyOp(d, it.id), data: it.brep!.data, names: it.brep!.names }));
  if (!bodies.length) return null;
  return { hash: `${d.snapshot!.hash}:${bodies.map((b) => b.op).join(",")}`, bodies };
}

/** Name of the derived parameter of an interface: its name, made a valid identifier ("Plan de joint" → "Plan_de_joint"). */
export function derivedParamName(name: string): string {
  if (isValidName(name)) return name;
  const s = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const id = /^[0-9]/.test(s) ? `_${s}` : s;
  return isValidName(id) ? id : "p_" + id;
}

/**
 * Read-only parameters brought by the derive features of a part (active features only): name of the interface, value
 * of the copy. A parameter of the part with the same name takes precedence (the derive feature reports it).
 */
export function derivedParameters(features: readonly Feature[], rollback = features.length): Parameter[] {
  const out: Parameter[] = [];
  features.forEach((f, i) => {
    if (i >= rollback || !isDerive(f)) return;
    for (const it of f.derive!.snapshot?.items ?? [])
      if (it.kind === "param" && !it.error && it.value !== undefined && Number.isFinite(it.value)) out.push({ name: derivedParamName(it.name), expr: String(it.value) });
  });
  return out;
}

/** Error of a derive feature, before the kernel (French, translated by kernelMessages): first problem found. */
export function deriveError(f: Feature, parameters: readonly Parameter[]): string | undefined {
  const d = f.derive;
  if (!d || !d.source) return "Choisissez la pièce source";
  if (!d.ifaces.length) return "Choisissez au moins une interface à dériver";
  const snap = d.snapshot;
  if (!snap) return "Interfaces dérivées non résolues : mettez à jour la fonction";
  const src = d.sourceName ?? d.source;
  for (const id of d.ifaces) {
    const it = snap.items.find((x) => x.id === id);
    if (!it || it.error === "missing") return `Interface « ${it?.name ?? id} » introuvable dans ${src}`;
    if (it.error === "nogeom") return `Interface « ${it.name} » sans géométrie de référence dans ${src}`;
    if (it.error) return `Interface « ${it.name} » non résolue : mettez à jour la fonction`;
    if (it.kind === "body" && !it.brep) return `Interface « ${it.name} » non résolue : mettez à jour la fonction`;
    if (it.kind === "param" && parameters.some((p) => p.name === derivedParamName(it.name))) return `Paramètre « ${derivedParamName(it.name)} » déjà défini dans la pièce`;
  }
  return undefined;
}

// --- Fingerprint and placement ------------------------------------------------------------------------------

const round = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * Fingerprint of resolved items (rounded to the micrometer): what the update compares. A derived body counts by its
 * geometric fingerprint and its face names, not by the bytes of its BRep.
 */
export function deriveFingerprint(items: readonly DerivedItem[]): string {
  const json = JSON.stringify(items, (k, v: unknown) => (typeof v === "number" ? round(v) : k === "brep" && v ? { sig: (v as DerivedBrep).sig, names: (v as DerivedBrep).names } : v));
  // FNV-1a 32 bits ×2 (two seeds): short and stable, enough to detect a change.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ json.length;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return v(a.x / l, a.y / l, a.z / l);
}
/** A direction perpendicular to `d` (the global axis least aligned with it, made perpendicular). */
function perpendicular(d: Vec3): Vec3 {
  const axes = [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)];
  const ref = axes.reduce((a, b) => (Math.abs(dot(a, d)) <= Math.abs(dot(b, d)) ? a : b));
  return cross(d, ref);
}

const P = (m: readonly number[], p: Vec3): Vec3 => v(m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!, m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!, m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!);
const D = (m: readonly number[], d: Vec3): Vec3 => v(m[0]! * d.x + m[4]! * d.y + m[8]! * d.z, m[1]! * d.x + m[5]! * d.y + m[9]! * d.z, m[2]! * d.x + m[6]! * d.y + m[10]! * d.z);

/** Items moved by a rigid matrix (4×4, column-major): source frame → frame of the part. */
export function placeDerivedItems(items: readonly DerivedItem[], m: readonly number[]): DerivedItem[] {
  return items.map((it) => {
    const o: DerivedItem = { ...it };
    if (it.plane) o.plane = { origin: P(m, it.plane.origin), xDir: D(m, it.plane.xDir), yDir: D(m, it.plane.yDir), normal: D(m, it.plane.normal) };
    if (it.center) o.center = P(m, it.center);
    if (it.axis) o.axis = { p: P(m, it.axis.p), d: D(m, it.axis.d) };
    if (it.point) o.point = P(m, it.point);
    return o;
  });
}

/** Inverse of a rigid matrix (rotation + translation, column-major). */
export function invertRigid(m: readonly number[]): number[] {
  // Transposed rotation, translation -Rᵀt.
  const t = [m[12]!, m[13]!, m[14]!];
  const out = [m[0]!, m[4]!, m[8]!, 0, m[1]!, m[5]!, m[9]!, 0, m[2]!, m[6]!, m[10]!, 0, 0, 0, 0, 1];
  for (let i = 0; i < 3; i++) out[12 + i] = -(out[i]! * t[0]! + out[4 + i]! * t[1]! + out[8 + i]! * t[2]!);
  return out;
}

/** Product of two matrices 4×4 (column-major): a · b. */
export function mulMatrix(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/** Documents a part derives from (direct sources of its active derive features). */
export function deriveSources(features: readonly Feature[]): string[] {
  return [...new Set(features.filter((f) => f.type === "derive" && !f.suppressed && f.derive?.source).map((f) => f.derive!.source))];
}
