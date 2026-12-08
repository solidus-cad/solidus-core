import { describe, expect, it } from "vitest";
import { IDENTITY, type AssemblyDocument, type ComponentPattern, type Matrix4 } from "@solidus-cad/sdk";
import { abscissaOf, chainPolylines, expectedCopies, mirroredMatrix, patternCopyId, patternTransforms, planeNormalOf, reflection, syncPatternCopies, type PatternContext } from "../src/index.ts";
import { mul4, rotationAbout } from "../src/kinematics.ts";

type V3 = [number, number, number];

const at = (x: number, y = 0, z = 0): Matrix4 => {
  const m = [...IDENTITY];
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};

const det3 = (m: Matrix4) =>
  m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) - m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) + m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
const pos = (m: Matrix4): V3 => [m[12]!, m[13]!, m[14]!];
const apply = (m: Matrix4, p: V3): V3 => [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as V3;

function doc(patterns: ComponentPattern[], extra: AssemblyDocument["components"] = []): AssemblyDocument {
  return {
    format: "cad.assembly",
    formatVersion: 1,
    id: "a",
    name: "A",
    groups: [],
    components: [{ id: "S", name: "Vis <1>", partId: "pVis", matrix: at(10, 0, 0) }, ...extra],
    mates: [],
    patterns,
  };
}

const ctxOf = (a: AssemblyDocument, datums: Record<string, { origin: V3; normal: V3 }> = {}): PatternContext => ({
  matrix: (k) => a.components.find((c) => c.id === k)?.matrix,
  datum: (id) => datums[id],
});

const closeTo = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));

describe("patternTransforms", () => {
  it("linear: count includes the seed, two directions", () => {
    const p: ComponentPattern = { id: "p", name: "L", kind: "linear", seeds: ["S"], ref: { kind: "base", name: "X" }, count: "3", spacing: "50", ref2: { kind: "base", name: "Y" }, count2: "2", spacing2: "20" };
    const r = patternTransforms(p, ctxOf(doc([p])));
    expect(r.error).toBeUndefined();
    expect(r.transforms.map(pos)).toEqual([
      [0, 20, 0],
      [50, 0, 0],
      [50, 20, 0],
      [100, 0, 0],
      [100, 20, 0],
    ]);
  });

  it("linear: direction from a picked edge of a moved part, reversed", () => {
    const a = doc([], [{ id: "B", name: "B", partId: "pB", matrix: rotationAbout([0, 0, 0], [0, 0, 1], 90) }]);
    const p: ComponentPattern = { id: "p", name: "L", kind: "linear", seeds: ["S"], ref: { kind: "axis", p: [0, 0, 0], d: [1, 0, 0], component: "B" }, reverse: true, count: "2", spacing: "10" };
    closeTo(pos(patternTransforms(p, ctxOf(a)).transforms[0]!), [0, -10, 0]);
  });

  it("circular: full turn spreads the copies, a partial angle ends on the last copy", () => {
    const full: ComponentPattern = { id: "p", name: "C", kind: "circular", seeds: ["S"], ref: { kind: "base", name: "Z" }, count: "4", angle: "360" };
    const r = patternTransforms(full, ctxOf(doc([full])));
    expect(r.transforms).toHaveLength(3);
    closeTo(apply(r.transforms[0]!, [10, 0, 0]), [0, 10, 0]);
    closeTo(apply(r.transforms[2]!, [10, 0, 0]), [0, -10, 0]);
    const part: ComponentPattern = { ...full, count: "3", angle: "90" };
    closeTo(apply(patternTransforms(part, ctxOf(doc([part]))).transforms[1]!, [10, 0, 0]), [0, 10, 0]);
  });

  it("reports invalid counts and missing references", () => {
    const bad: ComponentPattern = { id: "p", name: "L", kind: "linear", seeds: ["S"], ref: { kind: "base", name: "X" }, count: "0" };
    expect(patternTransforms(bad, ctxOf(doc([bad]))).error).toBe("count");
    const lost: ComponentPattern = { id: "p", name: "M", kind: "mirror", seeds: ["S"], ref: { kind: "datum", id: "gone" } };
    expect(patternTransforms(lost, ctxOf(doc([lost]))).error).toBe("ref");
  });

  it("points: the seed origin lands on each point (a point at the seed is skipped)", () => {
    const a = doc([], [{ id: "K", name: "Squelette", partId: "pK", matrix: at(0, 0, 5), skeleton: true, fixed: true }]);
    const p: ComponentPattern = {
      id: "p",
      name: "P",
      kind: "points",
      seeds: ["S"],
      sketch: { component: "K", sketch: "sk" },
      reference: "seed",
      resolved: { points: [[10, 0, -5], [40, 0, -5], [40, 30, -5]], origin: [0, 0, 0] },
    };
    const r = patternTransforms(p, ctxOf(a), [10, 0, 0]);
    expect(r.transforms.map(pos)).toEqual([
      [30, 0, 0],
      [30, 30, 0],
    ]);
    const first = patternTransforms({ ...p, reference: "first" }, ctxOf(a), [10, 0, 0]);
    expect(first.transforms.map(pos)).toEqual([
      [30, 0, 0],
      [30, 30, 0],
    ]);
  });

  it("curve: even spread, imposed pitch, copies past the end", () => {
    const a = doc([], [{ id: "K", name: "Squelette", partId: "pK", matrix: at(0), skeleton: true, fixed: true }]);
    const p: ComponentPattern = { id: "p", name: "Cu", kind: "curve", seeds: ["S"], sketch: { component: "K", sketch: "sk" }, count: "3", resolved: { polyline: [[0, 0, 0], [100, 0, 0]] } };
    expect(patternTransforms(p, ctxOf(a)).transforms.map(pos)).toEqual([
      [50, 0, 0],
      [100, 0, 0],
    ]);
    expect(patternTransforms({ ...p, spacingMode: "pitch", spacing: "30" }, ctxOf(a)).transforms.map(pos)).toEqual([
      [30, 0, 0],
      [60, 0, 0],
    ]);
    expect(patternTransforms({ ...p, spacingMode: "pitch", spacing: "60" }, ctxOf(a)).error).toBe("tooLong");
  });

  it("curve: copies turned with the tangent of a plane curve", () => {
    const a = doc([], [{ id: "K", name: "Squelette", partId: "pK", matrix: at(0), skeleton: true, fixed: true }]);
    const p: ComponentPattern = {
      id: "p",
      name: "Cu",
      kind: "curve",
      seeds: ["S"],
      sketch: { component: "K", sketch: "sk" },
      count: "2",
      orientation: "tangent",
      resolved: { polyline: [[0, 0, 0], [50, 0, 0], [50, 50, 0]], planeNormal: [0, 0, 1] },
    };
    const T = patternTransforms(p, ctxOf(a)).transforms[0]!;
    // End of the curve: tangent +Y; a point 10 mm ahead of the start (+X) ends up 10 mm ahead along +Y.
    closeTo(apply(T, [0, 0, 0]), [50, 50, 0]);
    closeTo(apply(T, [10, 0, 0]), [50, 60, 0]);
    expect(det3(T)).toBeCloseTo(1, 9);
  });
});

describe("curve on part edges, start point", () => {
  const part = { id: "B", name: "Bâti <1>", partId: "pB", matrix: at(0, 0, 100) };

  it("chains edges end to end, reversing pieces, and detects a closed loop", () => {
    const r = chainPolylines([
      [[0, 0, 0], [10, 0, 0]],
      [[10, 10, 0], [10, 0, 0]],
      [[10, 10, 0], [0, 10, 0], [0, 0, 0]],
    ]);
    expect(r?.polyline).toEqual([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 0]]);
    expect(r?.closed).toBe(true);
    // A piece that does not touch the chain is left out.
    expect(chainPolylines([[[0, 0, 0], [10, 0, 0]], [[50, 0, 0], [60, 0, 0]]])?.polyline).toEqual([[0, 0, 0], [10, 0, 0]]);
    expect(planeNormalOf(r!.polyline)).toEqual([0, 0, 1]);
    expect(planeNormalOf([[0, 0, 0], [10, 0, 0], [20, 0, 0]])).toBeNull();
    expect(abscissaOf([[0, 0, 0], [10, 0, 0], [10, 10, 0]], [12, 4, 0])).toBeCloseTo(14, 9);
  });

  it("path in the frame of the part carrying the edges", () => {
    const a = doc([], [part]);
    const p: ComponentPattern = { id: "p", name: "Cu", kind: "curve", seeds: ["S"], path: "edges", edges: { component: "B", edges: [] }, count: "3", resolved: { polyline: [[0, 0, 0], [100, 0, 0]] } };
    expect(patternTransforms(p, ctxOf(a)).transforms.map(pos)).toEqual([
      [50, 0, 0],
      [100, 0, 0],
    ]);
    // Edges not resolved: error of the edges, not of the sketch.
    expect(patternTransforms({ ...p, resolved: {} }, ctxOf(a)).error).toBe("edges");
  });

  it("open path: copies from the start point, in the path direction or reversed", () => {
    const a = doc([], [part]);
    const p: ComponentPattern = { id: "p", name: "Cu", kind: "curve", seeds: ["S"], path: "edges", edges: { component: "B", edges: [] }, count: "3", resolved: { polyline: [[0, 0, 0], [100, 0, 0]] }, start: { component: "B", p: [40, 2, 0] } };
    // Even spread over what remains after the start point (60 mm).
    expect(patternTransforms(p, ctxOf(a)).transforms.map(pos)).toEqual([
      [30, 0, 0],
      [60, 0, 0],
    ]);
    // Reversed: towards the origin of the path (40 mm left).
    const r = patternTransforms({ ...p, reverse: true }, ctxOf(a)).transforms.map(pos);
    closeTo(r[0]!, [-20, 0, 0]);
    closeTo(r[1]!, [-40, 0, 0]);
    expect(patternTransforms({ ...p, spacingMode: "pitch", spacing: "40" }, ctxOf(a)).error).toBe("tooLong");
    expect(patternTransforms({ ...p, start: { component: "X", p: [0, 0, 0] } }, ctxOf(a)).error).toBe("start");
  });

  it("closed path: copies go round from the start point", () => {
    const a = doc([], [part]);
    const square: V3[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 0]];
    const p: ComponentPattern = { id: "p", name: "Cu", kind: "curve", seeds: ["S"], path: "edges", edges: { component: "B", edges: [] }, count: "4", resolved: { polyline: square, closed: true }, start: { component: "B", p: [10, 5, 0] } };
    const t = patternTransforms(p, ctxOf(a)).transforms.map(pos);
    // Start (10, 5); every 10 mm: (5, 10), (0, 5), (5, 0).
    closeTo(t[0]!, [-5, 5, 0]);
    closeTo(t[1]!, [-10, 0, 0]);
    closeTo(t[2]!, [-5, -5, 0]);
  });
});

describe("mirror", () => {
  it("same part: mirrored position with a proper rotation (det +1)", () => {
    const seed = mul4(at(30, 5, 0), rotationAbout([0, 0, 0], [0, 0, 1], 30));
    const S = reflection([0, 0, 0], [1, 0, 0]);
    const m = mirroredMatrix(S, seed, [1, 0, 0], false);
    expect(det3(m)).toBeCloseTo(1, 9);
    closeTo(pos(m), [-30, 5, 0]);
    // The local axis most aligned with the plane normal (x) is flipped: S·(−x) = (cos 30°, −sin 30°, 0);
    // the local y axis is only reflected: S·y = (sin 30°, cos 30°, 0).
    closeTo([m[0]!, m[1]!, m[4]!, m[5]!], [Math.cos(Math.PI / 6), -0.5, 0.5, Math.cos(Math.PI / 6)]);
  });

  it("same part: flipped about the mid-plane of its bounding box, not its origin", () => {
    // Block 50 × 40 × 12 with its origin at a corner, at (10, 0, 0): mirror about YZ → it occupies x ∈ [−60, −10].
    const seed = at(10, 0, 0);
    const S = reflection([0, 0, 0], [1, 0, 0]);
    const m = mirroredMatrix(S, seed, [1, 0, 0], false, [25, 20, 6]);
    expect(det3(m)).toBeCloseTo(1, 9);
    const apply = (p: V3): V3 => [m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!, m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!, m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!];
    // The block is flipped end for end: its origin corner goes to the far side.
    closeTo(apply([0, 0, 0]), [-60, 0, 0]);
    closeTo(apply([50, 40, 12]), [-10, 40, 12]);
    // Same placement through the pattern context.
    const p: ComponentPattern = { id: "p", name: "M", kind: "mirror", seeds: ["S"], ref: { kind: "base", name: "YZ" } };
    const a = doc([p]);
    const { copies } = expectedCopies(a, { ...ctxOf(a), center: () => [25, 20, 6] });
    closeTo(pos(copies[0]!.matrix), pos(mirroredMatrix(S, a.components.find((c) => c.id === "S")!.matrix, [1, 0, 0], false, [25, 20, 6])));
  });

  it("sub-assembly: mirrored about the mid-plane of its bounding box, not its origin", () => {
    // Sub-assembly whose parts span x ∈ [−20, 220] in its frame (center x = 100), placed at x = 120: about YZ, the
    // copy must span x ∈ [−340, −100] (it overlapped the parts near the origin when mirrored about its origin).
    const p: ComponentPattern = { id: "p", name: "M", kind: "mirror", seeds: ["U"], ref: { kind: "base", name: "YZ" } };
    const a = doc([p], [{ id: "U", name: "Sous <1>", partId: "", assemblyId: "sub", matrix: at(120, 0, 0) }]);
    const ctx: PatternContext = { ...ctxOf(a), occurrenceCenter: (c) => (c.id === "U" ? [100, 30, 20] : undefined) };
    const m = expectedCopies(a, ctx).copies.find((c) => c.seed === "U")!.matrix;
    expect(det3(m)).toBeCloseTo(1, 9);
    // Flipped end for end about its mid-plane x = 100.
    closeTo(apply(m, [-20, 0, 0]), [-340, 0, 0]);
    closeTo(apply(m, [220, 0, 0]), [-100, 0, 0]);
    // Turned by 30° about Z: the center of its box is mirrored, with a mirror-like orientation (det +1).
    a.components.find((c) => c.id === "U")!.matrix = mul4(at(120, 0, 0), rotationAbout([0, 0, 0], [0, 0, 1], 30));
    const r = expectedCopies(a, ctx).copies.find((c) => c.seed === "U")!.matrix;
    const seedCenter = apply(a.components.find((c) => c.id === "U")!.matrix, [100, 30, 20]);
    expect(det3(r)).toBeCloseTo(1, 9);
    closeTo(apply(r, [100, 30, 20]), [-seedCenter[0], seedCenter[1], seedCenter[2]]);
  });

  it("oblique plane through an assembly reference plane, with offset", () => {
    const p: ComponentPattern = { id: "p", name: "M", kind: "mirror", seeds: ["S"], ref: { kind: "datum", id: "D" }, offset: "5" };
    const a = doc([p]);
    const n: V3 = [Math.SQRT1_2, Math.SQRT1_2, 0];
    const { copies } = expectedCopies(a, ctxOf(a, { D: { origin: [0, 0, 0], normal: n } }));
    expect(copies).toHaveLength(1);
    const c = copies[0]!;
    expect(det3(c.matrix)).toBeCloseTo(1, 9);
    // Seed origin (10, 0, 0) reflected about the plane x + y = 5·√2.
    const d = 10 * Math.SQRT1_2 - 5;
    closeTo(pos(c.matrix), [10 - 2 * d * n[0], -2 * d * n[1], 0]);
  });

  it("opposite hand: mirrored part placed with the YZ reflection", () => {
    const p: ComponentPattern = { id: "p", name: "M", kind: "mirror", seeds: ["S"], ref: { kind: "base", name: "YZ" }, hand: "opposite", mirroredParts: { pVis: "pVisSym" } };
    const a = doc([p]);
    const c = expectedCopies(a, ctxOf(a)).copies[0]!;
    expect(c.partId).toBe("pVisSym");
    closeTo(c.matrix, at(-10));
  });
});

describe("syncPatternCopies", () => {
  const linear = (extra: Partial<ComponentPattern> = {}): ComponentPattern => ({ id: "p", name: "L", kind: "linear", seeds: ["S"], ref: { kind: "base", name: "X" }, count: "3", spacing: "50", ...extra });

  it("creates the copies after their seed, with stable identifiers", () => {
    const a = doc([linear()], [{ id: "Z", name: "Autre", partId: "pZ", matrix: at(0) }]);
    syncPatternCopies(a, ctxOf(a));
    expect(a.components.map((c) => c.id)).toEqual(["S", patternCopyId("p", "S", 1), patternCopyId("p", "S", 2), "Z"]);
    const c = a.components[2]!;
    expect(c.partId).toBe("pVis");
    expect(c.pattern).toEqual({ id: "p", seed: "S", index: 2 });
    closeTo(pos(c.matrix), [110, 0, 0]);
    // Second pass: nothing changes.
    expect(syncPatternCopies(a, ctxOf(a)).changed).toEqual([]);
  });

  it("follows the seed, the count and the skipped copies; removes the constraints of removed copies", () => {
    const a = doc([linear()]);
    syncPatternCopies(a, ctxOf(a));
    a.components[0]!.matrix = at(20, 0, 0);
    a.mates.push({
      id: "m",
      type: "coincident",
      a: { component: patternCopyId("p", "S", 2), kind: "plane", p: [0, 0, 0], d: [0, 0, 1] },
      b: { component: "S", kind: "plane", p: [0, 0, 0], d: [0, 0, 1] },
    });
    const r = syncPatternCopies(a, ctxOf(a));
    expect(r.changed).toHaveLength(2);
    closeTo(pos(a.components.find((c) => c.pattern?.index === 1)!.matrix), [70, 0, 0]);
    a.patterns![0]!.skip = [2];
    syncPatternCopies(a, ctxOf(a));
    expect(a.components.map((c) => c.id)).toEqual(["S", patternCopyId("p", "S", 1)]);
    expect(a.mates).toEqual([]);
  });

  it("suppressed pattern or deleted seed: no copies, error reported", () => {
    const a = doc([linear({ suppressed: true })]);
    syncPatternCopies(a, ctxOf(a));
    expect(a.components).toHaveLength(1);
    const b = doc([linear({ seeds: ["gone"] })]);
    expect(syncPatternCopies(b, ctxOf(b)).errors).toEqual({ p: "seeds" });
  });

  it("does not repeat a copy or a skeleton", () => {
    const a = doc([linear({ seeds: ["S", "K"] })], [{ id: "K", name: "Sq", partId: "pK", matrix: at(0), skeleton: true }]);
    syncPatternCopies(a, ctxOf(a));
    expect(a.components.filter((c) => c.pattern).every((c) => c.pattern!.seed === "S")).toBe(true);
  });
});
