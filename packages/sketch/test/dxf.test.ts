import { describe, expect, it } from "vitest";
import type { SkGeometry } from "@solidus-cad/sdk";
import { analyzeProfiles, DEFAULT_DXF_CLEANUP, detectCadFormat, dxfToSketch, parseDxf, primitivesBounds, type DxfDrawing } from "../src/index.ts";

/** DXF writer for the tests: groups (code, value) and sections. */
const dxf = (sections: string[][]) => [...sections.flat(), "0", "EOF", ""].join("\r\n");
const section = (name: string, body: (string | number)[]) => ["0", "SECTION", "2", name, ...body.map(String), "0", "ENDSEC"];
const header = (ver: string, units?: number) => section("HEADER", ["9", "$ACADVER", "1", ver, ...(units !== undefined ? ["9", "$INSUNITS", "70", units] : [])]);
const line = (x1: number, y1: number, x2: number, y2: number, layer = "0") => ["0", "LINE", "8", layer, "10", x1, "20", y1, "30", 0, "11", x2, "21", y2, "31", 0];
const circle = (cx: number, cy: number, r: number, layer = "0") => ["0", "CIRCLE", "8", layer, "10", cx, "20", cy, "40", r];

/** R12: rectangle 100×50 with a duplicate line, an overlapping line, a gap of 0.004, a tiny segment and a block. */
export function r12Sample(): string {
  return dxf([
    header("AC1009"),
    section("TABLES", ["0", "TABLE", "2", "LAYER", "0", "LAYER", "2", "CUT", "70", 0, "62", 7, "0", "LAYER", "2", "NOTES", "70", 0, "62", -3, "0", "ENDTAB"]),
    section("BLOCKS", ["0", "BLOCK", "8", "0", "2", "HOLE", "70", 0, "10", 0, "20", 0, ...circle(0, 0, 5), "0", "ENDBLK"]),
    section("ENTITIES", [
      ...line(0, 0, 60, 0, "CUT"),
      ...line(60, 0, 100, 0, "CUT"),
      ...line(40, 0, 80, 0, "CUT"), // overlap
      ...line(100, 0, 100, 50, "CUT"),
      ...line(100, 50, 100, 0, "CUT"), // duplicate (reversed)
      ...line(100, 50, 50, 50, "CUT"),
      ...line(50, 50, 0.004, 50, "CUT"), // collinear continuation, gap of 0.004 at the end
      ...line(0, 50, 0, 0.02, "CUT"),
      ...line(0, 0.02, 0, 0, "CUT"), // tiny segment
      ...["0", "INSERT", "8", "CUT", "2", "HOLE", "10", 25, "20", 25],
      ...["0", "INSERT", "8", "CUT", "2", "HOLE", "10", 75, "20", 25, "41", 2, "42", 2],
      ...["0", "TEXT", "8", "NOTES", "10", 0, "20", 0, "40", 3, "1", "hello"],
      ...["0", "POLYLINE", "8", "NOTES", "66", 1, "70", 1, "0", "VERTEX", "8", "NOTES", "10", 200, "20", 0, "0", "VERTEX", "8", "NOTES", "10", 210, "20", 0, "42", 1, "0", "VERTEX", "8", "NOTES", "10", 210, "20", 10, "0", "SEQEND"],
    ]),
  ]);
}

/** 2000+: inches, LWPOLYLINE slot (bulges), ellipse, clamped spline. */
export function r2000Sample(): string {
  return dxf([
    header("AC1015", 1),
    section("ENTITIES", [
      // Slot 2 in × 1 in: two lines and two half circles (bulge 1).
      ...["0", "LWPOLYLINE", "100", "AcDbEntity", "8", "0", "100", "AcDbPolyline", "90", 4, "70", 1, "10", 0, "20", 0, "10", 2, "20", 0, "42", 1, "10", 2, "20", 1, "10", 0, "20", 1, "42", 1],
      ...["0", "ELLIPSE", "8", "E", "10", 5, "20", 0, "30", 0, "11", 1, "21", 0, "31", 0, "210", 0, "220", 0, "230", 1, "40", 0.5, "41", 0, "42", 2 * Math.PI],
      ...["0", "SPLINE", "8", "S", "210", 0, "220", 0, "230", 1, "70", 8, "71", 3, "72", 8, "73", 4, "74", 0, ...[0, 0, 0, 0, 1, 1, 1, 1].flatMap((k) => ["40", k]), ...[[0, 3], [1, 4], [2, 4], [3, 3]].flatMap(([x, y]) => ["10", x, "20", y, "30", 0])],
      ...circle(10, 10, 1, "TINY"),
    ]),
  ]);
}

const count = (g: SkGeometry[], t: SkGeometry["type"], construction = false) => g.filter((x) => x.type === t && !!x.construction === construction).length;

describe("DXF detection", () => {
  it("recognises DXF, binary DXF and DWG", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(detectCadFormat(enc(r12Sample()))).toBe("dxf");
    expect(detectCadFormat(enc("AC1032\0\0\0\0junk"))).toBe("dwg");
    expect(detectCadFormat(enc("AutoCAD Binary DXF\r\n\x1a\0"))).toBe("binaryDxf");
    expect(detectCadFormat(enc("solid x"))).toBe("unknown");
  });
});

describe("parseDxf", () => {
  it("reads an R12 drawing: layers, blocks flattened, polyline bulge, skipped entities", () => {
    const d = parseDxf(r12Sample());
    expect(d.version).toBe("AC1009");
    expect(d.unitScale).toBeNull();
    expect(d.layers.map((l) => [l.name, l.hidden])).toEqual([
      ["CUT", false],
      ["NOTES", true],
    ]);
    const circles = d.primitives.filter((p) => p.kind === "circle");
    expect(circles.map((c) => [c.c, c.r])).toEqual([
      [{ x: 25, y: 25 }, 5],
      [{ x: 75, y: 25 }, 10],
    ]);
    expect(circles.every((c) => c.layer === "CUT")).toBe(true); // layer 0 of the block inherits the insert layer
    const notes = d.primitives.filter((p) => p.layer === "NOTES");
    expect(notes.map((p) => p.kind).sort()).toEqual(["arc", "line", "line"]);
    const a = notes.find((p) => p.kind === "arc")!;
    if (a.kind === "arc") {
      expect(a.c.x).toBeCloseTo(210);
      expect(a.c.y).toBeCloseTo(5);
      expect(a.r).toBeCloseTo(5);
      expect(a.a1 - a.a0).toBeCloseTo(Math.PI);
    }
    expect(d.skipped).toEqual({ TEXT: 1 });
  });

  it("reads a 2000 drawing in inches: lwpolyline bulges, ellipse as rational splines, spline", () => {
    const d = parseDxf(r2000Sample());
    expect(d.version).toBe("AC1015");
    expect(d.unitScale).toBe(25.4);
    expect(d.primitives.filter((p) => p.layer === "0").map((p) => p.kind)).toEqual(["line", "arc", "line", "arc"]);
    const ell = d.primitives.filter((p) => p.layer === "E");
    expect(ell).toHaveLength(2); // closed ellipse cut in two halves
    const b = primitivesBounds(ell)!;
    expect(b.min.x).toBeCloseTo(4);
    expect(b.max.x).toBeCloseTo(6);
    const sp = d.primitives.find((p) => p.layer === "S")!;
    expect(sp.kind).toBe("spline");
  });

  it("mirrors arcs whose extrusion is -Z", () => {
    const d = parseDxf(dxf([section("ENTITIES", ["0", "ARC", "8", "0", "10", 10, "20", 0, "40", 2, "50", 0, "51", 90, "210", 0, "220", 0, "230", -1])]));
    const a = d.primitives[0]!;
    expect(a.kind).toBe("arc");
    if (a.kind === "arc") {
      expect(a.c.x).toBeCloseTo(-10);
      // OCS quarter from 0° to 90° becomes, in the world, from 90° to 180°.
      expect(a.a0).toBeCloseTo(Math.PI / 2);
      expect(a.a1).toBeCloseTo(Math.PI);
    }
  });
});

describe("dxfToSketch", () => {
  const all = (d: DxfDrawing, extra = {}) => dxfToSketch(d, { ...DEFAULT_DXF_CLEANUP, layers: ["CUT"], scale: 1, offset: { x: 0, y: 0 }, ...extra });

  it("cleans the R12 rectangle into one closed profile with two holes", () => {
    const { geometry, report } = all(parseDxf(r12Sample()), { horizontalVertical: true });
    expect(report).toMatchObject({ duplicates: 1, overlaps: 2, tiny: 1, collinear: 1, lines: 4, circles: 2, junctions: 4, openEnds: 0, hv: 4 });
    expect(report.welded).toBeGreaterThanOrEqual(1);
    expect(count(geometry, "line")).toBe(4);
    const prof = analyzeProfiles(geometry);
    expect(prof.loops).toHaveLength(3);
    expect(prof.chains).toHaveLength(0);
    expect(prof.branchPoints).toHaveLength(0);
  });

  it("without cleanup, keeps the defects (open contour)", () => {
    const { report } = all(parseDxf(r12Sample()), { duplicates: false, tiny: false, weld: false, collinear: false });
    expect(report.lines).toBe(9);
    expect(report.openEnds).toBeGreaterThan(0);
  });

  it("imports the 2000 drawing scaled to millimetres with a shared slot contour", () => {
    const d = parseDxf(r2000Sample());
    const { geometry, report } = dxfToSketch(d, { ...DEFAULT_DXF_CLEANUP, layers: null, scale: d.unitScale!, offset: { x: 10, y: 0 } });
    expect(report).toMatchObject({ lines: 2, arcs: 2, circles: 1, splines: 3, openEnds: 2 });
    const pts = geometry.filter((g) => g.type === "point" && !g.construction) as { x: number; y: number }[];
    expect(pts.some((p) => Math.abs(p.x - (10 + 2 * 25.4)) < 1e-6 && Math.abs(p.y - 25.4) < 1e-6)).toBe(true);
    const sp = geometry.find((g) => g.type === "bspline" && g.weights);
    expect(sp && sp.type === "bspline" && sp.mults).toEqual([3, 2, 3]);
  });

  it("drops a circle shorter than the tiny length", () => {
    const d = parseDxf(r2000Sample());
    const { report } = dxfToSketch(d, { ...DEFAULT_DXF_CLEANUP, layers: ["TINY"], scale: 0.001, offset: { x: 0, y: 0 } });
    expect(report.tiny).toBe(1);
    expect(report.circles).toBe(0);
  });
});
