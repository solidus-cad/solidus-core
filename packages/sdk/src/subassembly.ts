import { createAssemblyDocument, envelopeDisplayOf, IDENTITY, type AssemblyComponent, type AssemblyDocument, type Mate, type MateRef, type MateTopo, type Matrix4, type SkeletonDisplay } from "./assembly.ts";
import type { DatumRef } from "./datum.ts";
import { newId, type PartDocument } from "./document.ts";
import { partEnvelopes } from "./interfaces.ts";
import type { MeshPayload } from "./kernel.ts";

/**
 * Part ↔ sub-assembly conversions inside an assembly (top-down design):
 * - "Convert to sub-assembly": a part occurrence becomes, in place (same id, same matrix), an occurrence of a new
 *   sub-assembly that holds the part (or one part per body); every reference of the parent to the part (constraints,
 *   reference planes, patterns, PMI, comment pins) now designates the sub-occurrence that carries the element;
 * - "Merge into part": the reverse, for a sub-assembly that holds a single part.
 * Pure functions on the documents: the application supplies the sub-assembly and, per body, the child occurrence.
 */

/** Body of a part carrying a topological name (face or edge; a vertex is named after its edge), from its mesh. */
export function bodyOfTopo(mesh: Pick<MeshPayload, "names" | "bodies">, topo: MateTopo): string | undefined {
  const list = topo.element === "face" ? mesh.names?.faces : mesh.names?.edges;
  const id = list?.indexOf(topo.name) ?? -1;
  if (id < 0) return undefined;
  const range = (b: NonNullable<MeshPayload["bodies"]>[number]) => (topo.element === "face" ? b.faces : b.edges);
  return mesh.bodies?.find((b) => id >= range(b)[0] && id < range(b)[0] + range(b)[1])?.id;
}

/**
 * Sub-assembly built from a part: each entry becomes an occurrence at the origin of the sub-assembly (same frame as
 * the part), the first one fixed. Several entries: one part per body of a multi-body part.
 */
export function subassemblyOf(name: string, parts: readonly { partId: string; name: string }[]): AssemblyDocument {
  const a = createAssemblyDocument(name);
  a.components = parts.map((p, i) => ({ id: newId(), name: `${p.name} <1>`, partId: p.partId, matrix: [...IDENTITY], ...(i === 0 ? { fixed: true } : {}) }));
  return a;
}

/** A reference of the parent brought to a sub-occurrence. */
export interface RemappedRef {
  kind: "mate" | "plane" | "pattern" | "pmi" | "comment";
  /** Identifier of the constraint, plane, pattern, annotation or comment. */
  id: string;
  side?: "a" | "b";
  from: string;
  to: string;
}

/** A constraint side that could not be brought to a sub-occurrence: flagged (`Mate.unresolved`), to designate again. */
export interface UnmappedRef {
  mate: string;
  side: "a" | "b";
  component: string;
  reason: "body";
}

export interface ConvertResult {
  remapped: RemappedRef[];
  unmapped: UnmappedRef[];
}

/**
 * Child occurrence (id in the sub-assembly) that carries a referenced element: null when it cannot be told (element of
 * a body that no part took). References without a named element (geometry, planes, pins) are given `{}`.
 */
export type ChildFor = (ref: { topo?: MateTopo; iface?: string; sketchRef?: { sketch: string; entity: string } }) => string | null;

function flagLost(m: Mate, side: "a" | "b"): void {
  m.unresolved = m.unresolved && m.unresolved !== side ? "ab" : side;
}

/**
 * Turns the part occurrences `occIds` of `a` into occurrences of sub-assembly `sub`, in place: same id, same matrix,
 * `partId` emptied, `assemblyId` filled. The children of `sub` sit at its origin, so the coordinates of the references
 * (part frame) stay valid: only their component path changes, `occ` → `occ/child`. Mutates `a`.
 */
export function convertToSubassembly(a: AssemblyDocument, occIds: readonly string[], sub: AssemblyDocument, childFor: ChildFor): ConvertResult {
  const ids = new Set(occIds.filter((id) => a.components.some((c) => c.id === id && !c.assemblyId && !!c.partId)));
  const first = sub.components[0]?.id;
  const out: ConvertResult = { remapped: [], unmapped: [] };
  if (!ids.size || !first) return out;
  for (const c of a.components) {
    if (!ids.has(c.id)) continue;
    c.partId = "";
    c.assemblyId = sub.id;
    delete c.flexible;
    delete c.flex;
    delete c.skeleton;
    delete c.skeletonDisplay;
    delete c.ifacesOnly;
    delete c.envelopeDisplay;
  }
  const path = (occ: string, child: string) => `${occ}/${child}`;
  // Constraints: each side on a converted occurrence goes to the child carrying its element.
  for (const m of a.mates) {
    for (const side of ["a", "b"] as const) {
      const ref: MateRef = m[side];
      if (ref.datum || !ids.has(ref.component)) continue;
      const child = childFor({ ...(ref.topo ? { topo: ref.topo } : {}), ...(ref.iface ? { iface: ref.iface } : {}), ...(ref.sketchRef ? { sketchRef: ref.sketchRef } : {}) });
      const from = ref.component;
      ref.component = path(from, child ?? first);
      if (child) out.remapped.push({ kind: "mate", id: m.id, side, from, to: ref.component });
      else {
        flagLost(m, side);
        out.unmapped.push({ mate: m.id, side, component: from, reason: "body" });
      }
    }
  }
  // Geometric references (part frame): any child shares the frame of the part, the first one takes them.
  const datum = (r: DatumRef | null | undefined, kind: RemappedRef["kind"], id: string) => {
    if (r && "component" in r && r.component && ids.has(r.component)) {
      const from = r.component;
      r.component = path(from, first);
      out.remapped.push({ kind, id, from, to: r.component });
    }
  };
  for (const p of a.planes ?? []) for (const r of p.def.refs) datum(r, "plane", p.id);
  for (const p of a.patterns ?? []) {
    datum(p.ref, "pattern", p.id);
    datum(p.ref2, "pattern", p.id);
    if (p.edges && ids.has(p.edges.component)) {
      const e0 = p.edges.edges[0];
      const child = (e0?.name && e0.kind === "edge" ? childFor({ topo: { element: "edge", name: e0.name } }) : null) ?? first;
      out.remapped.push({ kind: "pattern", id: p.id, from: p.edges.component, to: path(p.edges.component, child) });
      p.edges.component = path(p.edges.component, child);
    }
    if (p.start && ids.has(p.start.component)) {
      out.remapped.push({ kind: "pattern", id: p.id, from: p.start.component, to: path(p.start.component, first) });
      p.start.component = path(p.start.component, first);
    }
  }
  for (const n of a.pmi ?? []) {
    for (const at of n.at) {
      if (!at.occ || !ids.has(at.occ)) continue;
      out.remapped.push({ kind: "pmi", id: n.id, from: at.occ, to: path(at.occ, first) });
      at.occ = path(at.occ, first);
    }
  }
  for (const k of a.comments ?? []) {
    if (!k.anchor?.occ || !ids.has(k.anchor.occ)) continue;
    out.remapped.push({ kind: "comment", id: k.id, from: k.anchor.occ, to: path(k.anchor.occ, first) });
    k.anchor.occ = path(k.anchor.occ, first);
  }
  return out;
}

/** True if occurrence `c` holds a sub-assembly made of a single part (the case "Merge into part" handles). */
export function singlePartOf(c: Pick<AssemblyComponent, "assemblyId">, sub: AssemblyDocument | undefined): AssemblyComponent | null {
  if (!c.assemblyId || !sub) return null;
  const solid = sub.components.filter((x) => !x.suppressed);
  return solid.length === 1 && !solid[0]!.assemblyId && !!solid[0]!.partId && !solid[0]!.skeleton && !sub.mates.length ? solid[0]! : null;
}

function mul(a: Matrix4, b: Matrix4): Matrix4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/**
 * Reverse of `convertToSubassembly` for sub-assemblies holding a single part: the occurrences `occIds` of `sub`
 * designate the part again (same id; matrix composed with the position of the part in the sub-assembly), the
 * references to `occ/child` come back to `occ`. Mutates `a`; returns the remapped references.
 */
export function mergeSubassembly(a: AssemblyDocument, occIds: readonly string[], sub: AssemblyDocument): RemappedRef[] {
  const child = singlePartOf({ assemblyId: sub.id }, sub);
  const out: RemappedRef[] = [];
  if (!child) return out;
  const ids = new Set(occIds.filter((id) => a.components.some((c) => c.id === id && c.assemblyId === sub.id)));
  for (const c of a.components) {
    if (!ids.has(c.id)) continue;
    c.matrix = mul(c.matrix, c.flex?.[child.id] ?? child.matrix);
    c.partId = child.partId;
    delete c.assemblyId;
    delete c.flexible;
    delete c.flex;
  }
  const back = (v: string): string | null => {
    const [head, rest] = [v.slice(0, v.indexOf("/")), v.slice(v.indexOf("/") + 1)];
    return v.includes("/") && ids.has(head) && rest === child.id ? head : null;
  };
  for (const m of a.mates) {
    for (const side of ["a", "b"] as const) {
      const to = back(m[side].component);
      if (!to) continue;
      out.push({ kind: "mate", id: m.id, side, from: m[side].component, to });
      m[side].component = to;
    }
  }
  const datum = (r: DatumRef | null | undefined, kind: RemappedRef["kind"], id: string) => {
    const to = r && "component" in r && r.component ? back(r.component) : null;
    if (r && "component" in r && to) {
      out.push({ kind, id, from: r.component!, to });
      r.component = to;
    }
  };
  for (const p of a.planes ?? []) for (const r of p.def.refs) datum(r, "plane", p.id);
  for (const p of a.patterns ?? []) {
    datum(p.ref, "pattern", p.id);
    datum(p.ref2, "pattern", p.id);
    const e = p.edges ? back(p.edges.component) : null;
    if (p.edges && e) p.edges.component = e;
    const s = p.start ? back(p.start.component) : null;
    if (p.start && s) p.start.component = s;
  }
  for (const n of a.pmi ?? []) for (const at of n.at) if (at.occ && back(at.occ)) at.occ = back(at.occ)!;
  for (const k of a.comments ?? []) if (k.anchor?.occ && back(k.anchor.occ)) k.anchor.occ = back(k.anchor.occ)!;
  return out;
}

/**
 * Display of the reserved envelopes of a top-level skeleton occurrence, by body of its part (see `envelopeDisplayOf`):
 * what the view draws differently from the rest of the skeleton.
 */
export function envelopeBodies(a: Pick<AssemblyDocument, "components">, c: AssemblyComponent, part: Pick<PartDocument, "interfaces"> | undefined): Map<string, SkeletonDisplay> {
  const out = new Map<string, SkeletonDisplay>();
  if (!c.skeleton || !part) return out;
  for (const e of partEnvelopes(part)) out.set(e.ref.body!, envelopeDisplayOf(a, c, e.id));
  return out;
}
