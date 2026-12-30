import { assemblyDatumPlanes, IDENTITY, planeFrame, skeletonDisplayOf, type AssemblyComponent, type AssemblyDocument, type Mate, type MateRef, type SkeletonDisplay } from "@solidus-cad/sdk";
import { configurationState, expectedCopies, type ConfigurationState, liaisonGraph, solveMates, syncPatternCopies, type LiaisonGraph, type PatternContext, type SolveResult } from "@solidus-cad/assembly";

/**
 * Solving an assembly with sub-assemblies:
 * - rigid: the sub-assembly is a single body; constraints aimed at one of its parts are brought back
 *   into the occurrence's coordinate system;
 * - flexible: its direct parts become bodies of the system, with their internal constraints;
 *   their positions are stored in the occurrence (`flex`); the original sub-assembly is not modified.
 * The keys of sub-assembly parts are "occurrence/part" paths.
 */

export type Mat = number[];

export function mul(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/** Inverse of a displacement matrix (rotation + translation), column-major. */
export function invRigid(m: Mat): Mat {
  const r = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!]; // colonnes
  const t = [m[12]!, m[13]!, m[14]!];
  // Rᵀ: columns become rows.
  const out = [r[0]!, r[3]!, r[6]!, 0, r[1]!, r[4]!, r[7]!, 0, r[2]!, r[5]!, r[8]!, 0, 0, 0, 0, 1];
  for (let i = 0; i < 3; i++) out[12 + i] = -(out[i]! * t[0]! + out[4 + i]! * t[1]! + out[8 + i]! * t[2]!);
  return out;
}

function applyPoint(m: Mat, p: [number, number, number]): [number, number, number] {
  return [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as [number, number, number];
}

function applyDir(m: Mat, d: [number, number, number]): [number, number, number] {
  return [0, 1, 2].map((i) => m[i]! * d[0] + m[4 + i]! * d[1] + m[8 + i]! * d[2]) as [number, number, number];
}

/** Local position of a direct part of a sub-assembly, for a given occurrence. */
export function localOf(occ: AssemblyComponent, child: AssemblyComponent): Mat {
  return occ.flex?.[child.id] ?? child.matrix;
}

/** Matrix (in the `doc` coordinate system) of a part path "a/b/c", sub-assemblies included. */
export function pathMatrix(doc: AssemblyDocument, path: string[], getAsm: (id: string) => AssemblyDocument | undefined, depth = 0): Mat | null {
  const [head, ...rest] = path;
  const c = doc.components.find((x) => x.id === head);
  if (!c || depth > 16) return null;
  if (rest.length === 0) return c.matrix;
  const sub = c.assemblyId ? getAsm(c.assemblyId) : undefined;
  if (!sub) return null;
  const child = sub.components.find((x) => x.id === rest[0]);
  if (!child) return null;
  const inner = rest.length === 1 ? localOf(c, child) : (() => {
    const deeper = pathMatrix(sub, rest, getAsm, depth + 1);
    return deeper ? mul(localOf(c, child), mul(invRigid(child.matrix), deeper)) : null;
  })();
  return inner ? mul(c.matrix, inner) : null;
}

export interface Leaf {
  /** Occurrence path ("occurrence/part/…"). */
  key: string;
  partId: string;
  /** Matrix in the root assembly coordinate system. */
  matrix: Mat;
  name: string;
  hidden: boolean;
  skeleton: boolean;
  /** Display of the bodies of a skeleton (see `skeletonDisplayOf`), absent: ordinary part. */
  skeletonDisplay?: SkeletonDisplay;
  /** Occurrence color (that of the outermost colored occurrence on the path); absent: the part's. */
  color?: string;
  /** Occurrence opacity (that of the outermost occurrence on the path that sets one); absent: the part's. */
  opacity?: number;
}

/**
 * Parts of an occurrence, sub-assemblies expanded: each level applies the flexible positions
 * stored in the occurrence that contains it.
 */
export function leavesOf(
  c: AssemblyComponent,
  getAsm: (id: string) => AssemblyDocument | undefined,
  world: Mat = c.matrix,
  prefix = "",
  depth = 0,
  within?: ConfigurationState | null,
): Leaf[] {
  const key = prefix ? `${prefix}/${c.id}` : c.id;
  // Suppressed by the active configuration (or by the configuration of the sub-assembly that this occurrence of its
  // parent uses): out of the display, the bill of materials and the drawings.
  const own = c.pattern?.seed ?? c.id;
  if (c.suppressed && !within) return [];
  if (within?.suppressed.has(own)) return [];
  const hiddenHere = within ? within.hidden.has(own) : !!c.hidden;
  if (!c.assemblyId) return [{ key, partId: c.partId, matrix: world, name: c.name, hidden: hiddenHere, skeleton: !!c.skeleton, ...(c.skeleton ? { skeletonDisplay: skeletonDisplayOf(c) } : {}), ...(c.color ? { color: c.color } : {}), ...(c.opacity != null ? { opacity: c.opacity } : {}) }];
  const sub = getAsm(c.assemblyId);
  if (!sub || depth > 16) return [];
  // Configuration of the sub-assembly named by this occurrence (nested configurations): its suppressed / hidden lists.
  const state = configurationState(sub, within ? within.components[own] : c.configuration);
  return sub.components.flatMap((child) =>
    leavesOf(child, getAsm, mul(world, localOf(c, child)), key, depth + 1, state).map((l) => ({
      ...l,
      name: `${c.name} / ${l.name}`,
      hidden: l.hidden || hiddenHere,
      ...(c.color ? { color: c.color } : {}),
      ...(c.opacity != null ? { opacity: c.opacity } : {}),
    })),
  );
}

/** True if assembly `id` contains (directly or not) assembly `target`. */
export function containsAssembly(id: string, target: string, getAsm: (id: string) => AssemblyDocument | undefined, depth = 0): boolean {
  if (id === target) return true;
  const a = getAsm(id);
  if (!a || depth > 16) return false;
  return a.components.some((c) => !!c.assemblyId && containsAssembly(c.assemblyId, target, getAsm, depth + 1));
}

export interface FlexSolveResult extends SolveResult {
  /** Updates to apply: occurrence matrices and flexible positions. */
  updates: { id: string; matrix: Mat; flex?: Record<string, Mat> }[];
}

/** Body of the solver that carries the assembly reference planes (fixed, world frame). */
export const DATUM_BODY = "@datums";

/**
 * Bodies and constraints of the solver for an assembly: rigid occurrences, parts of the flexible sub-assemblies
 * (with their internal constraints), constraints brought into the frame of the body carrying each reference.
 */
export function assemblySystem(a: AssemblyDocument, getAsm: (id: string) => AssemblyDocument | undefined): { bodies: AssemblyComponent[]; mates: Mate[]; flexible: AssemblyComponent[] } {
  const bodies: AssemblyComponent[] = [];
  const mates: Mate[] = [];
  /** Solver body targeted by a key, and the key's matrix in that body's coordinate system. */
  const bodyOf = new Map<string, { body: string; local: Mat }>();
  const flexible: AssemblyComponent[] = [];

  for (const c of a.components) {
    // Suppressed occurrence: out of the solve (its constraints find no body and are skipped).
    if (c.suppressed) continue;
    const sub = c.assemblyId ? getAsm(c.assemblyId) : undefined;
    if (!sub || !c.flexible) {
      // Pattern copy: driven by its seed, a fixed support for the solver.
      bodies.push(c.pattern ? { ...c, fixed: true } : { ...c });
      bodyOf.set(c.id, { body: c.id, local: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
      continue;
    }
    flexible.push(c);
    for (const child of sub.components) {
      const key = `${c.id}/${child.id}`;
      bodies.push({ ...child, id: key, matrix: mul(c.matrix, localOf(c, child)), fixed: !!(c.fixed && child.fixed) });
      bodyOf.set(key, { body: key, local: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
    }
    // Internal constraints of the sub-assembly, between its direct parts.
    for (const m of sub.mates) {
      mates.push({ ...m, id: `${c.id}/${m.id}`, a: { ...m.a, component: `${c.id}/${m.a.component}` }, b: { ...m.b, component: `${c.id}/${m.b.component}` } });
    }
  }

  // Assembly reference planes: carried by a fictitious fixed body (world coordinate system).
  const datumBody = DATUM_BODY;
  const datums = a.mates.some((m) => m.a.datum || m.b.datum)
    ? assemblyDatumPlanes(a.planes ?? [], (k) => pathMatrix(a, k.split("/"), getAsm) ?? undefined)
    : null;
  if (datums) {
    bodies.push({ id: datumBody, name: "", partId: "", matrix: [...IDENTITY], fixed: true });
    bodyOf.set(datumBody, { body: datumBody, local: [...IDENTITY] });
  }

  /** Body that carries a reference, and the transform from the targeted part's coordinate system (by its path) to that body's. */
  const carrier = (ref: MateRef): { body: string; inBody: Mat } | null => {
    if (ref.datum) return { body: datumBody, inBody: [...IDENTITY] };
    const path = ref.component.split("/");
    // Body: the occurrence (rigid) or "occurrence/part" (flexible).
    const bodyKey = bodyOf.has(path.slice(0, 2).join("/")) ? path.slice(0, 2).join("/") : path[0]!;
    const b = bodyOf.get(bodyKey);
    if (!b) return null;
    const body = bodies.find((x) => x.id === b.body)!;
    const world = pathMatrix(a, path, getAsm);
    if (!world) return null;
    return { body: b.body, inBody: mul(invRigid(path.length > 1 && bodyKey === path[0] ? a.components.find((x) => x.id === path[0])!.matrix : body.matrix), world) };
  };

  /** Brings a reference (coordinate system of the part targeted by its path) into the coordinate system of the body carrying it. */
  const mapRef = (ref: MateRef, c: { body: string; inBody: Mat }): MateRef | null => {
    if (ref.datum) {
      // "@XY", "@XZ", "@YZ": base planes of the assembly (fixed, through the origin).
      const base = /^@(XY|XZ|YZ)$/.exec(ref.datum)?.[1] as "XY" | "XZ" | "YZ" | undefined;
      const f = base ? planeFrame(base, 0) : datums?.get(ref.datum)?.frame;
      if (!f) return null;
      return { ...ref, component: datumBody, kind: "plane", p: [f.origin.x, f.origin.y, f.origin.z], d: [f.normal.x, f.normal.y, f.normal.z] };
    }
    const m = c.inBody;
    return { ...ref, component: c.body, p: applyPoint(m, ref.p), d: applyDir(m, ref.d), u: ref.u ? applyDir(m, ref.u) : undefined };
  };
  for (const m of a.mates) {
    const ca = carrier(m.a);
    const cb = carrier(m.b);
    const ma = ca && mapRef(m.a, ca);
    const mb = cb && mapRef(m.b, cb);
    if (!ma || !mb) continue;
    // Rotary driver: its reference directions (part coordinate systems) follow the same transform as the references.
    const drive = m.drive && [m.drive].flat().map((d) => ({ ...d, ua: d.ua && applyDir(ca.inBody, d.ua), ub: d.ub && applyDir(cb.inBody, d.ub) }));
    mates.push({ ...m, a: ma, b: mb, drive });
  }
  return { bodies, mates, flexible };
}

/** Kinematic liaison graph of an assembly (at its current, solved, pose). */
export function assemblyLiaisons(a: AssemblyDocument, getAsm: (id: string) => AssemblyDocument | undefined): LiaisonGraph {
  const { bodies, mates } = assemblySystem(a, getAsm);
  return liaisonGraph(bodies, mates);
}

type Box = { lo: [number, number, number]; hi: [number, number, number] };
/** Bounding box of the displayed parts, in their own frame (set by the workspace, which holds their meshes). */
let partBox: ((partId: string) => Box | undefined) | undefined;
export function setPartBoxes(fn: (partId: string) => Box | undefined): void {
  partBox = fn;
}

const boxCenter = (b: Box): [number, number, number] => [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2];

/**
 * Center of the bounding box of a sub-assembly occurrence in its own frame: boxes of its parts (skeletons
 * excluded) placed by their poses in the occurrence, internal poses of a flexible one included.
 */
export function occurrenceCenter(c: AssemblyComponent, getAsm: (id: string) => AssemblyDocument | undefined): [number, number, number] | undefined {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const l of leavesOf(c, getAsm, [...IDENTITY])) {
    const b = l.skeleton ? undefined : partBox?.(l.partId);
    if (!b) continue;
    for (let i = 0; i < 8; i++) {
      const p = [i & 1 ? b.hi[0] : b.lo[0], i & 2 ? b.hi[1] : b.lo[1], i & 4 ? b.hi[2] : b.lo[2]];
      for (let k = 0; k < 3; k++) {
        const v = l.matrix[k]! * p[0]! + l.matrix[4 + k]! * p[1]! + l.matrix[8 + k]! * p[2]! + l.matrix[12 + k]!;
        if (v < lo[k]!) lo[k] = v;
        if (v > hi[k]!) hi[k] = v;
      }
    }
  }
  return Number.isFinite(lo[0]) ? boxCenter({ lo: lo as Box["lo"], hi: hi as Box["hi"] }) : undefined;
}

/**
 * World matrices and reference planes of an assembly, for its patterns.
 * `override`: matrices of top-level occurrences replacing those of the document (solve in progress).
 */
export function patternContext(a: AssemblyDocument, getAsm: (id: string) => AssemblyDocument | undefined, override?: Map<string, Mat>): PatternContext {
  const doc = override?.size ? { ...a, components: a.components.map((c) => (override.has(c.id) ? { ...c, matrix: override.get(c.id)! } : c)) } : a;
  let datums: ReturnType<typeof assemblyDatumPlanes> | null = null;
  return {
    matrix: (key) => pathMatrix(doc, key.split("/"), getAsm) ?? undefined,
    center: (partId) => {
      const b = partBox?.(partId);
      return b ? boxCenter(b) : undefined;
    },
    occurrenceCenter: (c) => occurrenceCenter(c, getAsm),
    datum: (id) => {
      datums ??= assemblyDatumPlanes(doc.planes ?? [], (k) => pathMatrix(doc, k.split("/"), getAsm) ?? undefined);
      const f = datums.get(id)?.frame;
      return f ? { origin: [f.origin.x, f.origin.y, f.origin.z], normal: [f.normal.x, f.normal.y, f.normal.z] } : undefined;
    },
  };
}

/** Brings the pattern copies of `a` in line with its patterns (mutates `a`); returns the errors per pattern. */
export function syncPatterns(a: AssemblyDocument, getAsm: (id: string) => AssemblyDocument | undefined): Record<string, string> {
  if (!a.patterns?.length && !a.components.some((c) => c.pattern)) return {};
  return syncPatternCopies(a, patternContext(a, getAsm)).errors;
}

/**
 * `pull`: target poses of solver bodies (occurrence id, or "occurrence/part" in a flexible sub-assembly) during a move.
 * `prefer`: solver bodies expected to move (new constraint), the others staying in place as far as possible.
 */
export function solveAssembly(a: AssemblyDocument, getAsm: (id: string) => AssemblyDocument | undefined, opts: { pull?: Map<string, Mat>; prefer?: Set<string> } = {}): FlexSolveResult {
  const first = solveRigid(a, getAsm, opts);
  if (!a.patterns?.length) return first;
  // Pattern copies: placed from the solved seeds.
  const solved = new Map(first.updates.map((u) => [u.id, u.matrix]));
  const copies = expectedCopies({ ...a, components: a.components.map((c) => (solved.has(c.id) ? { ...c, matrix: solved.get(c.id)! } : c)) }, patternContext(a, getAsm, solved)).copies;
  const present = new Map(a.components.filter((c) => c.pattern).map((c) => [c.id, c]));
  const moved = copies.filter((w) => present.has(w.id) && present.get(w.id)!.matrix.some((v, i) => Math.abs(v - w.matrix[i]!) > 1e-9));
  if (!moved.length) return first;
  const movedIds = new Set(moved.map((w) => w.id));
  const placed = new Map(moved.map((w) => [w.id, w.matrix]));
  const touched = a.mates.some((m) => !m.suppressed && (movedIds.has(m.a.component.split("/")[0]!) || movedIds.has(m.b.component.split("/")[0]!)));
  if (!touched) return { ...first, updates: [...first.updates, ...moved.map((w) => ({ id: w.id, matrix: w.matrix }))] };
  // Copies carrying constraints: second pass with the copies in place (the seeds kept at their solved pose).
  const next = { ...a, components: a.components.map((c) => (solved.has(c.id) ? { ...c, matrix: solved.get(c.id)!, flex: first.updates.find((u) => u.id === c.id)?.flex ?? c.flex } : placed.has(c.id) ? { ...c, matrix: placed.get(c.id)! } : c)) };
  const second = solveRigid(next, getAsm, {});
  const merged = new Map(first.updates.map((u) => [u.id, u]));
  for (const w of moved) merged.set(w.id, { id: w.id, matrix: w.matrix });
  for (const u of second.updates) merged.set(u.id, u);
  return { ...second, updates: [...merged.values()] };
}

function solveRigid(a: AssemblyDocument, getAsm: (id: string) => AssemblyDocument | undefined, opts: { pull?: Map<string, Mat>; prefer?: Set<string> }): FlexSolveResult {
  const { bodies, mates, flexible } = assemblySystem(a, getAsm);
  const r = solveMates(bodies, mates, undefined, { pull: opts.pull, prefer: opts.prefer });
  const world = (id: string) => r.matrices[id] ?? bodies.find((b) => b.id === id)!.matrix;
  const updates: FlexSolveResult["updates"] = [];
  for (const c of a.components) {
    if (!flexible.includes(c)) {
      if (r.matrices[c.id]) updates.push({ id: c.id, matrix: r.matrices[c.id]! });
      continue;
    }
    const sub = getAsm(c.assemblyId!)!;
    // Anchor part: the first fixed part of the sub-assembly (otherwise the first part) carries the occurrence.
    const anchor = sub.components.find((x) => x.fixed) ?? sub.components[0];
    if (!anchor) continue;
    const occ = mul(world(`${c.id}/${anchor.id}`), invRigid(localOf(c, anchor)));
    const inv = invRigid(occ);
    const flex: Record<string, Mat> = {};
    for (const child of sub.components) flex[child.id] = mul(inv, world(`${c.id}/${child.id}`));
    updates.push({ id: c.id, matrix: occ, flex });
  }
  return { ...r, updates };
}
