import { describe, expect, it } from "vitest";
import { createPartDocument, findInterface, publishedParameter, publishedParameters, uniqueInterfaceName, type PartDocument } from "../src/index.ts";

function skeleton(): PartDocument {
  const doc = createPartDocument("Skeleton");
  doc.parameters = [
    { name: "E", expr: "120" },
    { name: "H", expr: "E / 2" },
  ];
  doc.interfaces = [
    { id: "i1", name: "Parting plane", kind: "face", ref: { topo: { element: "face", name: "f0/top" } } },
    { id: "i2", name: "Center distance", kind: "param", ref: { param: "E" } },
    { id: "i3", name: "Half", kind: "param", ref: { param: "H" } },
  ];
  return doc;
}

describe("published interfaces of a part", () => {
  it("found by id, then by name (case ignored)", () => {
    const doc = skeleton();
    expect(findInterface(doc, "i2")?.name).toBe("Center distance");
    expect(findInterface(doc, "Parting plane")?.id).toBe("i1");
    expect(findInterface(doc, " parting PLANE")?.id).toBe("i1");
    expect(findInterface(doc, "nothing")).toBeUndefined();
    expect(findInterface(createPartDocument("Empty"), "i1")).toBeUndefined();
  });

  it("free names: the base, then numbered; the renamed interface keeps its own", () => {
    const doc = skeleton();
    expect(uniqueInterfaceName(doc, "Face")).toBe("Face");
    expect(uniqueInterfaceName(doc, "Parting plane")).toBe("Parting plane 2");
    doc.interfaces!.push({ id: "i4", name: "Parting plane 2", kind: "face", ref: {} });
    expect(uniqueInterfaceName(doc, "parting plane")).toBe("parting plane 3");
    expect(uniqueInterfaceName(doc, "Parting plane", "i1")).toBe("Parting plane");
  });

  it("published parameters: value with the formulas and the active configuration, errors otherwise", () => {
    const doc = skeleton();
    expect(publishedParameter(doc, "Center distance")).toEqual({ ok: true, value: 120 });
    expect(publishedParameter(doc, "i3")).toEqual({ ok: true, value: 60 });
    expect(publishedParameters(doc)).toEqual({ "Center distance": 120, Half: 60 });
    // Configuration of a family: its value wins.
    doc.family = { columns: ["E"], rows: [{ name: "Long", values: ["200"] }], active: 0 };
    expect(publishedParameter(doc, "Half")).toEqual({ ok: true, value: 100 });
    expect(publishedParameter(doc, "Parting plane")).toEqual({ ok: false, error: "not-param" });
    expect(publishedParameter(doc, "nothing")).toEqual({ ok: false, error: "not-found" });
    // Parameter renamed or removed in the skeleton: the interface no longer resolves.
    doc.family = undefined;
    doc.parameters = [{ name: "Entraxe", expr: "120" }, { name: "H", expr: "E / 2" }];
    expect(publishedParameter(doc, "Center distance")).toEqual({ ok: false, error: "unknown-parameter" });
    expect(publishedParameter(doc, "Half")).toEqual({ ok: false, error: "invalid" });
  });
});
