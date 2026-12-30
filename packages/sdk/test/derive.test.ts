import { describe, expect, it } from "vitest";
import {
  activeFeatures,
  createPartDocument,
  deriveError,
  deriveFingerprint,
  derivedBodies,
  derivedParamName,
  derivedParameters,
  derivedPlaneId,
  derivedPlanes,
  derivedSketches,
  effectiveParameters,
  invertRigid,
  mulMatrix,
  partDatumPlanes,
  placeDerivedItems,
  resolveParameters,
  type DeriveBodyOp,
  type DerivedItem,
  type Feature,
} from "../src/index.ts";

const plane = (z: number): DerivedItem => ({
  id: "i1",
  name: "Plan de joint",
  kind: "face",
  plane: { origin: { x: 0, y: 0, z }, xDir: { x: 1, y: 0, z: 0 }, yDir: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
  center: { x: 50, y: 30, z },
});
const param = (v: number): DerivedItem => ({ id: "i2", name: "Entraxe", kind: "param", value: v });

function derive(items: DerivedItem[], ifaces = items.map((i) => i.id)): Feature {
  return { id: "d1", type: "derive", name: "Dériver1", params: {}, derive: { source: "skel", sourceName: "Squelette", version: "latest", ifaces, snapshot: { hash: deriveFingerprint(items), at: "", items } } };
}

describe("derive feature (reference mode)", () => {
  it("brings planes in as reference planes of the part, usable by the datum planes after it", () => {
    const f = derive([plane(40), param(80)]);
    const off: Feature = { id: "p1", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "datum", id: derivedPlaneId("d1", "i1") }], distance: "10" } };
    const d = createPartDocument("Pièce");
    d.features = [f, off];
    d.rollback = 2;
    const planes = partDatumPlanes(activeFeatures(d), new Map());
    expect(planes.get("d1:i1")?.frame?.origin.z).toBe(40);
    expect(planes.get("d1:i1")?.center).toEqual({ x: 50, y: 30, z: 40 });
    expect(planes.get("p1")?.frame?.origin.z).toBeCloseTo(50, 9);
    // A suppressed derive feature brings nothing.
    expect(derivedPlanes({ ...f, suppressed: true })).toEqual([]);
  });

  it("brings published parameters in as read-only parameters, the part's own winning", () => {
    const d = createPartDocument("Pièce");
    d.features = [derive([plane(40), param(80)])];
    d.rollback = 1;
    d.parameters = [{ name: "L", expr: "Entraxe + 20" }];
    const scope = resolveParameters(effectiveParameters(d)).scope;
    expect(scope.get("Entraxe")).toBe(80);
    expect(scope.get("L")).toBe(100);
    // Behind the rollback bar: not computed.
    expect(derivedParameters(d.features, 0)).toEqual([]);
    // Same name in the part: the part wins, the feature reports it.
    d.parameters.push({ name: "Entraxe", expr: "5" });
    expect(resolveParameters(effectiveParameters(d)).scope.get("Entraxe")).toBe(5);
    expect(deriveError(d.features[0]!, d.parameters)).toBe("Paramètre « Entraxe » déjà défini dans la pièce");
  });

  it("names a parameter after its interface, made a valid identifier", () => {
    expect(derivedParamName("Entraxe")).toBe("Entraxe");
    expect(derivedParamName("Épaisseur de paroi")).toBe("Epaisseur_de_paroi");
    expect(derivedParamName("2 trous")).toBe("_2_trous");
  });

  it("reports an explicit error for a missing interface, and before the first resolution", () => {
    const missing: DerivedItem = { id: "i1", name: "Plan de joint", kind: "face", error: "missing" };
    expect(deriveError(derive([missing]), [])).toBe("Interface « Plan de joint » introuvable dans Squelette");
    expect(derivedPlanes(derive([missing]))).toEqual([]);
    const empty: Feature = { id: "d", type: "derive", name: "D", params: {}, derive: { source: "", version: "latest", ifaces: [] } };
    expect(deriveError(empty, [])).toBe("Choisissez la pièce source");
    expect(deriveError({ ...empty, derive: { source: "s", version: "latest", ifaces: ["x"] } }, [])).toBe("Interfaces dérivées non résolues : mettez à jour la fonction");
    expect(deriveError(derive([plane(40), param(80)]), [])).toBeUndefined();
  });

  it("gives skeleton sketches for sketches, axes and points", () => {
    const sk: DerivedItem = { ...plane(10), id: "s", name: "Contour", kind: "sketch", curves: [{ id: "a", type: "point", x: 0, y: 0 }, { id: "b", type: "point", x: 5, y: 0 }, { id: "l", type: "line", p1: "a", p2: "b" }] };
    const ax: DerivedItem = { id: "a", name: "Axe", kind: "axis", axis: { p: { x: 1, y: 2, z: 3 }, d: { x: 0, y: 0, z: 2 } } };
    const pt: DerivedItem = { id: "p", name: "Pivot", kind: "point", point: { x: 4, y: 5, z: 6 } };
    const out = derivedSketches(derive([sk, ax, pt]));
    expect(out.map((s) => s.id)).toEqual(["d1:s", "d1:a", "d1:p"]);
    expect(out[0]!.geometry).toHaveLength(3);
    // Axis: segment along its direction, centered on its point.
    const axis = out[1]!;
    expect(axis.frame.xDir).toEqual({ x: 0, y: 0, z: 1 });
    expect(axis.frame.origin).toEqual({ x: 1, y: 2, z: 3 });
    expect(Math.abs(axis.frame.normal.x * axis.frame.xDir.x + axis.frame.normal.y * axis.frame.xDir.y + axis.frame.normal.z * axis.frame.xDir.z)).toBeLessThan(1e-12);
    expect(out[2]!.geometry).toEqual([{ id: "point", type: "point", x: 0, y: 0 }]);
  });

  it("fingerprints the copy (rounded) and changes it when the source moves", () => {
    expect(deriveFingerprint([plane(40), param(80)])).toBe(deriveFingerprint([plane(40 + 1e-9), param(80)]));
    expect(deriveFingerprint([plane(40), param(80)])).not.toBe(deriveFingerprint([plane(55), param(80)]));
    expect(deriveFingerprint([plane(40), param(80)])).not.toBe(deriveFingerprint([plane(40), param(100)]));
  });

  it("places the copy from the relative position of two occurrences", () => {
    // Source at x = 100, part at x = 30, rotated 90° about Z: source frame → part frame.
    const src = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1];
    const tgt = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 30, 0, 0, 1];
    const m = mulMatrix(invertRigid(tgt), src);
    const [moved] = placeDerivedItems([{ id: "p", name: "P", kind: "point", point: { x: 0, y: 0, z: 5 } }], m);
    // World (100, 0, 5) → part: (100 - 30) along the part's -Y.
    expect(moved!.point!.x).toBeCloseTo(0, 9);
    expect(moved!.point!.y).toBeCloseTo(-70, 9);
    expect(moved!.point!.z).toBeCloseTo(5, 9);
    expect(mulMatrix(invertRigid(tgt), tgt).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });
});

describe("derive: body mode", () => {
  const body = (data: string, sig = "6;1"): DerivedItem => ({ id: "ib", name: "Enveloppe", kind: "body", brep: { data, names: ["env/a"], sig } });
  const feature = (items: DerivedItem[], ops?: Record<string, DeriveBodyOp>): Feature => ({
    id: "dv",
    type: "derive",
    name: "Dériver1",
    params: {},
    derive: { source: "skel", version: "latest", ifaces: items.map((i) => i.id), ...(ops ? { ops } : {}), snapshot: { hash: deriveFingerprint(items), at: "", items } },
  });

  it("fingerprints a body by its geometric signature and names, not by the bytes of its BRep", () => {
    expect(deriveFingerprint([body("AAAA")])).toBe(deriveFingerprint([body("BBBB")]));
    expect(deriveFingerprint([body("AAAA", "6;2")])).not.toBe(deriveFingerprint([body("AAAA")]));
  });

  it("gives the kernel input: bodies with their operation, which enters the cache key", () => {
    const f = feature([body("AAAA"), plane(40)]);
    const n = derivedBodies(f)!;
    expect(n.bodies).toEqual([{ iface: "ib", op: "new", data: "AAAA", names: ["env/a"] }]);
    const c = derivedBodies(feature([body("AAAA"), plane(40)], { ib: "cut" }))!;
    expect(c.bodies[0]!.op).toBe("cut");
    expect(c.hash).not.toBe(n.hash);
    expect(derivedBodies(feature([plane(40)]))).toBeNull();
    // A body without its copy (older snapshot): the feature asks for an update.
    expect(deriveError(feature([{ id: "ib", name: "Enveloppe", kind: "body" }]), [])).toBe("Interface « Enveloppe » non résolue : mettez à jour la fonction");
  });
});
