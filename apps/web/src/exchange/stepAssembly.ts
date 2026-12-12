import type { Matrix4 } from "@solidus-cad/sdk";

/**
 * Product structure of a STEP file (AP203 / AP214 / AP242), read here because the kernel's OCCT is built without
 * XCAF (core/CONCEPTION.md): it reads the geometry of a whole file as one shape, without names nor structure.
 *
 * Read: PRODUCT ← PRODUCT_DEFINITION_FORMATION ← PRODUCT_DEFINITION (one per product); the occurrences
 * NEXT_ASSEMBLY_USAGE_OCCURRENCE (parent PD, child PD), each placed by a CONTEXT_DEPENDENT_SHAPE_REPRESENTATION
 * whose REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION carries an ITEM_DEFINED_TRANSFORMATION (two
 * AXIS2_PLACEMENT_3D); the geometry of a product: PRODUCT_DEFINITION_SHAPE → SHAPE_DEFINITION_REPRESENTATION →
 * shape representation, and the representations tied to it by plain SHAPE_REPRESENTATION_RELATIONSHIPs (B-Rep).
 *
 * Each part is then written as a STEP file of its own (`partStep`): the entities reachable from its product and
 * its representations, which the kernel reads as before.
 */

type Arg = number | string | null | { ref: number } | { enum: string } | { type: string; args: Arg[] } | Arg[];

interface Entity {
  /** Text of the record, "#12=…;" included. */
  text: string;
  /** Instances referenced, in order. */
  refs: number[];
  /** Type names (several for a complex instance "(A(…)B(…))"), upper case. */
  types: string[];
  /** Body after "=" without the final ";" (parsed on demand). */
  body: string;
}

export interface StepFile {
  header: string;
  entities: Map<number, Entity>;
}

/** Reads the records of the DATA section (strings, comments and complex instances handled). */
export function parseStep(text: string): StepFile {
  const entities = new Map<number, Entity>();
  const data = text.search(/\bDATA\s*(\([^)]*\))?\s*;/i);
  if (data < 0) throw new Error("STEP: no DATA section");
  const header = text.slice(0, data);
  let i = text.indexOf(";", data) + 1;
  const n = text.length;
  while (i < n) {
    // Start of a record: "#id", or the end of the section.
    while (i < n && text[i] !== "#" && !(text[i] === "E" && text.startsWith("ENDSEC", i))) {
      if (text[i] === "/" && text[i + 1] === "*") i = Math.max(i + 2, text.indexOf("*/", i + 2) + 2);
      else i++;
    }
    if (i >= n || text[i] !== "#") break;
    const start = i;
    let j = i + 1;
    while (j < n && text.charCodeAt(j) >= 48 && text.charCodeAt(j) <= 57) j++;
    const id = Number(text.slice(i + 1, j));
    const eq = text.indexOf("=", j);
    const refs: number[] = [];
    const types: string[] = [];
    let b = eq + 1;
    while (b < n && /\s/.test(text[b]!)) b++;
    // Complex instance "(A(…)B(…))": its type names are at depth 1; simple instance: the name at depth 0.
    const typeDepth = text[b] === "(" ? 1 : 0;
    let depth = 0;
    let k = b;
    for (; k < n; k++) {
      const c = text[k]!;
      if (c === "'") {
        // String: '' is an escaped quote.
        k++;
        while (k < n && !(text[k] === "'" && text[k + 1] !== "'")) k += text[k] === "'" ? 2 : 1;
      } else if (c === "/" && text[k + 1] === "*") k = text.indexOf("*/", k + 2) + 1;
      else if (c === "#") {
        let e = k + 1;
        while (e < n && text.charCodeAt(e) >= 48 && text.charCodeAt(e) <= 57) e++;
        if (e > k + 1) refs.push(Number(text.slice(k + 1, e)));
        k = e - 1;
      } else if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (c === ";" && depth === 0) break;
      else if (depth === typeDepth && /[A-Za-z_]/.test(c)) {
        let e = k;
        while (e < n && /[A-Za-z0-9_]/.test(text[e]!)) e++;
        types.push(text.slice(k, e).toUpperCase());
        k = e - 1;
      }
    }
    entities.set(id, { text: text.slice(start, k + 1), refs, types, body: text.slice(eq + 1, k).trim() });
    i = k + 1;
  }
  return { header, entities };
}

/** Parameters of a parenthesized list starting at `s[at]` = "(". */
function parseList(s: string, at: number): [Arg[], number] {
  const out: Arg[] = [];
  let i = at + 1;
  const skip = () => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  for (;;) {
    skip();
    const c = s[i];
    if (c === undefined) return [out, i];
    if (c === ")") return [out, i + 1];
    if (c === ",") {
      i++;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      let v = "";
      while (j < s.length) {
        if (s[j] === "'") {
          if (s[j + 1] === "'") (v += "'"), (j += 2);
          else break;
        } else v += s[j++];
      }
      out.push(v);
      i = j + 1;
    } else if (c === "#") {
      let j = i + 1;
      while (/[0-9]/.test(s[j] ?? "")) j++;
      out.push({ ref: Number(s.slice(i + 1, j)) });
      i = j;
    } else if (c === "$" || c === "*") {
      out.push(null);
      i++;
    } else if (c === ".") {
      const j = s.indexOf(".", i + 1);
      out.push({ enum: s.slice(i + 1, j).toUpperCase() });
      i = j + 1;
    } else if (c === "(") {
      const [list, j] = parseList(s, i);
      out.push(list);
      i = j;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (/[A-Za-z0-9_]/.test(s[j] ?? "")) j++;
      const type = s.slice(i, j).toUpperCase();
      i = j;
      skip();
      if (s[i] === "(") {
        const [args, k] = parseList(s, i);
        out.push({ type, args });
        i = k;
      } else out.push({ enum: type });
    } else {
      let j = i;
      while (j < s.length && !/[,)\s]/.test(s[j]!)) j++;
      out.push(Number(s.slice(i, j)));
      i = j;
    }
  }
}

/** Parameters of each type of an instance (a complex instance has several). */
function partsOf(e: Entity): Map<string, Arg[]> {
  const out = new Map<string, Arg[]>();
  const b = e.body;
  if (b.startsWith("(")) {
    const [list] = parseList(b, 0);
    for (const p of list) if (p && typeof p === "object" && "type" in p) out.set(p.type, p.args);
  } else {
    const at = b.indexOf("(");
    out.set(b.slice(0, at).trim().toUpperCase(), parseList(b, at)[0]);
  }
  return out;
}

const refOf = (a: Arg | undefined): number | null => (a && typeof a === "object" && "ref" in a ? a.ref : null);
const strOf = (a: Arg | undefined): string => (typeof a === "string" ? a : "");
const numsOf = (a: Arg | undefined): number[] => (Array.isArray(a) ? a.map((v) => (typeof v === "number" ? v : typeof v === "object" && v && "args" in v ? Number(v.args[0]) : NaN)) : []);

/** Decodes the \X2\…\X0\ and \X\hh escapes of STEP strings. */
export function decodeStepString(s: string): string {
  // Read as latin1: a name written in UTF-8 (frequent despite the standard) is decoded again.
  if (/[\u0080-\u00ff]/.test(s)) {
    try {
      s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff));
    } catch {
      // really latin1
    }
  }
  return s
    .replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, hex: string) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((h) => parseInt(h, 16))))
    .replace(/\\X\\([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\S\\(.)/g, (_, c: string) => String.fromCharCode(c.charCodeAt(0) + 128));
}

// --- Matrices (column-major, as Matrix4) ---------------------------------------------------------------------

const IDENTITY: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: Matrix4, b: Matrix4): Matrix4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out as Matrix4;
}

/** Inverse of a rigid placement (orthonormal rotation + translation). */
function invRigid(m: Matrix4): Matrix4 {
  const r = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
  const t = [m[12]!, m[13]!, m[14]!];
  // Transposed rotation; translation −Rᵀ·t.
  const tx = -(r[0]! * t[0]! + r[1]! * t[1]! + r[2]! * t[2]!);
  const ty = -(r[3]! * t[0]! + r[4]! * t[1]! + r[5]! * t[2]!);
  const tz = -(r[6]! * t[0]! + r[7]! * t[1]! + r[8]! * t[2]!);
  return [r[0]!, r[3]!, r[6]!, 0, r[1]!, r[4]!, r[7]!, 0, r[2]!, r[5]!, r[8]!, 0, tx, ty, tz, 1];
}

const norm = (v: number[]): number[] | null => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return l > 1e-12 ? v.map((x) => x / l) : null;
};
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];

// --- Product structure -----------------------------------------------------------------------------------------

/** A product of the file: a part (geometry) or an assembly (occurrences), or both. */
export interface StepProduct {
  /** PRODUCT_DEFINITION instance. */
  pd: number;
  name: string;
  /** Occurrences of other products in this one, placements in its frame (mm). */
  children: { pd: number; name: string; matrix: Matrix4 }[];
  /** Representations holding its own geometry (empty: no geometry of its own). */
  shapes: number[];
  /** Instances that start its own STEP file (definition, shape, representations and their links). */
  seeds: number[];
  /** Colors of its geometry (STYLED_ITEM), absent when the file gives none. */
  colors?: StepColors;
}

/** Colors of a part read in the STEP styles: body color, and face colors by rank as the kernel reads them. */
export interface StepColors {
  /** Color of the part (#rrggbb): the most frequent body color. */
  color?: string;
  /** Faces colored differently from `color`: rank (1-based, order of the kernel's `face(k)` names) → color. */
  faces: { rank: number; color: string }[];
}

export interface StepStructure {
  file: StepFile;
  products: Map<number, StepProduct>;
  /** Top products (used by no other). */
  roots: number[];
}

/**
 * Product structure of a STEP file; null when it holds no assembly (no NEXT_ASSEMBLY_USAGE_OCCURRENCE): the file
 * is then imported as a single part, as before (see `stepPartColors`).
 */
export function stepStructure(text: string): StepStructure | null {
  if (!/NEXT_ASSEMBLY_USAGE_OCCURRENCE/i.test(text)) return null;
  const s = readProducts(parseStep(text));
  return s && [...s.products.values()].some((p) => p.children.length) ? s : null;
}

/**
 * Colors of a STEP file imported as a single part (no assembly): those of its only product with geometry; null
 * without colors, or when several products hold geometry (the kernel then reads them in an order not followed here).
 */
export function stepPartColors(text: string): StepColors | null {
  if (!/STYLED_ITEM/i.test(text)) return null;
  const s = readProducts(parseStep(text));
  const withShape = s ? [...s.products.values()].filter((p) => p.shapes.length) : [];
  return withShape.length === 1 ? (withShape[0]!.colors ?? null) : null;
}

function readProducts(file: StepFile): StepStructure | null {
  const { entities } = file;
  const byType = new Map<string, number[]>();
  for (const [id, e] of entities) for (const t of e.types) (byType.get(t) ?? byType.set(t, []).get(t)!).push(id);
  const of = (t: string) => byType.get(t) ?? [];
  const cache = new Map<number, Map<string, Arg[]>>();
  const args = (id: number | null, type?: string): Arg[] | undefined => {
    if (id === null) return undefined;
    const e = entities.get(id);
    if (!e) return undefined;
    let p = cache.get(id);
    if (!p) cache.set(id, (p = partsOf(e)));
    return type ? p.get(type) : p.values().next().value;
  };
  const typesOf = (id: number | null) => (id === null ? [] : (entities.get(id)?.types ?? []));

  // Lengths: unit of each representation context (millimetres by default).
  const unitOf = new Map<number, number>();
  const lengthUnit = (u: number | null, depth = 0): number | null => {
    if (u === null || depth > 4) return null;
    const p = (cache.get(u) ?? (entities.get(u) ? partsOf(entities.get(u)!) : new Map<string, Arg[]>())) as Map<string, Arg[]>;
    if (!p.has("LENGTH_UNIT")) return null;
    const si = p.get("SI_UNIT");
    if (si) {
      const prefix = si[0] && typeof si[0] === "object" && "enum" in si[0] ? si[0].enum : "";
      const scale: Record<string, number> = { "": 1000, MILLI: 1, CENTI: 10, DECI: 100, KILO: 1e6, MICRO: 1e-3, NANO: 1e-6 };
      return scale[prefix] ?? 1000;
    }
    const conv = p.get("CONVERSION_BASED_UNIT");
    if (conv) {
      const m = args(refOf(conv[1]));
      const value = m?.[0];
      const factor = typeof value === "number" ? value : value && typeof value === "object" && "args" in value ? Number(value.args[0]) : NaN;
      const base = lengthUnit(refOf(m?.[1]), depth + 1);
      if (Number.isFinite(factor) && base) return factor * base;
      const named = strOf(conv[0]).toUpperCase();
      return named.startsWith("INCH") ? 25.4 : named.startsWith("FOOT") ? 304.8 : null;
    }
    return null;
  };
  const contextUnit = (ctx: number | null): number => {
    if (ctx === null) return 1;
    let u = unitOf.get(ctx);
    if (u !== undefined) return u;
    const units = args(ctx, "GLOBAL_UNIT_ASSIGNED_CONTEXT")?.[0];
    u = 1;
    if (Array.isArray(units)) {
      for (const a of units) {
        const f = lengthUnit(refOf(a));
        if (f) {
          u = f;
          break;
        }
      }
    }
    unitOf.set(ctx, u);
    return u;
  };
  const repUnit = (rep: number | null) => contextUnit(refOf(args(rep)?.[2]));

  /** AXIS2_PLACEMENT_3D as a matrix, translation in mm. */
  const placement = (id: number | null, unit: number): Matrix4 => {
    const a = args(id, "AXIS2_PLACEMENT_3D");
    if (!a) return [...IDENTITY];
    const p = numsOf(args(refOf(a[1]), "CARTESIAN_POINT")?.[1]);
    const z = norm(numsOf(args(refOf(a[2]), "DIRECTION")?.[1])) ?? [0, 0, 1];
    let x = numsOf(args(refOf(a[3]), "DIRECTION")?.[1]);
    if (x.length !== 3) x = Math.abs(z[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = x[0]! * z[0]! + x[1]! * z[1]! + x[2]! * z[2]!;
    const xo = norm([x[0]! - d * z[0]!, x[1]! - d * z[1]!, x[2]! - d * z[2]!]) ?? (Math.abs(z[0]!) < 0.9 ? norm(cross([0, 1, 0], z))! : norm(cross([0, 0, 1], z))!);
    const y = cross(z, xo);
    const t = p.length === 3 && p.every(Number.isFinite) ? p.map((v) => v * unit) : [0, 0, 0];
    return [xo[0]!, xo[1]!, xo[2]!, 0, y[0]!, y[1]!, y[2]!, 0, z[0]!, z[1]!, z[2]!, 0, t[0]!, t[1]!, t[2]!, 1];
  };

  // Product definitions and their names.
  const products = new Map<number, StepProduct>();
  for (const pd of [...of("PRODUCT_DEFINITION"), ...of("PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS")]) {
    const a = args(pd);
    const formation = args(refOf(a?.[2]));
    const product = args(refOf(formation?.[2]));
    const name = decodeStepString(strOf(product?.[1]) || strOf(product?.[0]) || strOf(a?.[0]) || `#${pd}`);
    products.set(pd, { pd, name, children: [], shapes: [], seeds: [] });
  }

  // Shape of each product definition (or occurrence): PRODUCT_DEFINITION_SHAPE → representations.
  const pdsOf = new Map<number, number[]>();
  for (const pds of of("PRODUCT_DEFINITION_SHAPE")) {
    const def = refOf(args(pds)?.[2]);
    if (def !== null) (pdsOf.get(def) ?? pdsOf.set(def, []).get(def)!).push(pds);
  }
  const repsOf = new Map<number, number[]>();
  const sdrOf = new Map<number, number[]>();
  for (const sdr of of("SHAPE_DEFINITION_REPRESENTATION")) {
    const a = args(sdr);
    const pds = refOf(a?.[0]);
    const rep = refOf(a?.[1]);
    if (pds !== null && rep !== null) {
      (repsOf.get(pds) ?? repsOf.set(pds, []).get(pds)!).push(rep);
      (sdrOf.get(pds) ?? sdrOf.set(pds, []).get(pds)!).push(sdr);
    }
  }
  const shapeReps = (def: number) => (pdsOf.get(def) ?? []).flatMap((p) => repsOf.get(p) ?? []);

  // Relationships between representations: plain (same product: B-Rep of a shape) or with a transformation.
  const plainLinks = new Map<number, number[]>();
  const linkIds = new Map<number, number[]>(); // representation → plain relationships that name it
  const placedBy = new Map<number, { rep1: number | null; rep2: number | null; transform: number | null }>();
  for (const id of [...of("REPRESENTATION_RELATIONSHIP"), ...of("SHAPE_REPRESENTATION_RELATIONSHIP")]) {
    if (placedBy.has(id)) continue;
    const e = entities.get(id)!;
    const rr = args(id, "REPRESENTATION_RELATIONSHIP") ?? args(id, "SHAPE_REPRESENTATION_RELATIONSHIP");
    const rep1 = refOf(rr?.[2]);
    const rep2 = refOf(rr?.[3]);
    const wt = args(id, "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION");
    if (wt || e.types.includes("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")) placedBy.set(id, { rep1, rep2, transform: refOf(wt?.[0]) });
    else if (rep1 !== null && rep2 !== null) {
      (plainLinks.get(rep1) ?? plainLinks.set(rep1, []).get(rep1)!).push(rep2);
      (plainLinks.get(rep2) ?? plainLinks.set(rep2, []).get(rep2)!).push(rep1);
      (linkIds.get(rep1) ?? linkIds.set(rep1, []).get(rep1)!).push(id);
    }
  }
  for (const id of of("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")) {
    if (placedBy.has(id)) continue;
    const a = args(id, "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION");
    // Non-complex form: (name, description, rep_1, rep_2, transformation).
    if (a && a.length >= 5) placedBy.set(id, { rep1: refOf(a[2]), rep2: refOf(a[3]), transform: refOf(a[4]) });
  }

  // Geometry of a product: its representations and those tied to them without a transformation, when they hold
  // more than placements.
  const hasGeometry = (rep: number) => {
    const items = args(rep)?.[1];
    return Array.isArray(items) && items.some((it) => !typesOf(refOf(it)).every((t) => t === "AXIS2_PLACEMENT_3D" || t === "MAPPED_ITEM"));
  };
  for (const p of products.values()) {
    const seen = new Set<number>();
    const stack = shapeReps(p.pd);
    while (stack.length) {
      const r = stack.pop()!;
      if (seen.has(r)) continue;
      seen.add(r);
      stack.push(...(plainLinks.get(r) ?? []));
    }
    if (![...seen].some(hasGeometry)) continue;
    p.shapes = [...seen];
    const pdss = pdsOf.get(p.pd) ?? [];
    p.seeds = [p.pd, ...p.shapes, ...pdss, ...pdss.flatMap((x) => sdrOf.get(x) ?? []), ...p.shapes.flatMap((r) => linkIds.get(r) ?? [])];
  }

  // Occurrences: NAUO (parent, child) and the placement given by its CONTEXT_DEPENDENT_SHAPE_REPRESENTATION.
  const placementOf = new Map<number, number>(); // PDS of an occurrence → representation relationship
  for (const cdsr of of("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION")) {
    const a = args(cdsr);
    const rr = refOf(a?.[0]);
    const pds = refOf(a?.[1]);
    if (rr !== null && pds !== null) placementOf.set(pds, rr);
  }
  const used = new Set<number>();
  for (const nauo of of("NEXT_ASSEMBLY_USAGE_OCCURRENCE")) {
    const a = args(nauo);
    const parent = products.get(refOf(a?.[3]) ?? -1);
    const child = products.get(refOf(a?.[4]) ?? -1);
    if (!parent || !child || parent === child) continue;
    used.add(child.pd);
    let matrix: Matrix4 = [...IDENTITY];
    const rr = (pdsOf.get(nauo) ?? []).map((p) => placementOf.get(p)).find((x) => x !== undefined);
    const link = rr !== undefined ? placedBy.get(rr) : undefined;
    const idt = args(link?.transform ?? null, "ITEM_DEFINED_TRANSFORMATION");
    if (link && idt) {
      // T = P(item 2) · P(item 1)⁻¹ maps rep_1 into rep_2; rep_1 is normally the child (else the inverse, as OCCT does).
      const childReps = new Set(shapeReps(child.pd));
      const reversed = link.rep1 !== null && !childReps.has(link.rep1) && link.rep2 !== null && childReps.has(link.rep2);
      const p1 = placement(refOf(idt[2]), repUnit(link.rep1));
      const p2 = placement(refOf(idt[3]), repUnit(link.rep2));
      const t = mul(p2, invRigid(p1));
      matrix = reversed ? invRigid(t) : t;
    }
    const occName = decodeStepString(strOf(a?.[1]).trim());
    parent.children.push({ pd: child.pd, name: occName && !/^NAUO\d*$/i.test(occName) ? occName : "", matrix });
  }
  // Colors: STYLED_ITEM (or OVER_RIDING_STYLED_ITEM) → presentation styles → … → COLOUR_RGB. A later style of the
  // same item wins (an overriding one comes after the one it overrides).
  const colorOf = new Map<number, string>();
  const styled = [...of("STYLED_ITEM"), ...of("OVER_RIDING_STYLED_ITEM")].sort((a, b) => a - b);
  for (const id of styled) {
    const a = args(id, "OVER_RIDING_STYLED_ITEM") ?? args(id, "STYLED_ITEM");
    const item = refOf(a?.[2]);
    const color = item !== null ? styleColor(entities, refOf, args, typesOf, a?.[1]) : null;
    if (item !== null && color) colorOf.set(item, color);
  }
  if (colorOf.size) {
    for (const p of products.values()) {
      if (!p.shapes.length) continue;
      // Representations in the order the kernel transfers them: those of the product, then those tied to them.
      const first = shapeReps(p.pd);
      const reps = [...first, ...p.shapes.filter((r) => !first.includes(r)).sort((a, b) => a - b)];
      const bodies: number[] = [];
      const faces: number[] = [];
      const seenFace = new Set<number>();
      const shellFaces = (shell: number | null) => {
        for (const f of (args(shell)?.[1] as Arg[] | undefined) ?? []) {
          const id = refOf(f);
          if (id !== null && !seenFace.has(id)) seenFace.add(id), faces.push(id);
        }
      };
      for (const r of reps) {
        for (const it of (args(r)?.[1] as Arg[] | undefined) ?? []) {
          const id = refOf(it);
          const t = typesOf(id);
          const a = args(id);
          if (t.includes("MANIFOLD_SOLID_BREP") || t.includes("FACETED_BREP")) bodies.push(id!), shellFaces(refOf(a?.[1]));
          else if (t.includes("BREP_WITH_VOIDS")) {
            bodies.push(id!);
            shellFaces(refOf(a?.[1]));
            for (const v of (a?.[2] as Arg[] | undefined) ?? []) shellFaces(refOf(v));
          } else if (t.includes("SHELL_BASED_SURFACE_MODEL")) {
            bodies.push(id!);
            for (const sh of (a?.[1] as Arg[] | undefined) ?? []) shellFaces(refOf(sh));
          } else if (t.includes("CLOSED_SHELL") || t.includes("OPEN_SHELL")) shellFaces(id);
          else if (t.includes("ADVANCED_FACE") && id !== null && !seenFace.has(id)) seenFace.add(id), faces.push(id);
        }
      }
      // Part color: color of the representation, else the most frequent body color.
      const count = new Map<string, number>();
      for (const b of bodies) {
        const c = colorOf.get(b);
        if (c) count.set(c, (count.get(c) ?? 0) + 1);
      }
      const color = reps.map((r) => colorOf.get(r)).find(Boolean) ?? [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
      // Faces: their own color, else that of a body of another color than the part.
      const bodyOfFace = new Map<number, string>();
      for (const b of bodies) {
        const c = colorOf.get(b);
        if (!c || c === color) continue;
        const a = args(b);
        const shells = typesOf(b).includes("SHELL_BASED_SURFACE_MODEL") ? ((a?.[1] as Arg[]) ?? []) : [a?.[1], ...(((a?.[2] as Arg[] | undefined) ?? []))];
        for (const sh of shells) for (const f of (args(refOf(sh as Arg))?.[1] as Arg[] | undefined) ?? []) if (refOf(f) !== null) bodyOfFace.set(refOf(f)!, c);
      }
      const faceColors = faces.flatMap((f, i) => {
        const c = colorOf.get(f) ?? bodyOfFace.get(f);
        return c && c !== color ? [{ rank: i + 1, color: c }] : [];
      });
      if (color || faceColors.length) p.colors = { ...(color ? { color } : {}), faces: faceColors };
    }
  }

  const roots = [...products.values()].filter((p) => !used.has(p.pd) && (p.children.length || p.shapes.length)).map((p) => p.pd);
  if (!roots.length) return null;
  return { file, products, roots };
}

/** Names of the predefined colors of STEP (DRAUGHTING_PRE_DEFINED_COLOUR). */
const PREDEFINED: Record<string, string> = {
  red: "#ff0000", green: "#00ff00", blue: "#0000ff", yellow: "#ffff00", magenta: "#ff00ff", cyan: "#00ffff", black: "#000000", white: "#ffffff",
};

const hex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");

/**
 * First surface color met under the styles of a STYLED_ITEM (curve styles ignored: color of the edges): through
 * PRESENTATION_STYLE_ASSIGNMENT, SURFACE_STYLE_USAGE, SURFACE_SIDE_STYLE, SURFACE_STYLE_FILL_AREA, FILL_AREA_STYLE,
 * FILL_AREA_STYLE_COLOUR or SURFACE_STYLE_RENDERING, down to COLOUR_RGB or DRAUGHTING_PRE_DEFINED_COLOUR.
 */
function styleColor(
  entities: Map<number, Entity>,
  refOf: (a: Arg | undefined) => number | null,
  args: (id: number | null, type?: string) => Arg[] | undefined,
  typesOf: (id: number | null) => string[],
  styles: Arg | undefined,
): string | null {
  const stack: number[] = [];
  const push = (a: Arg | undefined) => {
    if (Array.isArray(a)) for (const x of a) push(x);
    else if (refOf(a) !== null) stack.push(refOf(a)!);
  };
  push(styles);
  const seen = new Set<number>();
  // Depth-first, in the order of the file.
  stack.reverse();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || seen.size > 64) continue;
    seen.add(id);
    const t = typesOf(id);
    if (t.includes("CURVE_STYLE") || t.includes("POINT_STYLE") || t.includes("TEXT_STYLE")) continue;
    const rgb = args(id, "COLOUR_RGB");
    if (rgb) {
      const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
      if ([r, g, b].every(Number.isFinite)) return `#${hex(r!)}${hex(g!)}${hex(b!)}`;
    }
    const pre = args(id, "DRAUGHTING_PRE_DEFINED_COLOUR");
    if (pre) {
      const c = PREDEFINED[strOf(pre[0]).toLowerCase()];
      if (c) return c;
    }
    const e = entities.get(id);
    if (e) for (const r of [...e.refs].reverse()) if (!seen.has(r)) stack.push(r);
  }
  return null;
}

/**
 * STEP file holding only the geometry of one product: its definition and representations, with every instance
 * they reference (the header of the source file is kept).
 */
export function partStep(s: StepStructure, pd: number): Uint8Array {
  const { entities } = s.file;
  const p = s.products.get(pd)!;
  const keep = new Set<number>();
  const stack = [...p.seeds];
  while (stack.length) {
    const id = stack.pop()!;
    if (keep.has(id)) continue;
    const e = entities.get(id);
    if (!e) continue;
    keep.add(id);
    for (const r of e.refs) if (!keep.has(r)) stack.push(r);
  }
  const lines = [...keep].sort((a, b) => a - b).map((id) => entities.get(id)!.text);
  const text = `${s.file.header.trimEnd()}\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
  // The file was read byte for byte (latin1): written back the same way.
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** Number of part occurrences (expanded) of the structure. */
export function leafCount(s: StepStructure): number {
  const memo = new Map<number, number>();
  const count = (pd: number, depth: number): number => {
    if (depth > 32) return 0;
    const m = memo.get(pd);
    if (m !== undefined) return m;
    const p = s.products.get(pd)!;
    const n = (p.shapes.length ? 1 : 0) + p.children.reduce((sum, c) => sum + count(c.pd, depth + 1), 0);
    memo.set(pd, n);
    return n;
  };
  return s.roots.reduce((sum, r) => sum + count(r, 0), 0);
}
