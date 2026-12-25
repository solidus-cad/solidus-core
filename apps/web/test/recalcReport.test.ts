import { describe, expect, it } from "vitest";
import type { Feature, FeatureStatus, PartDocument } from "@solidus-cad/sdk";
import { buildRecalcReport, halve, readableRefName } from "../src/recalcReport.ts";

const feature = (id: string, type: string, name: string, params: Record<string, string> = {}, extra: Partial<Feature> = {}): Feature => ({
  id,
  type,
  name,
  params,
  ...extra,
});

function doc(features: Feature[], rollback = features.length): PartDocument {
  return { format: "cad.part", formatVersion: 1, name: "P", parameters: [], features, rollback, appearance: { color: "#888" } } as unknown as PartDocument;
}

const LOST = "Arête introuvable : le modèle a changé en amont, sélectionnez-la à nouveau";

describe("recompute report", () => {
  it("lost edge of a fillet: re-select it (index and group), then suppress, roll back or delete", () => {
    const d = doc([feature("f0", "box", "Boîte1"), feature("f1", "fillet", "Congé1", { radius: "5" })]);
    const statuses: FeatureStatus[] = [
      { id: "f0", ok: true },
      { id: "f1", ok: false, error: LOST, code: "referenceLost", details: { kind: "edge", index: 1, name: "e(f0/front|f0/top)", p: [50, 0, 40] } },
    ];
    const r = buildRecalcReport(d, statuses);
    expect(r.entries).toHaveLength(1);
    const e = r.entries[0]!;
    expect(e).toMatchObject({ featureId: "f1", name: "Congé1", code: "referenceLost", error: LOST });
    expect(e.fixes.map((f) => f.kind)).toEqual(["reselect", "suppress", "rollback", "delete"]);
    expect(e.fixes[0]).toEqual({ kind: "reselect", featureId: "f1", refKind: "edge", index: 1 });
    expect(e.fixes[2]).toEqual({ kind: "rollback", featureId: "f1", index: 1 });
    expect(r.warnings).toEqual([]);
  });

  it("failed fillet: halves a plain radius, opens the feature for an expression", () => {
    const failed = (radius: string) =>
      buildRecalcReport(doc([feature("f0", "box", "Boîte1"), feature("f1", "fillet", "Congé1", { radius })]), [
        { id: "f0", ok: true },
        { id: "f1", ok: false, error: "Le congé a échoué", code: "filletFailed" },
      ]).entries[0]!.fixes[0];
    expect(failed("8")).toEqual({ kind: "reduce", featureId: "f1", param: "radius", value: "4" });
    expect(failed("R * 2")).toEqual({ kind: "edit", featureId: "f1", param: "radius" });
    expect(halve("5 mm")).toBe("2.5 mm");
    expect(halve("0.3in")).toBe("0.15 in");
    expect(halve("2,5")).toBe("1.25");
    expect(halve("L/2")).toBeNull();
  });

  it("chains a failure to its upstream cause and opens the sketch of an open contour", () => {
    const d = doc([
      feature("s1", "sketch", "Esquisse1"),
      feature("f1", "extrude", "Extrusion1", { sketch: "s1", depth: "10" }),
      feature("f2", "pattern", "Répétition1", { feature: "f1" }),
    ]);
    const r = buildRecalcReport(d, [
      { id: "s1", ok: true },
      { id: "f1", ok: false, error: "L'esquisse ne contient aucun contour fermé", code: "sketchNotClosed" },
      { id: "f2", ok: false, error: "Fonction de référence introuvable, en erreur, ou sans volume à répéter", code: "featureMissing", details: { feature: "f1", param: "feature" } },
    ]);
    expect(r.entries.map((e) => e.featureId)).toEqual(["f1", "f2"]);
    expect(r.entries[0]!.fixes[0]).toEqual({ kind: "editSketch", sketchId: "s1" });
    expect(r.entries[1]!.causeId).toBe("f1");
    expect(r.entries[1]!.fixes[0]).toEqual({ kind: "goTo", featureId: "f1" });
  });

  it("older kernel without code: generic entry with « edit »; warnings for parameters, rollback and suppression", () => {
    const d = doc([feature("f0", "box", "Boîte1"), feature("f1", "shell", "Coque1", {}, { suppressed: true }), feature("f2", "box", "Boîte2")], 2);
    const r = buildRecalcReport(d, [{ id: "f0", ok: false, error: "Message" }], { L: "Paramètre inconnu « K »" });
    expect(r.entries[0]).toMatchObject({ code: "failed", details: {} });
    expect(r.entries[0]!.fixes[0]).toEqual({ kind: "edit", featureId: "f0" });
    expect(r.warnings).toEqual([
      { kind: "parameter", name: "L", message: "Paramètre inconnu « K »" },
      { kind: "rollback", count: 1 },
      { kind: "suppressed", count: 1 },
    ]);
  });

  it("ignores the features after the rollback bar", () => {
    const d = doc([feature("f0", "box", "Boîte1"), feature("f1", "fillet", "Congé1", { radius: "5" })], 1);
    expect(buildRecalcReport(d, [{ id: "f1", ok: false, error: LOST, code: "referenceLost" }]).entries).toEqual([]);
  });

  it("makes topological names readable with the feature names", () => {
    const d = doc([feature("f0", "box", "Boîte1"), feature("f12", "extrude", "Extrusion2")]);
    expect(readableRefName("e(f0/front|f12/side(l3))", d)).toBe("e(Boîte1/front|Extrusion2/side(l3))");
  });
});
