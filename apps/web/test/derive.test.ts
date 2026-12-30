import { describe, expect, it, vi } from "vitest";
import { createPartDocument, emptySketch, type MeshPayload, type PartDocument, type PartInterface } from "@solidus-cad/sdk";

// Resolution only: the stores of the application and the workspace are left out.
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
const docs = new Map<string, PartDocument>();
const queries: Record<string, unknown>[] = [];
const active = { doc: createPartDocument("Pièce") as PartDocument };
vi.mock("../src/store.ts", () => ({
  commit: () => {},
  commitAnnotation: () => {},
  editingFeature: () => undefined,
  getViewer: () => null,
  kernelQuery: async (doc: PartDocument, req: { kind: string; body: string; matrix?: number[] }) => {
    queries.push({ doc: doc.id!, ...req });
    if (req.body !== "env") throw new Error("Corps introuvable");
    return { data: "QUJD", names: ["env/a", "env/b"], sig: "6;1" };
  },
  onPartRecomputed: () => () => {},
  setMessage: () => {},
  updateDerive: () => {},
  get state() {
    return { doc: active.doc, sketchInfos: {}, selection: [], features: [] };
  },
}));
vi.mock("../src/workspace.ts", () => ({
  activeKind: () => "part",
  asmLeaves: () => [],
  assemblyDoc: () => undefined,
  openParts: () => [...docs.values()].map((d) => ({ id: d.id, kind: "part", name: d.name })),
  partDoc: (id: string) => docs.get(id),
  partResultFor: async () => ({ mesh: { ...faceMesh(40), bodies: [{ id: "env" }, { id: "f0" }] }, sketches: {} }),
  ws: { partRev: 0, activeId: "", entries: [] },
}));

const { deriveItem, derivesFrom, resolveDerive } = await import("../src/derive.ts");

/** Square face (0..10)² at z = `z`, named "f0/top". */
function faceMesh(z: number): MeshPayload {
  return {
    positions: new Float32Array([0, 0, z, 10, 0, z, 10, 10, z, 0, 10, z]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    faceGroups: new Int32Array([0, 6, 0]),
    edges: new Float32Array([0, 0, z, 10, 0, z]),
    edgeGroups: new Int32Array([0, 2, 0]),
    names: { faces: ["f0/top"], edges: ["e(f0/top|f0/front)"] },
  } as unknown as MeshPayload;
}

const plane: PartInterface = { id: "ij", name: "Plan de joint", kind: "plane", ref: { sketch: "pj", entity: "plane" } };
const face: PartInterface = { id: "if", name: "Dessus", kind: "face", ref: { topo: { element: "face", name: "f0/top" } } };
const entraxe: PartInterface = { id: "ie", name: "Entraxe", kind: "param", ref: { param: "E" } };
const contour: PartInterface = { id: "ic", name: "Contour", kind: "sketch", ref: { sketch: "sk", entity: "plane" } };

function skeleton(h = "40"): PartDocument {
  const d = createPartDocument("Squelette");
  d.id = "skel";
  d.parameters = [
    { name: "H", expr: h },
    { name: "E", expr: "80" },
  ];
  const sk = emptySketch("XY");
  sk.plane.datum = "pj";
  sk.geometry = [
    { id: "a", type: "point", x: 0, y: 0 },
    { id: "b", type: "point", x: 30, y: 0 },
    { id: "l", type: "line", p1: "a", p2: "b" },
  ];
  d.features = [
    { id: "pj", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "base", name: "XY" }], distance: "H" } },
    { id: "sk", type: "sketch", name: "Esquisse1", params: {}, sketch: sk },
  ];
  d.rollback = 2;
  d.interfaces = [plane, face, entraxe, contour];
  return d;
}

describe("derive: resolution of the source interfaces", () => {
  it("reads a reference plane with its frame, a face as a plane, a parameter with its value", () => {
    const d = skeleton();
    const p = deriveItem(d, plane, null, {});
    expect(p.plane?.origin.z).toBeCloseTo(40, 9);
    expect(p.plane?.normal).toEqual({ x: 0, y: 0, z: 1 });
    const f = deriveItem(d, face, faceMesh(40), {});
    expect(f.plane?.normal.z).toBeCloseTo(1, 9);
    expect(f.plane?.origin.z).toBeCloseTo(40, 6);
    expect(deriveItem(d, entraxe, null, {})).toMatchObject({ value: 80 });
  });

  it("copies the solved curves of a sketch, waits for an unsolved one, reports a removed plane", () => {
    const d = skeleton();
    const solved = { sk: { geometry: d.features[1]!.sketch!.geometry, dof: 0, conflicting: [], redundant: [] } };
    const s = deriveItem(d, contour, null, solved);
    expect(s.curves).toHaveLength(3);
    expect(s.plane?.origin.z).toBeCloseTo(40, 9);
    expect(deriveItem(d, contour, null, {})).toMatchObject({ error: "pending" });
    d.features[0]!.suppressed = true;
    expect(deriveItem(d, plane, null, {})).toMatchObject({ error: "missing" });
  });

  it("resolves the chosen interfaces of an open part, an interface gone being reported", async () => {
    docs.clear();
    docs.set("skel", skeleton("55"));
    active.doc = createPartDocument("Pièce");
    active.doc.id = "part";
    const r = await resolveDerive({ source: "skel", ifaces: ["ij", "ie", "gone"] }, "part");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sourceName).toBe("Squelette");
    expect(r.items[0]!.plane?.origin.z).toBeCloseTo(55, 9);
    expect(r.items[1]).toMatchObject({ name: "Entraxe", value: 80 });
    expect(r.items[2]).toMatchObject({ id: "gone", error: "missing" });
    expect(await resolveDerive({ source: "nope", ifaces: ["ij"] }, "part")).toEqual({ ok: false, reason: "nosource" });
  });

  it("refuses a loop: the source already derives from the part", async () => {
    docs.clear();
    const s = skeleton();
    s.features.push({ id: "dv", type: "derive", name: "Dériver1", params: {}, derive: { source: "part", version: "latest", ifaces: [] } });
    docs.set("skel", s);
    active.doc = createPartDocument("Pièce");
    active.doc.id = "part";
    expect(derivesFrom("skel", "part")).toBe(true);
    expect(await resolveDerive({ source: "skel", ifaces: ["ij"] }, "part")).toEqual({ ok: false, reason: "loop" });
    // Indirect: part ← B ← skel ← part.
    s.features.pop();
    const b = createPartDocument("B");
    b.id = "b";
    b.features = [{ id: "dv", type: "derive", name: "D", params: {}, derive: { source: "part", version: "latest", ifaces: [] } }];
    docs.set("b", b);
    s.features.push({ id: "dv2", type: "derive", name: "D", params: {}, derive: { source: "b", version: "latest", ifaces: [] } });
    expect(derivesFrom("skel", "part")).toBe(true);
    expect(derivesFrom("b", "skel")).toBe(false);
  });

  it("body mode: asks the kernel for the BRep of a body interface, a body gone being reported", async () => {
    docs.clear();
    const d = skeleton();
    d.interfaces = [...d.interfaces!, { id: "ib", name: "Enveloppe", kind: "body", ref: { body: "env" } }, { id: "ix", name: "Autre", kind: "body", ref: { body: "f0" } }];
    docs.set("skel", d);
    active.doc = createPartDocument("Pièce");
    active.doc.id = "part";
    queries.length = 0;
    const r = await resolveDerive({ source: "skel", ifaces: ["ib", "ix"] }, "part");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items[0]).toEqual({ id: "ib", name: "Enveloppe", kind: "body", brep: { data: "QUJD", names: ["env/a", "env/b"], sig: "6;1" } });
    // The kernel refuses the second body: no geometry.
    expect(r.items[1]).toMatchObject({ id: "ix", error: "nogeom" });
    expect(queries[0]).toEqual({ doc: "skel", kind: "bodyBrep", body: "env" });
  });
});
