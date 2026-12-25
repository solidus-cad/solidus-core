// Reference models (test/models/*.vpart, *.vasm): representative documents written once by `UPDATE_MODELS=1`, then
// replayed by every version of the kernel (models.test.ts) against the frozen values of golden.json. The archives are
// the source of truth: a later version must keep opening and computing the files of an earlier one.
// @ts-ignore -- Node modules, available under Vitest.
import { inflateRawSync, crc32 } from "node:zlib";
import {
  createAssemblyDocument,
  createPartDocument,
  emptySketch,
  IDENTITY,
  SKETCH_AXIS_H,
  type AssemblyDocument,
  type Feature,
  type Mate,
  type PartDocument,
  type SketchData,
  type SkGeometry,
} from "@solidus-cad/sdk";
import { insertBlock } from "@solidus-cad/sketch";

type V3 = [number, number, number];
type F = Omit<Feature, "id" | "name"> & { id: string };

function part(id: string, name: string, features: F[], parameters: PartDocument["parameters"] = []): PartDocument {
  const d = createPartDocument(name);
  d.id = id;
  d.parameters = parameters;
  d.features = features.map((f, i) => ({ ...f, name: `${f.type}${i + 1}` }));
  d.rollback = d.features.length;
  return d;
}

/** Closed polygon of a base plane (points p0…, lines q0…). */
function polygon(base: "XY" | "XZ" | "YZ", pts: [number, number][], offset = "0"): SketchData {
  const s = emptySketch(base);
  s.plane.offset = offset;
  s.geometry = [
    ...pts.map(([x, y], i): SkGeometry => ({ id: `p${i}`, type: "point", x, y })),
    ...pts.map((_, i): SkGeometry => ({ id: `q${i}`, type: "line", p1: `p${i}`, p2: `p${(i + 1) % pts.length}` })),
  ];
  return s;
}
const rect = (base: "XY" | "XZ" | "YZ", u0: number, v0: number, u1: number, v1: number, offset = "0") =>
  polygon(base, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], offset);

const face = (p: V3, size: number, group = "face") => ({ kind: "face" as const, group, p, size });
const edge = (p: V3, size: number) => ({ kind: "edge" as const, p, size });

/** Sheet metal: base 100 × 60 × 2, 90° flange on the edge y = 60, round cut-out. */
function sheetMetal(): PartDocument {
  const cut = emptySketch("XY");
  cut.plane.offset = "2";
  cut.geometry = [{ id: "c", type: "point", x: 30, y: 30 }, { id: "k", type: "circle", c: "c", r: 8 }];
  return part("ref-sheet", "Tôle pliée", [
    { id: "sk", type: "sketch", params: {}, sketch: rect("XY", 0, 0, 100, 60) },
    { id: "base", type: "sheetBase", params: { sketch: "sk", thickness: "2", radius: "2", kFactor: "0.5", depth: "40", reverse: "no" } },
    { id: "fl", type: "edgeFlange", params: { length: "20", angle: "90", direction: "same" }, refs: [edge([50, 60, 2], 100)] },
    { id: "cs", type: "sketch", params: {}, sketch: cut },
    { id: "cut", type: "sheetCut", params: { sketch: "cs" } },
  ]);
}

/** Block with a through hole, fillets on the vertical edges and a chamfer on a top edge (driven by L). */
function blends(): PartDocument {
  return part(
    "ref-blends",
    "Congés et chanfreins",
    [
      { id: "b", type: "box", params: { width: "L", depth: "60", height: "40", x: "0", y: "0", z: "0", op: "add" } },
      { id: "h", type: "cylinder", params: { radius: "12", height: "40", x: "L / 2", y: "30", z: "0", axis: "z", op: "cut" } },
      { id: "fi", type: "fillet", params: { radius: "8" }, refs: [edge([0, 0, 20], 40), edge([100, 0, 20], 40), edge([100, 60, 20], 40), edge([0, 60, 20], 40)] },
      { id: "ch", type: "chamfer", params: { distance: "3" }, refs: [edge([50, 0, 40], 84)] },
    ],
    [{ name: "L", expr: "100" }],
  );
}

/** Plate centred on Z with a hole repeated in a linear pattern 4 × 1, and 6 bosses in a circular pattern about Z. */
function patterns(): PartDocument {
  return part("ref-patterns", "Répétitions", [
    { id: "pl", type: "box", params: { width: "160", depth: "80", height: "10", x: "-80", y: "-40", z: "0", op: "add" } },
    { id: "h", type: "cylinder", params: { radius: "4", height: "10", x: "-65", y: "-32", z: "0", axis: "z", op: "cut" } },
    { id: "lp", type: "linearPattern", params: { feature: "h", direction: "X", count: "4", spacing: "40" } },
    { id: "bo", type: "cylinder", params: { radius: "5", height: "8", x: "25", y: "0", z: "10", axis: "z", op: "add" } },
    { id: "cp", type: "circularPattern", params: { feature: "bo", axis: "Z", count: "6", angle: "360" } },
  ]);
}

/** Pull: jug handle in three segments, closed on the hollow body up to its outer face. */
function pull(): PartDocument {
  const segs: [number, number, number, number][] = [
    [0, 0, 0, 22],
    [90, -90, 10, 30],
    [90, -90, 10, 0],
  ];
  const params: Record<string, string> = { from: "sketch", sketch: "s", op: "add", reverse: "no", end: "upToFace", segments: "3" };
  segs.forEach(([a, t, r, l], i) => Object.assign(params, { [`angle${i + 1}`]: String(a), [`turn${i + 1}`]: String(t), [`radius${i + 1}`]: String(r), [`length${i + 1}`]: String(l) }));
  return part("ref-pull", "Cruche (Tirer)", [
    { id: "out", type: "cylinder", params: { radius: "40", height: "100", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
    { id: "in", type: "cylinder", params: { radius: "36", height: "100", x: "0", y: "0", z: "5", axis: "z", op: "cut" } },
    { id: "s", type: "sketch", params: {}, sketch: rect("YZ", -6, 77, 6, 83, "38") },
    { id: "pu", type: "pull", params, refs: [face([40, 0, 50], 2 * Math.PI * 40 * 100, "upTo")] },
  ]);
}

/** Threads: modeled M8 on a shaft, cosmetic M8 on a second one. */
function threads(): PartDocument {
  const lateral = (id: string, x: number): Feature["refs"] => [{ kind: "face", group: "face", name: `${id}/lateral`, p: [x + 4, 0, 10], size: 2 * Math.PI * 4 * 20 }];
  const th = { thread: "M", size: "M8", lengthMode: "full", reverse: "no" };
  return part("ref-thread", "Filetages", [
    { id: "a", type: "cylinder", params: { radius: "4", height: "20", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
    { id: "ta", type: "thread", params: { ...th, mode: "modeled" }, refs: lateral("a", 0) },
    { id: "b", type: "cylinder", params: { radius: "4", height: "20", x: "20", y: "0", z: "0", axis: "z", op: "add" } },
    { id: "tb", type: "thread", params: { ...th, mode: "cosmetic" }, refs: lateral("b", 20) },
  ]);
}

/**
 * Sketch with a block placed twice (profiles, the second turned and scaled) and a live linear pattern of a circle
 * (3 instances), extruded.
 */
function sketchItems(): PartDocument {
  const s = emptySketch("XY");
  s.geometry = [
    // Outline 120 × 50.
    ...rect("XY", 0, 0, 120, 50).geometry,
    // Circle repeated by the pattern.
    { id: "hc", type: "point", x: 15, y: 15 },
    { id: "h", type: "circle", c: "hc", r: 4 },
  ];
  s.patterns = [{ id: "pt", type: "linear", items: ["h"], count: "3", direction: SKETCH_AXIS_H, spacing: "20" }];
  // Block: 10 × 10 square, insertion point at its corner.
  s.blocks = [
    {
      id: "sq",
      name: "Carré",
      geometry: rect("XY", 0, 0, 10, 10).geometry,
      constraints: [],
      dimensions: [],
    },
  ];
  insertBlock(s, "sq", { x: 80, y: 10 }, { id: "i1", profile: true });
  insertBlock(s, "sq", { x: 100, y: 30, angle: 45, scale: 0.8 }, { id: "i2", profile: true });
  return part("ref-sketch", "Blocs et répétitions d'esquisse", [
    { id: "sk", type: "sketch", params: {}, sketch: s },
    { id: "ex", type: "extrude", params: { sketch: "sk", op: "add", mode: "blind", depth: "12", reverse: "no" } },
  ]);
}

/** Wrap: a rectangle embossed on a shaft. */
function wrap(): PartDocument {
  return part("ref-wrap", "Enroulement", [
    { id: "cy", type: "cylinder", params: { radius: "20", height: "40", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
    { id: "s", type: "sketch", params: {}, sketch: rect("XZ", -5, 15, 5, 25) },
    { id: "wr", type: "wrap", params: { sketch: "s", mode: "emboss", depth: "1" }, refs: [{ kind: "face", group: "face", name: "cy/lateral", p: [20, 0, 20], size: 2 * Math.PI * 20 * 40 }] },
  ]);
}

export const PART_MODELS: Record<string, () => PartDocument> = {
  "tolerie.vpart": sheetMetal,
  "conges.vpart": blends,
  "repetitions.vpart": patterns,
  "tirer.vpart": pull,
  "filetage.vpart": threads,
  "esquisse-blocs.vpart": sketchItems,
  "enroulement.vpart": wrap,
};

const at = (x: number, y: number, z: number) => {
  const m = [...IDENTITY];
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};

/** Assembly: a fixed plate and a pin held by a coincident (faces) and a concentric (hole axis) constraint. */
export function assemblyModel(): { assembly: AssemblyDocument; parts: PartDocument[] } {
  const plate = part("ref-asm-plate", "Platine", [
    { id: "b", type: "box", params: { width: "100", depth: "60", height: "20", x: "0", y: "0", z: "0", op: "add" } },
    { id: "h", type: "cylinder", params: { radius: "5", height: "20", x: "50", y: "30", z: "0", axis: "z", op: "cut" } },
  ]);
  const pin = part("ref-asm-pin", "Axe", [
    { id: "t", type: "cylinder", params: { radius: "8", height: "4", x: "0", y: "0", z: "0", axis: "z", op: "add" } },
    { id: "s", type: "cylinder", params: { radius: "5", height: "30", x: "0", y: "0", z: "-30", axis: "z", op: "add" } },
  ]);
  const a = createAssemblyDocument("Platine et axe");
  a.id = "ref-asm";
  a.components = [
    { id: "A", name: "Platine", partId: plate.id!, matrix: at(0, 0, 0), fixed: true },
    { id: "B", name: "Axe", partId: pin.id!, matrix: at(20, -10, 70) },
  ];
  const mates: Mate[] = [
    // Under side of the pin head on the top of the plate.
    { id: "m1", type: "coincident", a: { component: "A", kind: "plane", p: [50, 30, 20], d: [0, 0, 1] }, b: { component: "B", kind: "plane", p: [0, 0, 0], d: [0, 0, -1] } },
    { id: "m2", type: "concentric", a: { component: "A", kind: "axis", p: [50, 30, 0], d: [0, 0, 1] }, b: { component: "B", kind: "axis", p: [0, 0, 0], d: [0, 0, 1] } },
  ];
  a.mates = mates;
  return { assembly: a, parts: [plate, pin] };
}

export const ASSEMBLY_MODELS: Record<string, typeof assemblyModel> = { "assemblage.vasm": assemblyModel };

// --- Zip archives (the .vpart / .vasm container): stored entries on write, stored or deflated on read. ---

export function writeZip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = enc.encode(text);
    const n = enc.encode(name);
    const crc = (crc32(data) as number) >>> 0;
    const local = new Uint8Array(30);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true); // UTF-8 names
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, data.length, true);
    l.setUint16(26, n.length, true);
    const cd = new Uint8Array(46);
    const c = new DataView(cd.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    parts.push(local, n, data);
    central.push(cd, n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, b) => s + b.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, central.length / 2, true);
  e.setUint16(10, central.length / 2, true);
  e.setUint32(12, size, true);
  e.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let at = 0;
  for (const b of all) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

export function readZip(bytes: Uint8Array): Record<string, string> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  let e = bytes.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip archive");
  const count = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true);
    const xlen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + csize);
    if (!name.endsWith("/")) out[name] = dec.decode(method === 8 ? (inflateRawSync(raw) as Uint8Array) : raw);
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

export const partArchive = (doc: PartDocument) => writeZip({ "document.json": JSON.stringify(doc, null, 2) });

export function assemblyArchive(m: { assembly: AssemblyDocument; parts: PartDocument[] }): Uint8Array {
  const files: Record<string, string> = { "assembly.json": JSON.stringify(m.assembly, null, 2) };
  for (const p of m.parts) files[`parts/${p.id}.json`] = JSON.stringify(p, null, 2);
  return writeZip(files);
}

export function readPart(bytes: Uint8Array): PartDocument {
  const doc = JSON.parse(readZip(bytes)["document.json"]!) as PartDocument;
  if (doc.format !== "cad.part") throw new Error("document.json is not a part");
  return doc;
}

export function readAssembly(bytes: Uint8Array): { assembly: AssemblyDocument; parts: PartDocument[] } {
  const files = readZip(bytes);
  const assembly = JSON.parse(files["assembly.json"]!) as AssemblyDocument;
  const parts = Object.entries(files)
    .filter(([k]) => k.startsWith("parts/") && k.endsWith(".json"))
    .map(([, v]) => JSON.parse(v) as PartDocument);
  return { assembly, parts };
}
