import { describe, expect, it } from "vitest";
import { partBench } from "@solidus-cad/bench-part";
import { sheetMetalBench } from "@solidus-cad/bench-sheetmetal";
import { applySyncedLayouts, groupIdOf, layouts, onLayoutsChanged, serializeLayouts, setBenchLayout } from "../src/components/ribbonLayout.ts";

/** Phase 2 of the customisable ribbon: stable group ids of the workbenches, account sync hook. */
describe("ribbon group ids", () => {
  it("Part and Sheet metal groups carry stable ids, equal to those derived from the English label (layouts saved before)", () => {
    for (const bench of [partBench, sheetMetalBench]) {
      const ids = bench.ribbon.map((g) => g.id);
      expect(ids.every((id) => typeof id === "string" && id.length > 0), bench.id).toBe(true);
      expect(new Set(ids).size, bench.id).toBe(ids.length);
      bench.ribbon.forEach((g, i) => expect(g.id, `${bench.id} ${g.label.en}`).toBe(groupIdOf(g.label.en, i)));
    }
    expect(partBench.ribbon.map((g) => g.id)).toEqual(["sketch", "reference", "from-sketch", "pattern", "primitives", "dress-up", "details", "direct-editing", "bodies"]);
    expect(sheetMetalBench.ribbon.map((g) => g.id)).toEqual(["sketch", "sheet", "forms", "flat-pattern"]);
  });

  it("derives an id from a label without accents nor punctuation, or from the index", () => {
    expect(groupIdOf("Édition directe", 3)).toBe("edition-directe");
    expect(groupIdOf("Dress-up", 0)).toBe("dress-up");
    expect(groupIdOf(undefined, 4)).toBe("g4");
  });
});

describe("ribbon layout account sync hook", () => {
  it("tells the listeners of local changes, not of the layouts applied from the account", () => {
    const seen: string[] = [];
    const off = onLayoutsChanged((json) => seen.push(json));
    setBenchLayout("sketch3d", { hidden: ["sketch3d.spline"], groups: [] });
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0]!)).toEqual({ v: 1, benches: { sketch3d: { hidden: ["sketch3d.spline"], groups: [] } } });
    expect(serializeLayouts()).toBe(seen[0]);

    const remote = JSON.stringify({ v: 1, benches: { motion: { hidden: ["motion.loop"], groups: [{ id: "study", items: [{ id: "motion.close" }] }] } } });
    expect(applySyncedLayouts(remote)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(Object.keys(layouts())).toEqual(["motion"]);
    expect(layouts().motion!.hidden).toEqual(["motion.loop"]);

    off();
    setBenchLayout("motion", null);
    expect(seen).toHaveLength(1);
    expect(layouts()).toEqual({});
  });

  it("refuses an unreadable account copy, accepts an empty one (reset elsewhere)", () => {
    setBenchLayout("measure", { hidden: ["measure.clear"], groups: [] });
    expect(applySyncedLayouts("not json")).toBe(false);
    expect(applySyncedLayouts(JSON.stringify({ v: 2, benches: {} }))).toBe(false);
    expect(Object.keys(layouts())).toEqual(["measure"]);
    expect(applySyncedLayouts(JSON.stringify({ v: 1, benches: {} }))).toBe(true);
    expect(layouts()).toEqual({});
  });
});
