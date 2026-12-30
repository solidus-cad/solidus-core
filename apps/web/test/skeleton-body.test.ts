import { describe, expect, it } from "vitest";
import { IDENTITY, skeletonDisplayOf, type AssemblyDocument, type MeshPayload } from "@solidus-cad/sdk";
import { leavesOf, solveAssembly } from "../src/assembly/flex.ts";
import { publishedEntities, publishedSketch, skeletonBody } from "../src/assembly/skeleton.ts";

const mesh = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) } as unknown as MeshPayload;
const empty = { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) } as unknown as MeshPayload;

describe("bodies of a skeleton occurrence", () => {
  it("display: translucent by default, wire or hidden on request, nothing for an ordinary part", () => {
    expect(skeletonDisplayOf({ skeleton: true })).toBe("ghost");
    expect(skeletonDisplayOf({ skeleton: true, skeletonDisplay: "wire" })).toBe("wire");
    expect(skeletonDisplayOf({ skeleton: true, skeletonDisplay: "hidden" })).toBe("hidden");
    // Unknown value (newer file): back to the default.
    expect(skeletonDisplayOf({ skeleton: true, skeletonDisplay: "x" as never })).toBe("ghost");
    expect(skeletonDisplayOf({ skeletonDisplay: "wire" })).toBeUndefined();
  });

  it("leaves carry the display of the skeleton, not of the ordinary parts", () => {
    const [s] = leavesOf({ id: "s", name: "S", partId: "pS", matrix: [...IDENTITY], skeleton: true, skeletonDisplay: "wire" }, () => undefined);
    expect(s!.skeleton).toBe(true);
    expect(s!.skeletonDisplay).toBe("wire");
    const [p] = leavesOf({ id: "p", name: "P", partId: "pP", matrix: [...IDENTITY] }, () => undefined);
    expect(p).not.toHaveProperty("skeletonDisplay");
  });

  it("drawn as a reference body (ghost or wire), not at all when hidden or without volume", () => {
    expect(skeletonBody({ skeleton: false }, mesh)).toEqual({ mesh });
    expect(skeletonBody({ skeleton: true }, mesh)).toEqual({ mesh, reference: "ghost" });
    expect(skeletonBody({ skeleton: true, skeletonDisplay: "wire" }, mesh)).toEqual({ mesh, reference: "wire" });
    expect(skeletonBody({ skeleton: true, skeletonDisplay: "hidden" }, mesh)).toEqual({ mesh: null });
    expect(skeletonBody({ skeleton: true }, empty)).toEqual({ mesh: null });
    expect(skeletonBody({ skeleton: true }, null)).toEqual({ mesh: null });
  });

  it("a part coincident with a face of the skeleton body lands on it, the skeleton stays in place", () => {
    const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
    const a: AssemblyDocument = {
      format: "cad.assembly",
      formatVersion: 1,
      id: "asm",
      name: "Asm",
      groups: [],
      components: [
        { id: "skel", name: "Skeleton", partId: "pS", matrix: at(0, 0, 0), fixed: true, skeleton: true },
        { id: "plate", name: "Plate", partId: "pP", matrix: at(5, 5, 50) },
      ],
      // Top face of the skeleton box (z = 20, normal +Z) against the bottom face of the plate (z = 0, normal −Z).
      mates: [
        {
          id: "m",
          type: "coincident",
          a: { component: "skel", kind: "plane", p: [0, 0, 20], d: [0, 0, 1], topo: { element: "face", name: "box:top" } },
          b: { component: "plate", kind: "plane", p: [0, 0, 0], d: [0, 0, -1] },
        },
      ],
    };
    const r = solveAssembly(a, () => undefined);
    expect(r.ok).toBe(true);
    expect(r.updates.find((u) => u.id === "skel")).toBeUndefined();
    expect(r.updates.find((u) => u.id === "plate")!.matrix[14]).toBeCloseTo(20, 6);
  });
});

describe("skeleton restricted to its interfaces: lists of the constraint and pattern panels", () => {
  const entities = [
    { sketch: "@XY", entity: "plane" },
    { sketch: "sk1", entity: "plane" },
    { sketch: "sk1", entity: "l1" },
    { sketch: "sk1", entity: "l2" },
  ];
  const interfaces = [
    { id: "i1", name: "Base", kind: "plane" as const, ref: { sketch: "@XY", entity: "plane" } },
    { id: "i2", name: "Rail", kind: "axis" as const, ref: { sketch: "sk1", entity: "l2" } },
    { id: "i3", name: "Top", kind: "face" as const, ref: { topo: { element: "face" as const, name: "f/top" } } },
  ];

  it("only the published planes and lines are offered", () => {
    expect(publishedEntities(entities, interfaces)).toEqual([entities[0], entities[3]]);
    expect(publishedEntities(entities, undefined)).toEqual([]);
  });

  it("a published sketch offers its plane and its sketch to the patterns", () => {
    const withSketch = [...interfaces, { id: "i4", name: "Holes", kind: "sketch" as const, ref: { sketch: "sk1", entity: "plane" } }];
    expect(publishedEntities(entities, withSketch).map((e) => `${e.sketch}:${e.entity}`)).toEqual(["@XY:plane", "sk1:plane", "sk1:l2"]);
    expect(publishedSketch("sk1", withSketch)).toBe(true);
    expect(publishedSketch("sk1", interfaces)).toBe(false);
  });
});
