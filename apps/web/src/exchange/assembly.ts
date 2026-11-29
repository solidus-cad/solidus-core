import type { Matrix4 } from "@solidus-cad/sdk";

/**
 * Product structure of an assembly read by the cadmpeg converter (CADIR JSON of `cadmpeg convert x.sldasm -o x.cadir`):
 * the occurrence tree, whose leaves name their component by the path of its file. The converter does not open those
 * files: Solidus converts each component the user gives with the assembly and places it (files.ts).
 *
 * CADIR (cadmpeg-ir, products.rs): `model.occurrences[]` = { id, prototype, parent, ordinal, transform, name?,
 * visible? }; `prototype` = { scope: "local", definition } | { scope: "external", document: { resolution: "path",
 * path } | …, object? } | { scope: "unresolved" }; `parent` = { kind: "root" } | { kind: "occurrence", occurrence };
 * `transform` = 3 rows of 4 (column-vector form, rotation then translation), in millimetres, relative to the parent.
 */

/** A placed component of the assembly, in the frame of the assembly. */
export interface AssemblyLeaf {
  /** Path stored by the assembly (as written on the machine that saved it). */
  path: string;
  /** File name of that path. */
  file: string;
  /** Occurrence name ("Bride-1"). */
  name: string;
  /** Column-major placement in the assembly, millimetres. */
  matrix: Matrix4;
  hidden: boolean;
  /** Configuration of the component, when the assembly names one. */
  configuration?: string;
}

export interface AssemblyStructure {
  leaves: AssemblyLeaf[];
  /** Occurrences whose component is not a file path (virtual components, unresolved references). */
  unresolved: string[];
}

interface Occ {
  id: string;
  prototype?: { scope?: string; document?: { resolution?: string; path?: string }; object?: string };
  parent?: { kind?: string; occurrence?: string };
  ordinal?: number;
  transform?: number[][];
  name?: string;
  visible?: boolean;
}

const IDENTITY: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 3×4 rows (column-vector form) → column-major 4×4. */
function matrixOf(rows: unknown): Matrix4 {
  if (!Array.isArray(rows) || rows.length !== 3 || !rows.every((r) => Array.isArray(r) && r.length === 4 && r.every((v) => Number.isFinite(v)))) return [...IDENTITY];
  const m = rows as number[][];
  return [m[0]![0]!, m[1]![0]!, m[2]![0]!, 0, m[0]![1]!, m[1]![1]!, m[2]![1]!, 0, m[0]![2]!, m[1]![2]!, m[2]![2]!, 0, m[0]![3]!, m[1]![3]!, m[2]![3]!, 1];
}

function mul(a: Matrix4, b: Matrix4): Matrix4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out as Matrix4;
}

/** File name of a stored path, Windows or Unix. */
export const fileOfPath = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The arena as a list (arrays in CADIR; an id-keyed object is accepted too). */
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : []);

/** Placed components of a CADIR document (text or parsed), in tree order, subassemblies expanded. */
export function assemblyStructure(cadir: string | unknown): AssemblyStructure {
  const doc = (typeof cadir === "string" ? JSON.parse(cadir) : cadir) as { model?: { occurrences?: unknown } };
  const occs = listOf(doc?.model?.occurrences).filter((o): o is Occ => !!o && typeof o === "object" && typeof (o as Occ).id === "string");
  const byId = new Map(occs.map((o) => [o.id, o]));
  const world = new Map<string, Matrix4>();
  const hidden = new Map<string, boolean>();
  const place = (o: Occ, depth = 0): Matrix4 => {
    const known = world.get(o.id);
    if (known) return known;
    const parent = o.parent?.kind === "occurrence" && o.parent.occurrence ? byId.get(o.parent.occurrence) : undefined;
    const local = matrixOf(o.transform);
    const m = parent && depth < 64 ? mul(place(parent, depth + 1), local) : local;
    world.set(o.id, m);
    hidden.set(o.id, o.visible === false || (!!parent && depth < 64 && isHidden(parent, depth + 1)));
    return m;
  };
  const isHidden = (o: Occ, depth: number): boolean => {
    place(o, depth);
    return hidden.get(o.id) ?? false;
  };
  // Tree order: by depth-first walk from the roots, children by ordinal.
  const children = new Map<string, Occ[]>();
  const roots: Occ[] = [];
  for (const o of occs) {
    const p = o.parent?.kind === "occurrence" ? o.parent.occurrence : undefined;
    if (p && byId.has(p)) children.set(p, [...(children.get(p) ?? []), o]);
    else roots.push(o);
  }
  const ordered: Occ[] = [];
  const walk = (list: Occ[], depth: number) => {
    for (const o of [...list].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))) {
      ordered.push(o);
      if (depth < 64) walk(children.get(o.id) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  const leaves: AssemblyLeaf[] = [];
  const unresolved: string[] = [];
  for (const o of ordered) {
    const proto = o.prototype;
    if (proto?.scope === "local") continue;
    const path = proto?.scope === "external" && proto.document?.resolution === "path" ? proto.document.path : undefined;
    if (!path) {
      // The root occurrence (the assembly itself) has a local prototype; anything else here is not placeable.
      if (o.parent?.kind === "occurrence") unresolved.push(o.name ?? o.id);
      continue;
    }
    const file = fileOfPath(path);
    leaves.push({
      path,
      file,
      name: o.name ?? file.replace(/\.[^.]+$/, ""),
      matrix: place(o),
      hidden: isHidden(o, 0),
      ...(proto?.object ? { configuration: proto.object } : {}),
    });
  }
  return { leaves, unresolved };
}

/**
 * The given file for each component file name (compared without case: SolidWorks paths keep the case of the
 * machine that saved them), and the component files not given.
 */
export function matchComponents<F extends { name: string }>(leaves: AssemblyLeaf[], files: F[]): { found: Map<string, F>; missing: string[] } {
  const byName = new Map(files.map((f) => [fileOfPath(f.name).toLowerCase(), f]));
  const found = new Map<string, F>();
  const missing: string[] = [];
  for (const l of leaves) {
    const key = l.file.toLowerCase();
    if (found.has(key) || missing.includes(l.file)) continue;
    const f = byName.get(key);
    if (f) found.set(key, f);
    else missing.push(l.file);
  }
  return { found, missing };
}
