import { describe, expect, it } from "vitest";
import { assemblyStructure, fileOfPath, matchComponents } from "../src/exchange/assembly.ts";
import { reportItems } from "../src/exchange/report.ts";

/**
 * CADIR of a SolidWorks assembly as cadmpeg 0.6 writes it (products.rs, sldprt assembly.rs): a root occurrence
 * (the assembly), a local subassembly placed once, and parts by the path of their file, in millimetres.
 */
const cadir = {
  ir_version: 1,
  model: {
    occurrences: [
      { id: "occ:root", prototype: { scope: "local", definition: "def:root" }, parent: { kind: "root" }, ordinal: 0, transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], scale: [1, 1, 1] },
      {
        id: "occ:base",
        prototype: { scope: "external", document: { resolution: "path", path: "C:\\Projets\\Socle\\Base.SLDPRT" }, object: "Défaut" },
        parent: { kind: "occurrence", occurrence: "occ:root" },
        ordinal: 0,
        transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]],
        scale: [1, 1, 1],
        name: "Base-1",
      },
      // Subassembly turned by 90° about Z and moved by 100 mm along X.
      { id: "occ:sub", prototype: { scope: "local", definition: "def:sub" }, parent: { kind: "occurrence", occurrence: "occ:root" }, ordinal: 1, transform: [[0, -1, 0, 100], [1, 0, 0, 0], [0, 0, 1, 0]], scale: [1, 1, 1], name: "Bras-1" },
      {
        id: "occ:pin",
        prototype: { scope: "external", document: { resolution: "path", path: "C:\\Projets\\Socle\\Axe.sldprt" } },
        parent: { kind: "occurrence", occurrence: "occ:sub" },
        ordinal: 0,
        transform: [[1, 0, 0, 10], [0, 1, 0, 0], [0, 0, 1, 5]],
        scale: [1, 1, 1],
        name: "Axe-1",
        visible: false,
      },
      { id: "occ:virt", prototype: { scope: "unresolved" }, parent: { kind: "occurrence", occurrence: "occ:root" }, ordinal: 2, transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], scale: [1, 1, 1], name: "Cale^Socle-1" },
    ],
  },
};

describe("assembly read through the converter", () => {
  it("places every part file in the frame of the assembly, subassemblies expanded", () => {
    const { leaves, unresolved } = assemblyStructure(JSON.stringify(cadir));
    expect(leaves.map((l) => [l.name, l.file])).toEqual([
      ["Base-1", "Base.SLDPRT"],
      ["Axe-1", "Axe.sldprt"],
    ]);
    expect(leaves[0]!.configuration).toBe("Défaut");
    // Axe: (10, 0, 5) in the subassembly, turned by 90° about Z then moved by 100 along X → (100, 10, 5).
    const m = leaves[1]!.matrix;
    expect([m[12], m[13], m[14]]).toEqual([100, 10, 5]);
    // Column-major rotation: X axis of the part along Y of the assembly.
    expect([m[0], m[1], m[2]]).toEqual([0, 1, 0]);
    expect(leaves[1]!.hidden).toBe(true);
    expect(leaves[0]!.hidden).toBe(false);
    expect(unresolved).toEqual(["Cale^Socle-1"]);
  });

  it("finds the given files by name, whatever the case and the folder", () => {
    const { leaves } = assemblyStructure(cadir);
    const { found, missing } = matchComponents(leaves, [{ name: "base.sldprt" }, { name: "Autre.sldprt" }]);
    expect([...found.keys()]).toEqual(["base.sldprt"]);
    expect(missing).toEqual(["Axe.sldprt"]);
    expect(fileOfPath("/home/a/Axe.sldprt")).toBe("Axe.sldprt");
  });

  it("an empty or foreign document has no component", () => {
    expect(assemblyStructure({}).leaves).toEqual([]);
    expect(assemblyStructure({ model: { occurrences: [{ id: "x", prototype: { scope: "local" }, parent: { kind: "root" } }] } }).leaves).toEqual([]);
  });

  it("lists the losses and findings of a cadmpeg report", () => {
    const report = JSON.stringify({ decode: { losses: [{ severity: "warning", code: "assembly.mates-not-transferred", message: "3 mates not transferred" }] }, check: { findings: [{ severity: "error", message: "open shell" }] } });
    expect(reportItems(report)).toEqual([
      { severity: "warning", code: "assembly.mates-not-transferred", message: "3 mates not transferred" },
      { severity: "error", code: "", message: "open shell" },
    ]);
    expect(reportItems("not json")).toEqual([]);
    expect(reportItems(null)).toEqual([]);
  });
});
