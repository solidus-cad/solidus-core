import { describe, expect, it, vi } from "vitest";
import { convertToSubassembly, createPartDocument, subassemblyOf, type AssemblyDocument, type MeshPayload } from "@solidus-cad/sdk";
import { solveAssembly } from "../src/assembly/flex.ts";
import { skeletonBody } from "../src/assembly/skeleton.ts";

// Resolution only: the stores of the application are left out.
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
vi.mock("../src/store.ts", () => ({ commitAnnotation: () => {}, getViewer: () => null, onPartRecomputed: () => () => {}, setMessage: () => {}, state: { doc: {}, sketchInfos: {}, selection: [] } }));
const { resolveInterface } = await import("../src/interfaces.ts");

const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

/** Two bodies: B1 = face 0 + edge 0, B2 = face 1 + edge 1. */
function twoBodies(): MeshPayload {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 5, 0, 0, 6, 0, 0, 6, 1, 0]),
    normals: new Float32Array(18),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    faceGroups: new Int32Array([0, 3, 0, 3, 3, 1]),
    edges: new Float32Array([0, 0, 0, 1, 0, 0, 5, 0, 0, 6, 0, 0]),
    edgeGroups: new Int32Array([0, 2, 0, 2, 2, 1]),
    bodies: [
      { id: "B1", faces: [0, 1], edges: [0, 1] },
      { id: "B2", faces: [1, 1], edges: [1, 1] },
    ],
  } as unknown as MeshPayload;
}

describe("part converted to a sub-assembly: the solve keeps the parts in place", () => {
  it("shaft concentric and coincident on the flange: same positions once the flange is a rigid sub-assembly", () => {
    const a: AssemblyDocument = {
      format: "cad.assembly",
      formatVersion: 1,
      id: "top",
      name: "Top",
      groups: [],
      components: [
        { id: "flange", name: "Flange <1>", partId: "pF", matrix: at(10, 0, 0), fixed: true },
        { id: "shaft", name: "Shaft <1>", partId: "pS", matrix: at(10, 0, 5) },
      ],
      mates: [
        { id: "c", type: "concentric", a: { component: "flange", kind: "axis", p: [0, 0, 0], d: [0, 0, 1], topo: { element: "face", name: "bore" } }, b: { component: "shaft", kind: "axis", p: [0, 0, 0], d: [0, 0, 1] } },
        { id: "k", type: "coincident", a: { component: "flange", kind: "plane", p: [0, 0, 5], d: [0, 0, 1], topo: { element: "face", name: "top" } }, b: { component: "shaft", kind: "plane", p: [0, 0, 0], d: [0, 0, -1] } },
      ],
    };
    const before = solveAssembly(a, () => undefined);
    expect(before.ok).toBe(true);
    const sub = subassemblyOf("Flange", [{ partId: "pF", name: "Flange" }]);
    const r = convertToSubassembly(a, ["flange"], sub, () => sub.components[0]!.id);
    expect(r.unmapped).toEqual([]);
    // The shaft is pulled away: the solve brings it back against the flange, through the sub-occurrence.
    a.components[1]!.matrix = at(40, 30, 80);
    const after = solveAssembly(a, (id) => (id === sub.id ? sub : undefined));
    expect(after.ok).toBe(true);
    const m = after.updates.find((u) => u.id === "shaft")!.matrix;
    expect([m[12], m[13], m[14]].map((v) => Math.round(v! * 1e6) / 1e6)).toEqual([10, 0, 5]);
    expect(after.updates.find((u) => u.id === "flange")).toBeUndefined();
  });
});

describe("reserved envelopes in the view", () => {
  it("a detailed envelope leaves the translucent skeleton and is drawn as wire; hidden: not drawn at all", () => {
    const mesh = twoBodies();
    const ghost = skeletonBody({ skeleton: true }, mesh, new Map([["B2", "ghost" as const]]));
    expect(ghost).toEqual({ mesh, reference: "ghost" });
    const wire = skeletonBody({ skeleton: true }, mesh, new Map([["B2", "wire" as const]]));
    expect(wire.reference).toBe("ghost");
    expect([...wire.mesh!.indices]).toEqual([0, 1, 2]);
    // Face ids kept: picking and topological names stay valid.
    expect([...wire.mesh!.faceGroups]).toEqual([0, 3, 0]);
    expect([...wire.wire!]).toEqual([5, 0, 0, 6, 0, 0]);
    // Same choice, same arrays (the view does not rebuild the occurrence).
    expect(skeletonBody({ skeleton: true }, mesh, new Map([["B2", "wire" as const]])).mesh).toBe(wire.mesh);
    const hidden = skeletonBody({ skeleton: true }, mesh, new Map([["B2", "hidden" as const]]));
    expect(hidden.wire).toBeUndefined();
    expect([...hidden.mesh!.indices]).toEqual([0, 1, 2]);
    // Every body taken out: edges only.
    const all = skeletonBody({ skeleton: true }, mesh, new Map([["B1", "wire" as const], ["B2", "wire" as const]]));
    expect(all.mesh).toBeNull();
    expect(all.wire!.length).toBe(12);
  });

  it("a body interface resolves while its body exists in the last recompute", () => {
    const doc = createPartDocument("Skeleton");
    const iface = { id: "e", name: "Place of Motor", kind: "body" as const, ref: { body: "B2" }, envelope: { name: "Motor" } };
    expect(resolveInterface(doc, iface, twoBodies(), {})).toEqual({ ok: true, kind: "body", body: "B2" });
    expect(resolveInterface(doc, { ...iface, ref: { body: "B9" } }, twoBodies(), {})).toEqual({ ok: false, reason: "missing" });
    expect(resolveInterface(doc, iface, null, {})).toEqual({ ok: false, reason: "pending" });
  });
});
