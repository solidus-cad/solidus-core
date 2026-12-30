import { describe, expect, it } from "vitest";
import { MESH_TARGET_TYPES, partBench } from "@solidus-cad/bench-part";
import { paramShown, type PartDocument } from "@solidus-cad/sdk";
import type { SketchSolver } from "@solidus-cad/sketch";
import { prepareDocument, SketchPreparer } from "@solidus-cad/kernel-wasm/src/prepare.ts";

/** Helical sweep and spring (core/part/helix.cpp): definitions of the Part bench, ribbon, preparation of the axis plane. */
describe("helical sweep and spring", () => {
  const def = (type: string) => partBench.features.find((f) => f.type === type)!;

  it("are declared with fr/en labels, in the ribbon and as tool features", () => {
    for (const type of ["helixSweep", "spring"]) {
      const d = def(type);
      expect(d, type).toBeTruthy();
      expect(d.label.fr && d.label.en).toBeTruthy();
      expect(d.icon).toMatch(/^<svg/);
      expect(MESH_TARGET_TYPES).toContain(type);
      expect(d.bodyTarget).toBe("solidOrMesh");
    }
    const group = (en: string) => partBench.ribbon.find((g) => g.label.en === en)!;
    expect(JSON.stringify(group("From sketch"))).toContain("helixSweep");
    expect(JSON.stringify(group("Primitives"))).toContain("spring");
  });

  it("shows the plane of the axis for a circle section, the sketch and its axis for a sketch section", () => {
    const d = def("helixSweep");
    const shown = (params: Record<string, string>) => d.params.filter((p) => paramShown(p, params, d.params)).map((p) => p.key);
    expect(shown({ section: "circle" })).toEqual(expect.arrayContaining(["plane", "offset", "cx", "cy", "diameter", "wire", "inner", "startAngle"]));
    expect(shown({ section: "circle" })).not.toContain("sketch");
    const sk = shown({ section: "sketch", definition: "pitchTurns", shape: "conical" });
    expect(sk).toEqual(expect.arrayContaining(["sketch", "axis", "pitch", "turns", "taper"]));
    expect(sk).not.toContain("plane");
    expect(sk).not.toContain("height");
  });

  it("prepares the frame of the axis plane (offset included)", () => {
    const params = (d: string) => Object.fromEntries(def(d).params.map((p) => [p.key, p.default]));
    const doc: PartDocument = {
      format: "cad.part",
      formatVersion: 1,
      name: "p",
      units: "mm",
      parameters: [],
      features: [
        { id: "h", type: "helixSweep", name: "h", params: { ...params("helixSweep"), offset: "5" } },
        { id: "s", type: "spring", name: "s", params: { ...params("spring"), plane: "XZ" } },
      ],
      rollback: 2,
      appearance: { color: "#888" },
    };
    const prep = prepareDocument(doc, new SketchPreparer({} as SketchSolver));
    const [h, s] = prep.input.features;
    expect(h.prepared).toMatchObject({ frame: { origin: [0, 0, 5], normal: [0, 0, 1] } });
    expect((s.prepared as { frame: { normal: number[] } }).frame.normal.map((v) => Math.round(v))).toEqual([0, -1, 0]);
  });
});
