import { describe, expect, it } from "vitest";
import {
  bodyOfTopo,
  convertToSubassembly,
  createAssemblyDocument,
  envelopeDisplayOf,
  mergeSubassembly,
  partEnvelopes,
  singlePartOf,
  subassemblyOf,
  type AssemblyDocument,
  type MateRef,
  type MeshPayload,
} from "../src/index.ts";

const ref = (component: string, extra: Partial<MateRef> = {}): MateRef => ({ component, kind: "plane", p: [0, 0, 10], d: [0, 0, 1], ...extra });

/** Flange (fixed) and shaft held by a concentric and a coincident constraint on the flange, two flanges in all. */
function assembly(): AssemblyDocument {
  const a = createAssemblyDocument("Top");
  a.components = [
    { id: "F1", name: "Flange <1>", partId: "flange", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1], fixed: true, color: "#ff0000" },
    { id: "S1", name: "Shaft <1>", partId: "shaft", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    { id: "F2", name: "Flange <2>", partId: "flange", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1] },
  ];
  a.mates = [
    { id: "m1", type: "concentric", a: ref("F1", { kind: "axis", topo: { element: "face", name: "bore" } }), b: ref("S1", { kind: "axis" }) },
    { id: "m2", type: "coincident", a: ref("S1"), b: ref("F1", { topo: { element: "face", name: "top" } }) },
    { id: "m3", type: "distance", a: ref("F1", { iface: "i-top" }), b: ref("", { datum: "pl" }), value: "4" },
    { id: "m4", type: "coincident", a: ref("F2", { sketchRef: { sketch: "@XY", entity: "plane" } }), b: ref("S1") },
  ];
  a.planes = [{ id: "pl", name: "P", def: { method: "offset", refs: [{ kind: "plane", p: [0, 0, 0], n: [0, 0, 1], component: "F1" }], distance: "3" } }];
  a.pmi = [{ id: "n1", kind: "distance", at: [{ p: [0, 0, 0], occ: "F1" }, { p: [1, 0, 0], occ: "S1" }] }];
  a.comments = [{ id: "c1", text: "check", at: "2026-12-25", anchor: { p: [0, 0, 0], occ: "F1" } }];
  return a;
}

describe("part occurrence converted to a sub-assembly", () => {
  it("keeps the occurrence ids and matrices; the part becomes the fixed first occurrence of the sub-assembly", () => {
    const a = assembly();
    const before = a.components.map((c) => ({ id: c.id, matrix: [...c.matrix] }));
    const sub = subassemblyOf("Flange", [{ partId: "flange", name: "Flange" }]);
    convertToSubassembly(a, ["F1", "F2"], sub, () => sub.components[0]!.id);
    expect(a.components.map((c) => ({ id: c.id, matrix: c.matrix }))).toEqual(before);
    const f1 = a.components[0]!;
    expect(f1.partId).toBe("");
    expect(f1.assemblyId).toBe(sub.id);
    expect(f1.fixed).toBe(true);
    expect(f1.color).toBe("#ff0000");
    expect(a.components[1]!.partId).toBe("shaft");
    expect(sub.name).toBe("Flange");
    expect(sub.components).toHaveLength(1);
    expect(sub.components[0]).toMatchObject({ partId: "flange", fixed: true, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
  });

  it("brings every constraint side on the part to the sub-occurrence; coordinates, names and interfaces kept", () => {
    const a = assembly();
    const sub = subassemblyOf("Flange", [{ partId: "flange", name: "Flange" }]);
    const child = sub.components[0]!.id;
    const r = convertToSubassembly(a, ["F1", "F2"], sub, () => child);
    expect(r.unmapped).toEqual([]);
    expect(r.remapped.filter((x) => x.kind === "mate").map((x) => `${x.id}.${x.side}`)).toEqual(["m1.a", "m2.b", "m3.a", "m4.a"]);
    expect(a.mates[0]!.a).toMatchObject({ component: `F1/${child}`, kind: "axis", p: [0, 0, 10], topo: { name: "bore" } });
    expect(a.mates[0]!.b.component).toBe("S1");
    expect(a.mates[2]!.a).toMatchObject({ component: `F1/${child}`, iface: "i-top" });
    expect(a.mates[2]!.b).toMatchObject({ component: "", datum: "pl" });
    expect(a.mates[3]!.a).toMatchObject({ component: `F2/${child}`, sketchRef: { sketch: "@XY" } });
    expect(a.mates.every((m) => !m.unresolved)).toBe(true);
    // Reference plane, PMI anchor and comment pin follow too.
    expect(a.planes![0]!.def.refs[0]).toMatchObject({ component: `F1/${child}` });
    expect(a.pmi![0]!.at.map((x) => x.occ)).toEqual([`F1/${child}`, "S1"]);
    expect(a.comments![0]!.anchor!.occ).toBe(`F1/${child}`);
  });

  it("only the chosen occurrence when the others are left as parts", () => {
    const a = assembly();
    const sub = subassemblyOf("Flange", [{ partId: "flange", name: "Flange" }]);
    convertToSubassembly(a, ["F1"], sub, () => sub.components[0]!.id);
    expect(a.components[2]).toMatchObject({ id: "F2", partId: "flange" });
    expect(a.components[2]!.assemblyId).toBeUndefined();
    expect(a.mates[3]!.a.component).toBe("F2");
  });

  it("one part per body: each side goes to the part of its body, the others are flagged", () => {
    const a = assembly();
    const sub = subassemblyOf("Flange", [
      { partId: "p-ring", name: "Ring" },
      { partId: "p-hub", name: "Hub" },
    ]);
    const [ring, hub] = sub.components.map((c) => c.id);
    const body: Record<string, string> = { bore: hub!, top: ring! };
    const r = convertToSubassembly(a, ["F1"], sub, (x) => (x.topo ? (body[x.topo.name] ?? null) : x.iface ? null : ring!));
    expect(a.mates[0]!.a.component).toBe(`F1/${hub}`);
    expect(a.mates[1]!.b.component).toBe(`F1/${ring}`);
    // The interface could not be placed: flagged on its side, kept on the first part.
    expect(r.unmapped).toEqual([{ mate: "m3", side: "a", component: "F1", reason: "body" }]);
    expect(a.mates[2]!.unresolved).toBe("a");
    expect(sub.components.map((c) => !!c.fixed)).toEqual([true, false]);
  });

  it("body of a topological name, from the mesh ranges", () => {
    const mesh = {
      names: { faces: ["a", "b", "c"], edges: ["e0", "e1"] },
      bodies: [
        { id: "B1", faces: [0, 2], edges: [0, 1] },
        { id: "B2", faces: [2, 1], edges: [1, 1] },
      ],
    } as Pick<MeshPayload, "names" | "bodies">;
    expect(bodyOfTopo(mesh, { element: "face", name: "b" })).toBe("B1");
    expect(bodyOfTopo(mesh, { element: "face", name: "c" })).toBe("B2");
    expect(bodyOfTopo(mesh, { element: "vertex", name: "e1", end: "start" })).toBe("B2");
    expect(bodyOfTopo(mesh, { element: "face", name: "zz" })).toBeUndefined();
  });

  it("merge back: a sub-assembly of a single part becomes the part again, references back on the occurrence", () => {
    const a = assembly();
    const original = JSON.parse(JSON.stringify(a)) as AssemblyDocument;
    const sub = subassemblyOf("Flange", [{ partId: "flange", name: "Flange" }]);
    convertToSubassembly(a, ["F1", "F2"], sub, () => sub.components[0]!.id);
    expect(singlePartOf(a.components[0]!, sub)?.partId).toBe("flange");
    mergeSubassembly(a, ["F1", "F2"], sub);
    expect(a).toEqual(original);
  });

  it("merge refused for a sub-assembly of several parts", () => {
    const sub = subassemblyOf("Two", [
      { partId: "x", name: "X" },
      { partId: "y", name: "Y" },
    ]);
    expect(singlePartOf({ assemblyId: sub.id }, sub)).toBeNull();
  });
});

describe("reserved envelopes", () => {
  it("listed from the body interfaces; ghost until detailed, then wire, unless chosen", () => {
    const ifaces = [
      { id: "e1", name: "Place of Motor", kind: "body" as const, ref: { body: "b1" }, envelope: { name: "Motor", owner: "Ana" } },
      { id: "e2", name: "Body", kind: "body" as const, ref: { body: "b2" } },
      { id: "f1", name: "Face", kind: "face" as const, ref: { topo: { element: "face" as const, name: "x" } } },
    ];
    expect(partEnvelopes({ interfaces: ifaces }).map((i) => i.id)).toEqual(["e1"]);
    const a = createAssemblyDocument("A");
    const skel = { id: "K", name: "Skeleton", partId: "skel", matrix: [], skeleton: true };
    a.components = [skel];
    expect(envelopeDisplayOf(a, skel, "e1")).toBe("ghost");
    a.components.push({ id: "M", name: "Motor <1>", partId: "motor", matrix: [], envelope: { skeleton: "K", iface: "e1" } });
    expect(envelopeDisplayOf(a, skel, "e1")).toBe("wire");
    expect(envelopeDisplayOf(a, { ...skel, envelopeDisplay: { e1: "hidden" } }, "e1")).toBe("hidden");
  });
});
