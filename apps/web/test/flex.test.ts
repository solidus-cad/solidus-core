import { describe, expect, it } from "vitest";
import { IDENTITY, type AssemblyDocument } from "@solidus-cad/sdk";
import { leavesOf, solveAssembly } from "../src/assembly/flex.ts";

const at = (x: number, y = 0, z = 0) => {
  const m = [...IDENTITY];
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};

/** Cylinder: fixed body and rod concentric on the X axis; the rod measures 100 mm (end face at x = 100). */
const cylinder: AssemblyDocument = {
  format: "cad.assembly",
  formatVersion: 1,
  id: "verin",
  name: "Vérin",
  groups: [],
  components: [
    { id: "body", name: "Corps", partId: "pBody", matrix: at(0), fixed: true },
    { id: "rod", name: "Tige", partId: "pRod", matrix: at(0) },
  ],
  mates: [
    {
      id: "axe",
      type: "concentric",
      a: { component: "body", kind: "axis", p: [0, 0, 0], d: [1, 0, 0] },
      b: { component: "rod", kind: "axis", p: [0, 0, 0], d: [1, 0, 0] },
    },
  ],
};

function machine(flexible: boolean): AssemblyDocument {
  return {
    format: "cad.assembly",
    formatVersion: 1,
    id: "machine",
    name: "Machine",
    groups: [],
    components: [
      { id: "V", name: "Vérin <1>", partId: "", assemblyId: "verin", matrix: at(0, 50, 0), fixed: true, flexible },
      { id: "W", name: "Mur", partId: "pWall", matrix: at(200, 50, 0), fixed: true },
    ],
    // End of the rod (rod frame: plane x = 100, normal +X) against the wall (wall plane x = 0, normal −X).
    mates: [
      {
        id: "butee",
        type: "coincident",
        a: { component: "W", kind: "plane", p: [0, 0, 0], d: [-1, 0, 0] },
        b: { component: "V/rod", kind: "plane", p: [100, 0, 0], d: [1, 0, 0] },
      },
    ],
  };
}

const getAsm = (id: string) => (id === "verin" ? cylinder : undefined);

describe("subassemblies", () => {
  it("flexible: the rod slides up to the wall, the body does not move", () => {
    const r = solveAssembly(machine(true), getAsm);
    expect(r.ok).toBe(true);
    const v = r.updates.find((u) => u.id === "V")!;
    // The occurrence (carried by the body, fixed) does not move.
    expect(v.matrix[12]).toBeCloseTo(0, 6);
    expect(v.matrix[13]).toBeCloseTo(50, 6);
    // The rod slid 100 mm in the occurrence frame.
    expect(v.flex!.rod![12]).toBeCloseTo(100, 5);
    expect(v.flex!.body![12]).toBeCloseTo(0, 6);
    // The original subassembly is not modified.
    expect(cylinder.components[1]!.matrix[12]).toBe(0);
  });

  it("rigid: the rod cannot slide, the constraint is flagged", () => {
    const r = solveAssembly(machine(false), getAsm);
    expect(r.ok).toBe(false);
    expect(r.failing).toEqual(["butee"]);
  });
});

describe("component patterns", () => {
  /** Seed held 10 mm above a fixed base (distance between its bottom face and the top of the base); linear pattern along X. */
  const withPattern = (): AssemblyDocument => ({
    format: "cad.assembly",
    formatVersion: 1,
    id: "pat",
    name: "Pattern",
    groups: [],
    components: [
      { id: "B", name: "Base", partId: "pB", matrix: at(0), fixed: true },
      { id: "S", name: "Vis", partId: "pS", matrix: at(0, 0, 3) },
      { id: "p~S~1", name: "Vis (2)", partId: "pS", matrix: at(50, 0, 3), pattern: { id: "p", seed: "S", index: 1 } },
    ],
    mates: [
      {
        id: "d",
        type: "distance",
        value: "10",
        a: { component: "B", kind: "plane", p: [0, 0, 0], d: [0, 0, 1] },
        b: { component: "S", kind: "plane", p: [0, 0, 0], d: [0, 0, -1] },
      },
    ],
    patterns: [{ id: "p", name: "L", kind: "linear", seeds: ["S"], ref: { kind: "base", name: "X" }, count: "2", spacing: "50" }],
  });

  it("the copies follow the solved seed", () => {
    const r = solveAssembly(withPattern(), () => undefined);
    const seed = r.updates.find((u) => u.id === "S")!.matrix;
    const copy = r.updates.find((u) => u.id === "p~S~1")!.matrix;
    expect(seed[14]).toBeCloseTo(10, 5);
    expect(copy[12]).toBeCloseTo(seed[12]! + 50, 5);
    expect(copy[14]).toBeCloseTo(10, 5);
  });

  it("a part constrained on a copy follows it (second pass)", () => {
    const a = withPattern();
    a.components.push({ id: "N", name: "Écrou", partId: "pN", matrix: at(0, 0, 40) });
    // Nut: its bottom face 5 mm above the top face (z = 0 local) of the copy, centered on its axis.
    a.mates.push(
      { id: "n1", type: "distance", value: "5", a: { component: "p~S~1", kind: "plane", p: [0, 0, 0], d: [0, 0, 1] }, b: { component: "N", kind: "plane", p: [0, 0, 0], d: [0, 0, -1] } },
      { id: "n2", type: "concentric", a: { component: "p~S~1", kind: "axis", p: [0, 0, 0], d: [0, 0, 1] }, b: { component: "N", kind: "axis", p: [0, 0, 0], d: [0, 0, 1] } },
    );
    const r = solveAssembly(a, () => undefined);
    const nut = r.updates.find((u) => u.id === "N")!.matrix;
    const copy = r.updates.find((u) => u.id === "p~S~1")!.matrix;
    expect(nut[12]).toBeCloseTo(copy[12]!, 4);
    expect(nut[14]).toBeCloseTo(copy[14]! + 5, 4);
  });
});

describe("occurrence color", () => {
  const sub: AssemblyDocument = { ...cylinder, id: "sub", components: [{ ...cylinder.components[0]!, color: "#00ff00" }, cylinder.components[1]!] };
  const get = (id: string) => (id === "sub" ? sub : undefined);
  it("a part occurrence carries its own color", () => {
    expect(leavesOf({ id: "a", name: "A", partId: "p", matrix: at(0), color: "#ff0000" }, get)[0]!.color).toBe("#ff0000");
    expect(leavesOf({ id: "a", name: "A", partId: "p", matrix: at(0) }, get)[0]!.color).toBeUndefined();
  });
  it("a colored sub-assembly occurrence overrides the colors of its parts", () => {
    const plain = leavesOf({ id: "s", name: "S", partId: "", assemblyId: "sub", matrix: at(0) }, get);
    expect(plain.map((l) => l.color)).toEqual(["#00ff00", undefined]);
    const colored = leavesOf({ id: "s", name: "S", partId: "", assemblyId: "sub", matrix: at(0), color: "#0000ff" }, get);
    expect(colored.map((l) => l.color)).toEqual(["#0000ff", "#0000ff"]);
  });
});
