import {
  newId,
  SKETCH_AXIS_H,
  SKETCH_AXIS_V,
  SKETCH_ORIGIN,
  type SkBlock,
  type SkBlockInstance,
  type SkConstraint,
  type SkDimension,
  type SketchData,
  type SkGeometry,
} from "@solidus-cad/sdk";

/**
 * Reusable sketch blocks (layouts, 2D kinematic diagrams).
 *
 * A block is a piece of geometry in its own frame (insertion point = origin). An instance places it (x, y, angle,
 * scale) and its geometry is materialized in the sketch under `<instance>/<identifier in the block>`, marked
 * `instance`: the kernel, the profile finder and older readers see ordinary geometry. The solver holds the points of an
 * instance as a rigid body around its insertion point `<instance>/@` (3 degrees of freedom: x, y, angle); the points can
 * be constrained and dimensioned against the rest of the sketch.
 */

/** Local identifier of the insertion point of an instance. */
export const BLOCK_ANCHOR = "@";

type Pt = { x: number; y: number };
export interface BlockPose {
  x: number;
  y: number;
  /** Degrees. */
  angle: number;
  scale: number;
}

export const instanceGeoId = (instance: string, local: string): string => `${instance}/${local}`;
export const instanceAnchor = (instance: string): string => instanceGeoId(instance, BLOCK_ANCHOR);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Points referenced by a geometry. */
export function geometryRefs(g: SkGeometry): string[] {
  if (g.type === "line") return [g.p1, g.p2];
  if (g.type === "circle") return [g.c];
  if (g.type === "arc") return [g.c, g.start, g.end];
  if (g.type === "bspline") return g.poles;
  return [];
}

function mapGeometryRefs(g: SkGeometry, f: (id: string) => string): void {
  if (g.type === "line") {
    g.p1 = f(g.p1);
    g.p2 = f(g.p2);
  } else if (g.type === "circle") g.c = f(g.c);
  else if (g.type === "arc") {
    g.c = f(g.c);
    g.start = f(g.start);
    g.end = f(g.end);
  } else if (g.type === "bspline") g.poles = g.poles.map(f);
}

/** Identifiers referenced by a constraint. */
export function constraintRefIds(c: SkConstraint): string[] {
  if ("point" in c) return "curve" in c ? [c.point, c.curve] : [c.point];
  if (c.type === "symmetric") return [c.a, c.b, c.axis];
  if ("b" in c) return [c.a, c.b];
  return [c.a];
}

function mapConstraintRefs(c: SkConstraint, f: (id: string) => string): void {
  const r = c as Record<string, unknown>;
  for (const k of ["a", "b", "point", "curve", "axis"]) if (typeof r[k] === "string") r[k] = f(r[k] as string);
}

function mapDimensionRefs(d: SkDimension, f: (id: string) => string): void {
  d.a = f(d.a);
  if (d.b) d.b = f(d.b);
}

const FIXED_REFS = new Set([SKETCH_ORIGIN, SKETCH_AXIS_H, SKETCH_AXIS_V]);

/** Instance carrying the geometry `id` (or whose identifier is `id`). */
export function instanceOf(s: SketchData, id: string): SkBlockInstance | undefined {
  const slash = id.lastIndexOf("/");
  const head = slash > 0 ? id.slice(0, slash) : id;
  return s.instances?.find((i) => i.id === head || i.id === id);
}

/** Geometry materialized for an instance. */
export function instanceGeometry(s: SketchData, instance: string): SkGeometry[] {
  const prefix = `${instance}/`;
  return s.geometry.filter((g) => g.instance === instance && g.id.startsWith(prefix));
}

export function blockOf(s: SketchData, instance: SkBlockInstance): SkBlock | undefined {
  return s.blocks?.find((b) => b.id === instance.block);
}

/** Current pose of an instance, read from its solved geometry (the stored pose is the fallback). */
export function instancePose(s: SketchData, inst: SkBlockInstance): BlockPose {
  const block = blockOf(s, inst);
  const pts = new Map(s.geometry.flatMap((g) => (g.type === "point" ? [[g.id, g] as const] : [])));
  const a = pts.get(instanceAnchor(inst.id));
  if (!a || !block) return { x: inst.x, y: inst.y, angle: inst.angle, scale: inst.scale };
  let angle = inst.angle;
  for (const g of block.geometry) {
    if (g.type !== "point" || Math.hypot(g.x, g.y) < 1e-9) continue;
    const p = pts.get(instanceGeoId(inst.id, g.id));
    if (!p || Math.hypot(p.x - a.x, p.y - a.y) < 1e-12) continue;
    angle = ((Math.atan2(p.y - a.y, p.x - a.x) - Math.atan2(g.y, g.x)) * 180) / Math.PI;
    // Same turn as the stored angle (keeps 370° from becoming 10°).
    angle += 360 * Math.round((inst.angle - angle) / 360);
    break;
  }
  return { x: a.x, y: a.y, angle, scale: inst.scale };
}

function transform(pose: BlockPose): (p: Pt) => Pt {
  const t = (pose.angle * Math.PI) / 180;
  const c = Math.cos(t) * pose.scale;
  const sn = Math.sin(t) * pose.scale;
  return (p) => ({ x: pose.x + c * p.x - sn * p.y, y: pose.y + sn * p.x + c * p.y });
}

/**
 * Writes (or rewrites) the geometry of an instance from its block definition and pose. Entities of the instance that
 * the definition no longer has are removed with the constraints and dimensions that use them.
 */
export function materializeInstance(s: SketchData, inst: SkBlockInstance, pose: BlockPose = inst): void {
  const block = blockOf(s, inst);
  if (!block) return;
  inst.x = pose.x;
  inst.y = pose.y;
  inst.angle = pose.angle;
  inst.scale = pose.scale;
  const at = transform(pose);
  const gid = (local: string) => instanceGeoId(inst.id, local);
  const wanted: SkGeometry[] = [{ id: gid(BLOCK_ANCHOR), type: "point", x: pose.x, y: pose.y, construction: true, instance: inst.id }];
  for (const d of block.geometry) {
    const g = clone(d);
    g.id = gid(d.id);
    g.instance = inst.id;
    delete g.projected;
    delete g.external;
    if (g.type === "point") Object.assign(g, at(g));
    else {
      mapGeometryRefs(g, (r) => (FIXED_REFS.has(r) ? r : gid(r)));
      if (g.type === "circle") g.r = d.type === "circle" ? d.r * pose.scale : g.r;
      if (inst.profile) {
        if (!d.construction) delete g.construction;
      } else g.construction = true;
    }
    if (g.type === "point" && !inst.profile) g.construction = true;
    wanted.push(g);
  }
  const keep = new Set(wanted.map((g) => g.id));
  const stale = new Set(instanceGeometry(s, inst.id).map((g) => g.id).filter((id) => !keep.has(id)));
  const index = new Map(s.geometry.map((g, i) => [g.id, i]));
  for (const g of wanted) {
    const i = index.get(g.id);
    if (i === undefined) s.geometry.push(g);
    else s.geometry[i] = g;
  }
  if (stale.size) removeGeometry(s, stale);
}

/** Removes geometry and what depends on it (curves on removed points, constraints, dimensions). */
function removeGeometry(s: SketchData, ids: Set<string>): void {
  s.geometry = s.geometry.filter((g) => !ids.has(g.id));
  for (const g of s.geometry) if (g.type !== "point" && geometryRefs(g).some((r) => ids.has(r))) ids.add(g.id);
  s.geometry = s.geometry.filter((g) => !ids.has(g.id));
  s.constraints = s.constraints.filter((c) => !constraintRefIds(c).some((r) => ids.has(r)));
  s.dimensions = s.dimensions.filter((d) => !ids.has(d.a) && !(d.b && ids.has(d.b)));
}

export type BlockError = "empty" | "origin" | "projected" | "instance";

/** Entities of a selection that make a block: the curves and points picked, with the points of the curves. */
function blockSelection(s: SketchData, ids: Iterable<string>): { set: Set<string>; error?: BlockError } {
  const byId = new Map(s.geometry.map((g) => [g.id, g]));
  const set = new Set<string>();
  for (const id of ids) {
    const g = byId.get(id);
    if (!g) continue;
    set.add(id);
    for (const r of geometryRefs(g)) set.add(r);
  }
  if (set.has(SKETCH_ORIGIN)) return { set, error: "origin" };
  for (const id of set) {
    const g = byId.get(id);
    if (!g) return { set, error: "origin" };
    if (g.projected || g.external) return { set, error: "projected" };
    if (g.instance) return { set, error: "instance" };
  }
  if (set.size === 0) return { set, error: "empty" };
  return { set };
}

/**
 * Turns the selected entities into an instance of `block` in place: their constraints and dimensions with the rest of
 * the sketch are kept (on the renamed entities), those between themselves move into the definition (the instance is
 * rigid). Returns the definition content.
 */
function convertSelection(s: SketchData, set: Set<string>, base: Pt, inst: SkBlockInstance): Pick<SkBlock, "geometry" | "constraints" | "dimensions"> {
  const inside = (id: string) => set.has(id) || FIXED_REFS.has(id);
  // Local names: the last part of the identifiers (an exploded instance redefined keeps the names of its block).
  const names = new Map<string, string>();
  const taken = new Set([BLOCK_ANCHOR]);
  for (const id of set) {
    const tail = id.slice(id.lastIndexOf("/") + 1) || id;
    let name = tail;
    for (let n = 2; taken.has(name); n++) name = `${tail}~${n}`;
    taken.add(name);
    names.set(id, name);
  }
  const loc = (id: string) => names.get(id) ?? id;
  const geometry = s.geometry
    .filter((g) => set.has(g.id))
    .map((g) => {
      const c = clone(g);
      delete c.instance;
      c.id = loc(c.id);
      mapGeometryRefs(c, loc);
      if (c.type === "point") {
        c.x -= base.x;
        c.y -= base.y;
      }
      return c;
    });
  const internalC = s.constraints.filter((c) => c.type !== "fix" && constraintRefIds(c).every(inside) && constraintRefIds(c).some((r) => set.has(r)));
  const internalD = s.dimensions.filter((d) => set.has(d.a) && (!d.b || set.has(d.b)));
  s.constraints = s.constraints.filter((c) => !internalC.includes(c));
  s.dimensions = s.dimensions.filter((d) => !internalD.includes(d));
  const ren = (id: string) => (set.has(id) ? instanceGeoId(inst.id, loc(id)) : id);
  for (const g of s.geometry) {
    if (set.has(g.id)) {
      g.id = ren(g.id);
      g.instance = inst.id;
    }
    mapGeometryRefs(g, ren);
  }
  for (const c of s.constraints) mapConstraintRefs(c, ren);
  for (const d of s.dimensions) mapDimensionRefs(d, ren);
  s.geometry.push({ id: instanceAnchor(inst.id), type: "point", x: base.x, y: base.y, construction: true, instance: inst.id });
  const constraints = clone(internalC);
  const dimensions = clone(internalD);
  for (const c of constraints) mapConstraintRefs(c, loc);
  for (const d of dimensions) mapDimensionRefs(d, loc);
  for (const x of [...constraints, ...dimensions]) x.id = x.id.slice(x.id.lastIndexOf("/") + 1) || x.id;
  return { geometry, constraints, dimensions };
}

/**
 * Makes a block from selected entities, with `base` as insertion point. The selection becomes its first instance, in
 * place (the sketch does not change shape; its curves stay profiles if they were). Null with the reason if the
 * selection cannot make a block (empty, uses the origin, projected geometry, already in an instance).
 */
export function createBlock(
  s: SketchData,
  ids: Iterable<string>,
  opts: { name: string; base: Pt; id?: string; instanceId?: string },
): { block: SkBlock; instance: SkBlockInstance } | { error: BlockError } {
  const { set, error } = blockSelection(s, ids);
  if (error) return { error };
  const byId = new Map(s.geometry.map((g) => [g.id, g]));
  const profile = [...set].some((id) => {
    const g = byId.get(id)!;
    return g.type !== "point" && !g.construction;
  });
  const block: SkBlock = { id: opts.id ?? newId(), name: opts.name, geometry: [], constraints: [], dimensions: [] };
  const inst: SkBlockInstance = { id: opts.instanceId ?? newId(), block: block.id, x: opts.base.x, y: opts.base.y, angle: 0, scale: 1, ...(profile ? { profile } : {}) };
  Object.assign(block, convertSelection(s, set, opts.base, inst));
  (s.blocks ??= []).push(block);
  (s.instances ??= []).push(inst);
  return { block, instance: inst };
}

/** Places a new instance of a block (construction geometry unless `profile`). */
export function insertBlock(s: SketchData, blockId: string, pose: Partial<BlockPose> & Pt, opts: { id?: string; profile?: boolean } = {}): SkBlockInstance | null {
  if (!s.blocks?.some((b) => b.id === blockId)) return null;
  const inst: SkBlockInstance = { id: opts.id ?? newId(), block: blockId, x: pose.x, y: pose.y, angle: pose.angle ?? 0, scale: pose.scale && pose.scale > 0 ? pose.scale : 1, ...(opts.profile ? { profile: true } : {}) };
  (s.instances ??= []).push(inst);
  materializeInstance(s, inst);
  return inst;
}

/** Moves, turns or scales an instance (its geometry is rewritten; the solver then applies the constraints). */
export function placeInstance(s: SketchData, instance: string, pose: Partial<BlockPose>): boolean {
  const inst = s.instances?.find((i) => i.id === instance);
  if (!inst) return false;
  const cur = instancePose(s, inst);
  const scale = pose.scale !== undefined && pose.scale > 0 ? pose.scale : cur.scale;
  materializeInstance(s, inst, { ...cur, ...pose, scale });
  return true;
}

/** Curves of the instance as profiles (true) or construction geometry. */
export function setInstanceProfile(s: SketchData, instance: string, profile: boolean): void {
  const inst = s.instances?.find((i) => i.id === instance);
  if (!inst) return;
  if (profile) inst.profile = true;
  else delete inst.profile;
  materializeInstance(s, inst, instancePose(s, inst));
}

/**
 * New definition of a block from selected entities (insertion point `base`): the selection becomes an instance, and
 * every other instance of the block is rewritten at its pose. Constraints on entities that remain are kept.
 */
export function redefineBlock(s: SketchData, blockId: string, ids: Iterable<string>, base: Pt, opts: { instanceId?: string } = {}): SkBlockInstance | { error: BlockError } | null {
  const block = s.blocks?.find((b) => b.id === blockId);
  if (!block) return null;
  const { set, error } = blockSelection(s, ids);
  if (error) return { error };
  const poses = (s.instances ?? []).filter((i) => i.block === blockId).map((i) => [i, instancePose(s, i)] as const);
  const inst: SkBlockInstance = { id: opts.instanceId ?? newId(), block: blockId, x: base.x, y: base.y, angle: 0, scale: 1 };
  const byId = new Map(s.geometry.map((g) => [g.id, g]));
  if ([...set].some((id) => byId.get(id)!.type !== "point" && !byId.get(id)!.construction)) inst.profile = true;
  Object.assign(block, convertSelection(s, set, base, inst));
  (s.instances ??= []).push(inst);
  for (const [i, pose] of poses) materializeInstance(s, i, pose);
  return inst;
}

/**
 * Explodes an instance into ordinary entities: the constraints and dimensions of the block come back between them (the
 * lengths scaled when the dimension is a plain number), the insertion point goes unless something uses it.
 */
export function explodeInstance(s: SketchData, instance: string): boolean {
  const inst = s.instances?.find((i) => i.id === instance);
  if (!inst) return false;
  const block = blockOf(s, inst);
  const own = instanceGeometry(s, instance);
  const present = new Set(own.map((g) => g.id));
  for (const g of own) delete g.instance;
  if (block) {
    const local = (id: string) => (FIXED_REFS.has(id) ? id : instanceGeoId(instance, id));
    // Horizontal / vertical only hold if the instance is still square to the axes (swapped at a quarter turn).
    const turn = ((instancePose(s, inst).angle % 180) + 180) % 180;
    const square = Math.min(turn, 180 - turn) < 1e-6 ? "same" : Math.abs(turn - 90) < 1e-6 ? "swap" : null;
    for (const c0 of block.constraints) {
      const c = clone(c0);
      if (c.type === "horizontal" || c.type === "vertical") {
        if (!square) continue;
        if (square === "swap") c.type = c.type === "horizontal" ? "vertical" : "horizontal";
      }
      c.id = instanceGeoId(instance, c.id);
      mapConstraintRefs(c, local);
      if (constraintRefIds(c).every((r) => present.has(r) || FIXED_REFS.has(r))) s.constraints.push(c);
    }
    for (const d0 of block.dimensions) {
      const d = clone(d0);
      d.id = instanceGeoId(instance, d.id);
      mapDimensionRefs(d, local);
      if (!present.has(d.a) || (d.b && !present.has(d.b))) continue;
      if (d.type !== "angle" && inst.scale !== 1) {
        const v = Number(d.value);
        if (!Number.isFinite(v)) continue;
        d.value = String(Math.round(v * inst.scale * 1e9) / 1e9);
      }
      s.dimensions.push(d);
    }
  }
  const anchor = instanceAnchor(instance);
  const used =
    s.geometry.some((g) => geometryRefs(g).includes(anchor)) ||
    s.constraints.some((c) => constraintRefIds(c).includes(anchor)) ||
    s.dimensions.some((d) => d.a === anchor || d.b === anchor);
  if (!used) s.geometry = s.geometry.filter((g) => g.id !== anchor);
  s.instances = s.instances!.filter((i) => i.id !== instance);
  return true;
}

/**
 * Deleting part of an instance deletes the whole instance: adds to `ids` all the geometry of the instances touched
 * and removes their records. Returns the instances removed.
 */
export function expandInstanceDeletion(s: SketchData, ids: Set<string>): string[] {
  const hit = new Set<string>();
  for (const id of ids) {
    const inst = instanceOf(s, id);
    if (inst && (inst.id === id || s.geometry.some((g) => g.id === id && g.instance === inst.id))) hit.add(inst.id);
  }
  for (const i of hit) for (const g of instanceGeometry(s, i)) ids.add(g.id);
  if (hit.size) s.instances = s.instances!.filter((i) => !hit.has(i.id));
  return [...hit];
}

/** Deletes a block definition and its instances. */
export function deleteBlock(s: SketchData, blockId: string): void {
  const ids = new Set<string>();
  for (const i of s.instances ?? []) if (i.block === blockId) for (const g of instanceGeometry(s, i.id)) ids.add(g.id);
  s.instances = (s.instances ?? []).filter((i) => i.block !== blockId);
  s.blocks = (s.blocks ?? []).filter((b) => b.id !== blockId);
  if (ids.size) removeGeometry(s, ids);
}

/** Is `id` a point of a block instance (it cannot be merged away: it holds the rigid body). */
export function isInstancePoint(s: SketchData, id: string): boolean {
  const g = s.geometry.find((x) => x.id === id);
  return g?.type === "point" && !!g.instance;
}

/**
 * Coincidence of points when instance points are involved: instance points are never merged away, they get a
 * `coincident` constraint instead; ordinary points merge into the first fixed or instance point. Returns the merges
 * still to do (keep, removed) and adds the constraints.
 */
export function blockCoincidence(s: SketchData, points: string[], makeId: () => string = newId): [string, string][] {
  const keep = points.includes(SKETCH_ORIGIN) ? SKETCH_ORIGIN : (points.find((p) => isInstancePoint(s, p)) ?? points[0]!);
  const merges: [string, string][] = [];
  for (const p of points) {
    if (p === keep) continue;
    if (isInstancePoint(s, p)) {
      if (!s.constraints.some((c) => c.type === "coincident" && ((c.a === keep && c.b === p) || (c.a === p && c.b === keep))))
        s.constraints.push({ id: makeId(), type: "coincident", a: keep, b: p });
    } else merges.push([keep, p]);
  }
  return merges;
}

// --- Solver --------------------------------------------------------------------------------------

type Prim = Record<string, unknown> & { id: string; type: string };

/**
 * Rigid-body equations of the instances: each point of an instance at its distance and bearing from the insertion
 * point, the bearings sharing one free angle per instance. Circles keep their scaled radius.
 */
export function rigidPrimitives(s: SketchData): { params: { name: string; value: number }[]; prims: Prim[] } {
  const params: { name: string; value: number }[] = [];
  const prims: Prim[] = [];
  if (!s.instances?.length) return { params, prims };
  const present = new Set(s.geometry.filter((g) => g.instance).map((g) => g.id));
  for (const inst of s.instances) {
    const block = blockOf(s, inst);
    const anchor = instanceAnchor(inst.id);
    if (!block || !present.has(anchor)) continue;
    const pose = instancePose(s, inst);
    const angle = `${inst.id}:angle`;
    params.push({ name: angle, value: (pose.angle * Math.PI) / 180 });
    for (const g of block.geometry) {
      const id = instanceGeoId(inst.id, g.id);
      if (!present.has(id)) continue;
      if (g.type === "point") {
        const r = Math.hypot(g.x, g.y) * pose.scale;
        if (r < 1e-9) prims.push({ id: `${id}:rigid`, type: "p2p_coincident", p1_id: anchor, p2_id: id });
        else {
          prims.push({ id: `${id}:rigid`, type: "p2p_distance", p1_id: anchor, p2_id: id, distance: r });
          prims.push({ id: `${id}:bearing`, type: "p2p_angle_incr_angle", p1_id: anchor, p2_id: id, angle, incrAngle: Math.atan2(g.y, g.x) });
        }
      } else if (g.type === "circle") prims.push({ id: `${id}:rigid`, type: "circle_radius", c_id: id, radius: g.r * pose.scale });
    }
  }
  return { params, prims };
}

// --- Files -----------------------------------------------------------------------------------------

const FILE_FORMAT = "cadycam-sketch-block";

/** Block saved to a file (JSON), to reuse it in other sketches and parts. */
export function blockToFile(block: SkBlock): string {
  return JSON.stringify({ format: FILE_FORMAT, version: 1, block }, null, 1);
}

/** Reads a block file; null if it is not one. */
export function blockFromFile(text: string): SkBlock | null {
  try {
    const j = JSON.parse(text) as { format?: string; block?: SkBlock };
    const b = j.block;
    if (j.format !== FILE_FORMAT || !b || !Array.isArray(b.geometry)) return null;
    return { id: String(b.id ?? newId()), name: String(b.name ?? "Block"), geometry: b.geometry, constraints: b.constraints ?? [], dimensions: b.dimensions ?? [] };
  } catch {
    return null;
  }
}

/** Adds a block read from a file to the sketch (new identifier, name made unique). */
export function importBlock(s: SketchData, block: SkBlock, id: string = newId()): SkBlock {
  const names = new Set((s.blocks ?? []).map((b) => b.name));
  let name = block.name;
  for (let n = 2; names.has(name); n++) name = `${block.name} (${n})`;
  const b: SkBlock = { ...clone(block), id, name };
  (s.blocks ??= []).push(b);
  return b;
}
