import { describe, expect, it, vi } from "vitest";
import { createPartDocument, type MeshPayload, type PartDocument, type PartInterface, type SketchSolveInfo } from "@solidus-cad/sdk";

// Resolution only: the stores of the application are left out.
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
vi.mock("../src/store.ts", () => ({ commitAnnotation: () => {}, consumedSketches: () => new Set(), getViewer: () => null, onPartRecomputed: () => () => {}, setMessage: () => {}, state: { doc: {}, sketchInfos: {}, selection: [] } }));

const { ifaceOverlay, resolveInterface, vertexTopoAt } = await import("../src/interfaces.ts");
const { locateNamed } = await import("@solidus-cad/viewer");

/**
 * Square face 0 (0..10, 0..10) at z = `z`, named `name`, and its straight edge along X named "e(f0/top|f0/front)".
 * `names: false`: mesh of a kernel without naming.
 */
function mesh(z: number, name = "f0/top", names = true): MeshPayload {
  return {
    positions: new Float32Array([0, 0, z, 10, 0, z, 10, 10, z, 0, 10, z]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    faceGroups: new Int32Array([0, 6, 0]),
    edges: new Float32Array([0, 0, z, 10, 0, z]),
    edgeGroups: new Int32Array([0, 2, 0]),
    ...(names ? { names: { faces: [name], edges: ["e(f0/top|f0/front)"] } } : {}),
  } as unknown as MeshPayload;
}

const top: PartInterface = { id: "i1", name: "Parting plane", kind: "face", ref: { topo: { element: "face", name: "f0/top" } } };
const edge: PartInterface = { id: "i2", name: "Edge", kind: "edge", ref: { topo: { element: "edge", name: "e(f0/top|f0/front)" } } };
const xy: PartInterface = { id: "i3", name: "Base", kind: "plane", ref: { sketch: "@XY", entity: "plane" } };
const param: PartInterface = { id: "i4", name: "Height", kind: "param", ref: { param: "H" } };

function doc(): PartDocument {
  const d = createPartDocument("Skeleton");
  d.parameters = [{ name: "H", expr: "40" }];
  d.interfaces = [top, edge, xy, param];
  return d;
}

describe("resolution of the published interfaces", () => {
  it("a named face gives its plane, read again on each mesh (the dimension changed, the plane follows)", () => {
    const d = doc();
    const r0 = resolveInterface(d, top, mesh(10), {});
    expect(r0).toMatchObject({ ok: true, kind: "plane", element: "face", index: 0 });
    expect(r0.ok && r0.kind !== "param" && r0.kind !== "body" ? r0.d.map((v) => v + 0) : null).toEqual([0, 0, 1]);
    const r = resolveInterface(d, top, mesh(25), {});
    expect(r.ok && r.kind !== "param" && r.kind !== "body" ? r.p[2] : null).toBeCloseTo(25, 6);
  });

  it("a named edge gives its axis; the face gone after a change: missing", () => {
    const d = doc();
    expect(resolveInterface(d, edge, mesh(10), {})).toMatchObject({ ok: true, kind: "axis", element: "edge" });
    expect(resolveInterface(d, top, mesh(10, "f7/side"), {})).toEqual({ ok: false, reason: "missing" });
  });

  it("waits for the part (no mesh yet, kernel without naming)", () => {
    const d = doc();
    expect(resolveInterface(d, top, null, {})).toEqual({ ok: false, reason: "pending" });
    expect(resolveInterface(d, top, mesh(10, "f0/top", false), {})).toEqual({ ok: false, reason: "pending" });
  });

  it("base plane without a mesh, parameter with its value, missing once the parameter is renamed", () => {
    const d = doc();
    expect(resolveInterface(d, xy, null, undefined)).toMatchObject({ ok: true, kind: "plane", p: [0, 0, 0], d: [0, 0, 1] });
    expect(resolveInterface(d, param, null, undefined)).toEqual({ ok: true, kind: "param", value: 40 });
    d.parameters = [{ name: "Height", expr: "40" }];
    expect(resolveInterface(d, param, null, undefined)).toEqual({ ok: false, reason: "missing" });
    const gone: PartInterface = { id: "i5", name: "Gone", kind: "plane", ref: { sketch: "nope", entity: "plane" } };
    expect(resolveInterface(d, gone, mesh(10), {})).toEqual({ ok: false, reason: "missing" });
  });

  it("locateNamed: by name whatever the kind, null for an unknown name, undefined without names", () => {
    expect(locateNamed({ element: "face", name: "f0/top" }, mesh(10))).toMatchObject({ element: "face", kind: "plane" });
    expect(locateNamed({ element: "face", name: "f9/top" }, mesh(10))).toBeNull();
    expect(locateNamed({ element: "face", name: "f0/top" }, mesh(10, "f0/top", false))).toBeUndefined();
  });
});

describe("vertices, sketch points and the drawing of a hovered interface", () => {
  /** Part whose sketch "s1" on XY at height 5 holds the points p1 (3, 4) and p2 (13, 4) joined by the line l1. */
  function sketched(): { d: PartDocument; solved: Record<string, SketchSolveInfo> } {
    const d = createPartDocument("Skeleton");
    d.features.push({ id: "s1", type: "sketch", name: "Esquisse1", params: {}, sketch: { plane: { base: "XY", offset: "5" }, geometry: [], constraints: [], dimensions: [] } } as never);
    const geometry = [
      { id: "p1", type: "point", x: 3, y: 4 },
      { id: "p2", type: "point", x: 13, y: 4 },
      { id: "l1", type: "line", p1: "p1", p2: "p2" },
    ];
    return { d, solved: { s1: { geometry } as unknown as SketchSolveInfo } };
  }

  it("a published sketch point resolves to its position in the part frame, missing once deleted", () => {
    const { d, solved } = sketched();
    const pt: PartInterface = { id: "i6", name: "Pivot", kind: "point", ref: { sketch: "s1", entity: "p1" } };
    expect(resolveInterface(d, pt, null, solved)).toMatchObject({ ok: true, kind: "point", p: [3, 4, 5] });
    expect(resolveInterface(d, { ...pt, ref: { sketch: "s1", entity: "p9" } }, null, solved)).toEqual({ ok: false, reason: "missing" });
    expect(resolveInterface(d, pt, null, {})).toEqual({ ok: false, reason: "pending" });
  });

  it("vertex at the end of a named open edge: its topological name (edge + end)", () => {
    expect(vertexTopoAt(mesh(10), [10, 0, 10])).toEqual({ element: "vertex", name: "e(f0/top|f0/front)", end: "end" });
    expect(vertexTopoAt(mesh(10), [0, 0, 10])).toEqual({ element: "vertex", name: "e(f0/top|f0/front)", end: "start" });
    expect(vertexTopoAt(mesh(10), [5, 5, 10])).toBeNull();
    expect(vertexTopoAt(mesh(10, "f0/top", false), [0, 0, 10])).toBeNull();
  });

  it("hover drawing: the plane outline, the sketch curves, the sketch line, a point; nothing for a face", () => {
    const { d, solved } = sketched();
    const draw = (i: PartInterface, matrix?: number[]) => ifaceOverlay(d, i, resolveInterface(d, i, mesh(0), solved), solved, mesh(0), matrix);
    const plane = draw(xy)!;
    expect(plane.lines![0]!.positions.length).toBe(6 * 6);
    const sketch = draw({ id: "s", name: "S", kind: "sketch", ref: { sketch: "s1", entity: "plane" } })!;
    expect(Array.from(sketch.lines![0]!.positions)).toEqual([3, 4, 5, 13, 4, 5]);
    const point = draw({ id: "p", name: "P", kind: "point", ref: { sketch: "s1", entity: "p2" } }, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1])!;
    expect(point.points![0]!.positions).toEqual([[113, 4, 5]]);
    expect(draw(top)).toBeNull();
  });
});
