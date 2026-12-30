import { describe, expect, it } from "vitest";
import { createAssemblyDocument, createPartDocument, IDENTITY, MIN_OPACITY, normOpacity, opacityFromInput, type AssemblyDocument } from "@solidus-cad/sdk";
import { leavesOf } from "../src/assembly/flex.ts";
import { applyOccurrenceOpacity, occurrenceOpacity, occurrenceOpacityValue } from "../src/assembly/opacity.ts";

/** Adjustable opacity (lot 13): stored values, inheritance part → occurrence, multiple selection, undo snapshot. */

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function assembly(): AssemblyDocument {
  const a = createAssemblyDocument("Cadre");
  a.components.push(
    { id: "a", name: "Vitre A", partId: "p", matrix: [...IDENTITY] },
    { id: "b", name: "Vitre B", partId: "p", matrix: [...IDENTITY] },
    { id: "s", name: "Squelette", partId: "k", matrix: [...IDENTITY], skeleton: true },
  );
  return a;
}

describe("stored opacity", () => {
  it("bounded to [5 %, 100 %], rounded to the percent, opaque left out", () => {
    expect(MIN_OPACITY).toBe(0.05);
    expect(normOpacity(0.4)).toBe(0.4);
    expect(normOpacity(0.333333)).toBe(0.33);
    expect(normOpacity(0)).toBe(0.05);
    expect(normOpacity(-3)).toBe(0.05);
    expect(normOpacity(1)).toBeUndefined();
    expect(normOpacity(1.7)).toBeUndefined();
    expect(normOpacity(0.996)).toBeUndefined();
    expect(normOpacity(Number.NaN)).toBeUndefined();
    expect(normOpacity(undefined)).toBeUndefined();
  });

  it("input as a fraction or a percentage (above 1)", () => {
    expect(opacityFromInput(0.4)).toBe(0.4);
    expect(opacityFromInput(40)).toBe(0.4);
    expect(opacityFromInput(100)).toBeUndefined();
    expect(opacityFromInput(2)).toBe(0.05);
    expect(opacityFromInput(1)).toBeUndefined();
  });

  it("serialization: absent = opaque, older documents unchanged, the value survives JSON", () => {
    const part = createPartDocument("Vitre");
    expect(part.appearance.opacity).toBeUndefined();
    expect("opacity" in part.appearance).toBe(false);
    part.appearance.opacity = 0.4;
    expect(clone(part).appearance.opacity).toBe(0.4);
    const a = assembly();
    expect(JSON.stringify(a)).not.toContain("opacity");
    applyOccurrenceOpacity(a, ["a"], 0.4);
    expect(clone(a).components[0]!.opacity).toBe(0.4);
  });
});

describe("inheritance part → occurrence", () => {
  const glass = { appearance: { color: "#88ccee", opacity: 0.5 } };
  const solid = { appearance: { color: "#888888" } };

  it("the occurrence takes the part's opacity unless it sets its own", () => {
    expect(occurrenceOpacity({ skeleton: false }, glass)).toEqual({ opacity: 0.5, pickable: true });
    expect(occurrenceOpacity({ skeleton: false, opacity: 0.4 }, glass)).toEqual({ opacity: 0.4, pickable: true });
    expect(occurrenceOpacity({ skeleton: false, opacity: 0.4 }, solid)).toEqual({ opacity: 0.4, pickable: true });
    expect(occurrenceOpacity({ skeleton: false }, solid)).toEqual({});
    expect(occurrenceOpacity({ skeleton: false }, undefined)).toEqual({});
  });

  it("an occurrence set to 100 % stays opaque over a transparent part", () => {
    expect(occurrenceOpacityValue(1)).toBe(1);
    expect(occurrenceOpacity({ skeleton: false, opacity: 1 }, glass)).toEqual({});
    expect(occurrenceOpacityValue(null)).toBeUndefined();
  });

  it("skeletons keep their own display", () => {
    expect(occurrenceOpacity({ skeleton: true, opacity: 0.4 }, glass)).toEqual({});
  });

  it("through a sub-assembly: the outermost occurrence wins", () => {
    const sub = assembly();
    sub.id = "sub";
    sub.components[0]!.opacity = 0.3;
    const get = (id: string) => (id === "sub" ? sub : undefined);
    const plain = leavesOf({ id: "x", name: "X", partId: "", assemblyId: "sub", matrix: [...IDENTITY] }, get);
    expect(plain.map((l) => l.opacity)).toEqual([0.3, undefined, undefined]);
    const set = leavesOf({ id: "x", name: "X", partId: "", assemblyId: "sub", matrix: [...IDENTITY], opacity: 0.6 }, get);
    expect(set.map((l) => l.opacity)).toEqual([0.6, 0.6, 0.6]);
    // The skeleton leaf still ignores it when drawn.
    expect(occurrenceOpacity(set[2]!, glass)).toEqual({});
  });
});

describe("opacity of a multiple selection", () => {
  it("applied to all the selected occurrences, skeletons left out", () => {
    const a = assembly();
    expect(applyOccurrenceOpacity(a, ["a", "b", "s"], 0.4)).toBe(true);
    expect(a.components.map((c) => c.opacity)).toEqual([0.4, 0.4, undefined]);
  });

  it("nothing to change: no history entry (dry run false), document untouched", () => {
    const a = assembly();
    applyOccurrenceOpacity(a, ["a", "b"], 0.4);
    const before = clone(a);
    expect(applyOccurrenceOpacity(a, ["a", "b"], 0.4, true)).toBe(false);
    expect(applyOccurrenceOpacity(a, ["a", "b"], 0.4)).toBe(false);
    expect(a).toEqual(before);
    // The dry run never writes.
    expect(applyOccurrenceOpacity(a, ["a"], 0.7, true)).toBe(true);
    expect(a).toEqual(before);
  });

  it("back to the part's opacity: the field is removed", () => {
    const a = assembly();
    applyOccurrenceOpacity(a, ["a", "b"], 0.4);
    applyOccurrenceOpacity(a, ["a"], null);
    expect("opacity" in a.components[0]!).toBe(false);
    expect(a.components[1]!.opacity).toBe(0.4);
  });

  it("undo: the snapshot taken before the change (as commitAsm does) is not touched by it", () => {
    const a = assembly();
    applyOccurrenceOpacity(a, ["a"], 0.7);
    const before = clone(a);
    applyOccurrenceOpacity(a, ["a", "b"], 0.4);
    expect(a.components.map((c) => c.opacity)).toEqual([0.4, 0.4, undefined]);
    expect(before.components.map((c) => c.opacity)).toEqual([0.7, undefined, undefined]);
  });
});
