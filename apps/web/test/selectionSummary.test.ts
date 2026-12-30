import { describe, expect, it } from "vitest";
import { circleOf, classifyEdge, classifyPlanar, extentAlong, sphereOf, summaryText, viewSelectionItems, type Measured, type SummaryFormat, type V3 } from "../src/selectionSummary.ts";

const F: SummaryFormat = {
  len: (mm) => `${+mm.toFixed(2)} mm`,
  num: (mm) => `${+mm.toFixed(2)}`,
  unit: "mm",
  area: (mm2) => `${+(mm2 / 100).toFixed(2)} cm²`,
  vol: (mm3) => `${+(mm3 / 1000).toFixed(2)} cm³`,
  mass: (kg) => `${+kg.toFixed(3)} kg`,
  t: (key) => key.replace("status.", ""),
};

const arc = (r: number, from: number, to: number, n: number, z = 0): V3[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / n;
    return [r * Math.cos(a), r * Math.sin(a), z];
  });

/** Triangle fan of a regular polygon (disc tessellated with n sides). */
const fan = (r: number, n: number): [V3, V3, V3][] => {
  const p = arc(r, 0, 2 * Math.PI, n);
  return Array.from({ length: n }, (_, i) => [[0, 0, 0], p[i]!, p[i + 1]!] as [V3, V3, V3]);
};

describe("edges", () => {
  it("straight edge: its length", () => {
    const e = classifyEdge([[0, 0, 0], [5, 0, 0], [10, 0, 0]]);
    expect(e).toMatchObject({ kind: "edge", shape: "line" });
    expect(e.kind === "edge" && e.length).toBeCloseTo(10);
    expect(summaryText([e], F)).toBe("length 10 mm");
  });

  it("full circle: diameter", () => {
    const e = classifyEdge(arc(10, 0, 2 * Math.PI, 64));
    expect(e).toMatchObject({ kind: "edge", shape: "circle" });
    expect(summaryText([e], F)).toBe("circle Ø 20 mm");
  });

  it("arc: radius and length", () => {
    const e = classifyEdge(arc(10, 0, Math.PI / 2, 32));
    expect(e).toMatchObject({ kind: "edge", shape: "arc" });
    expect(e.kind === "edge" && e.length).toBeCloseTo((Math.PI / 2) * 10, 3);
    expect(summaryText([e], F)).toBe("arc R 10 mm · length 15.71 mm");
  });

  it("other curve: polyline length", () => {
    const pts: V3[] = [[0, 0, 0], [1, 1, 0], [2, 0, 0], [3, 1, 0], [4, 0, 0]];
    const e = classifyEdge(pts);
    expect(e).toMatchObject({ kind: "edge", shape: "curve" });
    expect(e.kind === "edge" && e.length).toBeCloseTo(4 * Math.SQRT2);
  });

  it("circleOf rejects a non circular polyline", () => {
    expect(circleOf([[0, 0, 0], [1, 0, 0], [2, 0.5, 0], [3, 3, 0]])).toBeNull();
  });
});

describe("faces", () => {
  it("rectangle: l × L and area, even rotated in its plane", () => {
    const c = Math.cos(0.3), s = Math.sin(0.3);
    const P = (x: number, y: number): V3 => [x * c - y * s, x * s + y * c, 5];
    const tris: [V3, V3, V3][] = [
      [P(0, 0), P(30, 0), P(30, 20)],
      [P(0, 0), P(30, 20), P(0, 20)],
    ];
    const f = classifyPlanar(tris, [0, 0, 1]);
    expect(f).toMatchObject({ kind: "face", shape: "rect" });
    expect(summaryText([f], F)).toBe("rectangle 20 mm × 30 mm · area 6 cm²");
  });

  it("disc: diameter; L-shaped face: area only", () => {
    expect(summaryText([classifyPlanar(fan(10, 48), [0, 0, 1])], F)).toBe("disc Ø 20 mm");
    const L: [V3, V3, V3][] = [
      [[0, 0, 0], [20, 0, 0], [20, 10, 0]],
      [[0, 0, 0], [20, 10, 0], [0, 10, 0]],
      [[0, 10, 0], [10, 10, 0], [10, 20, 0]],
      [[0, 10, 0], [10, 20, 0], [0, 20, 0]],
    ];
    const f = classifyPlanar(L, [0, 0, 1]);
    expect(f).toMatchObject({ shape: "other" });
    expect(summaryText([f], F)).toBe("area 3 cm²");
  });

  it("hexagon is not a disc", () => {
    expect(classifyPlanar(fan(10, 6), [0, 0, 1])).toMatchObject({ shape: "other" });
  });

  it("cylinder: diameter and height", () => {
    const pts = [...arc(4, 0, Math.PI, 8, 0), ...arc(4, 0, Math.PI, 8, 12)];
    expect(extentAlong(pts, [0, 0, 2])).toBeCloseTo(12);
    const f: Measured = { kind: "face", shape: "cylinder", area: 1, r: 4, height: 12 };
    expect(summaryText([f], F)).toBe("cylinder Ø 8 mm · height 12 mm");
  });

  it("sphere fitted from points and normals; plane rejected", () => {
    const pts: V3[] = [];
    const normals: V3[] = [];
    for (let i = 1; i < 6; i++)
      for (let j = 0; j < 8; j++) {
        const th = (Math.PI * i) / 6;
        const ph = (Math.PI * 2 * j) / 8;
        const n: V3 = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
        normals.push(n);
        pts.push([1 + 7 * n[0], 2 + 7 * n[1], 3 + 7 * n[2]]);
      }
    const s = sphereOf(pts, normals);
    expect(s?.r).toBeCloseTo(7);
    expect(s?.center[2]).toBeCloseTo(3);
    const flat: V3[] = Array.from({ length: 8 }, (_, i) => [i, i % 3, 0]);
    expect(sphereOf(flat, flat.map(() => [0, 0, 1] as V3))).toBeNull();
  });
});

describe("summary text", () => {
  it("vertex coordinates", () => {
    expect(summaryText([{ kind: "vertex", p: [1, 2.5, -3] }], F)).toBe("X 1  Y 2.5  Z -3 mm");
  });

  it("body: volume, mass, partial mass", () => {
    expect(summaryText([{ kind: "body", volume: 12000, mass: null }], F)).toBe("volume 12 cm³");
    expect(summaryText([{ kind: "body", volume: 12000, mass: 0.0942 }], F)).toBe("volume 12 cm³ · mass 0.094 kg");
    expect(summaryText([{ kind: "body", volume: 12000, mass: 0.05, partial: true }], F)).toBe("volume 12 cm³ · mass ≥ 0.05 kg");
  });

  it("multiple selection: count and sum, or only the count", () => {
    const e1: Measured = { kind: "edge", shape: "line", length: 10 };
    const e2: Measured = { kind: "edge", shape: "arc", length: 5, r: 3 };
    const f1: Measured = { kind: "face", shape: "other", area: 200 };
    const f2: Measured = { kind: "face", shape: "rect", area: 300, a: 10, b: 30 };
    expect(summaryText([e1, e2], F)).toBe("2 edges · totalLength 15 mm");
    expect(summaryText([f1, f2], F)).toBe("2 faces · totalArea 5 cm²");
    expect(summaryText([e1, f1], F)).toBe("2 items");
    expect(summaryText([], F)).toBe("");
  });
});

describe("part view selection: faces and edges", () => {
  // Faces and edges by name; detail and size measured from fixed tables.
  const detail: Record<string, Measured> = {
    top: { kind: "face", shape: "rect", area: 6000, a: 60, b: 100 },
    rim: { kind: "edge", shape: "circle", length: 2 * Math.PI * 5, r: 5 },
    side: { kind: "edge", shape: "line", length: 40 },
  };
  const size: Record<string, number> = { top: 6000, bottom: 6000, rim: 2 * Math.PI * 5, side: 40 };
  const m = { faceDetail: (f: string) => detail[f]!, faceArea: (f: string) => size[f]!, edgeDetail: (e: string) => detail[e]!, edgeLength: (e: string) => size[e]! };

  it("nothing selected: no element", () => {
    expect(viewSelectionItems([], [], m)).toEqual([]);
  });
  it("single edge or face: measured in detail (Ø, length, l × L)", () => {
    expect(summaryText(viewSelectionItems([], ["rim"], m), F)).toBe("circle Ø 10 mm");
    expect(summaryText(viewSelectionItems([], ["side"], m), F)).toBe("length 40 mm");
    expect(summaryText(viewSelectionItems(["top"], [], m), F)).toBe("rectangle 60 mm × 100 mm · area 60 cm²");
  });
  it("several edges: total length; faces and edges mixed: count only", () => {
    expect(summaryText(viewSelectionItems([], ["side", "side"], m), F)).toBe("2 edges · totalLength 80 mm");
    expect(summaryText(viewSelectionItems(["top", "bottom"], [], m), F)).toBe("2 faces · totalArea 120 cm²");
    expect(summaryText(viewSelectionItems(["top"], ["side"], m), F)).toBe("2 items");
  });
});
