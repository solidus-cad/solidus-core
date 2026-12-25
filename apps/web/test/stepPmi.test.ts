import { describe, expect, it } from "vitest";
import type { PmiNote } from "@solidus-cad/sdk";
import { igesPartColors, parseTolerance, stepPmiDims, type MeasuredNote } from "../src/exchange/stepPmi.ts";
import { closedFormat, unreadableFormat } from "../src/exchange/proprietary.ts";
import { CONVERTER_INPUTS, converterInputs } from "../src/exchange/converter.ts";

describe("tolerances of the 3D dimensions", () => {
  it("reads symmetric and unequal deviations", () => {
    expect(parseTolerance("±0.1")).toEqual({ plus: 0.1, minus: -0.1 });
    expect(parseTolerance(" +/- 0,05 ")).toEqual({ plus: 0.05, minus: -0.05 });
    expect(parseTolerance("+0.2/0")).toEqual({ plus: 0.2, minus: 0 });
    expect(parseTolerance("+0.2/-0.1")).toEqual({ plus: 0.2, minus: -0.1 });
    expect(parseTolerance("+0.1 -0.05")).toEqual({ plus: 0.1, minus: -0.05 });
    expect(parseTolerance("0/-0.2")).toEqual({ plus: 0, minus: -0.2 });
  });
  it("reads ISO fits", () => {
    expect(parseTolerance("H7")).toEqual({ fit: "H7" });
    expect(parseTolerance("g6")).toEqual({ fit: "g6" });
    expect(parseTolerance("H7 / g6")).toEqual({ fit: "H7/g6" });
  });
  it("leaves out free text", () => {
    expect(parseTolerance(undefined)).toBeUndefined();
    expect(parseTolerance("")).toBeUndefined();
    expect(parseTolerance("max")).toBeUndefined();
    expect(parseTolerance("0.1")).toBeUndefined();
  });
});

describe("dimensions sent to the kernel", () => {
  const notes: PmiNote[] = [
    { id: "a", kind: "distance", at: [{ p: [0, 0, 0] }, { p: [100, 0, 0] }], dir: [1, 0, 0], tol: "±0.1" },
    { id: "b", kind: "diameter", at: [{ p: [60, 30, 20] }], tol: "H7" },
    { id: "c", kind: "angle", at: [{ p: [0, 10, 10] }, { p: [10, 0, 10] }], elements: [{ kind: "face", dir: [-1, 0, 0] }, { kind: "edge", dir: [0, 0, 1] }] },
    { id: "d", kind: "distance", at: [{ p: [0, 0, 0] }, { p: [1, 0, 0] }] },
    { id: "e", kind: "radius", at: [{ p: [0, 0, 0] }] },
  ];
  const measured: (MeasuredNote | null)[] = [
    { kind: "distance", a: [0, 30, 20], b: [100, 30, 20], dir: [1, 0, 0], value: 100, lost: false },
    { kind: "diameter", c: [50, 30, 20], e: [1, 0, 0], r: 10, value: 20, lost: false },
    { kind: "angle", a: [0, 10, 10], b: [10, 0, 10], value: 90, lost: false },
    { kind: "distance", a: [0, 0, 0], b: [1, 0, 0], value: 1, lost: true },
    null,
  ];
  it("measures again, puts the diameter point on the circle, leaves out what is lost", () => {
    const { dims, left } = stepPmiDims(notes, measured);
    expect(left).toBe(2);
    expect(dims).toEqual([
      { kind: "distance", points: [[0, 30, 20], [100, 30, 20]], dir: [1, 0, 0], value: 100, tol: { plus: 0.1, minus: -0.1 } },
      { kind: "diameter", points: [[60, 30, 20]], value: 20, tol: { fit: "H7" } },
      { kind: "angle", points: [[0, 10, 10], [10, 0, 10]], elements: ["face", "edge"], value: 90 },
    ]);
  });
});

describe("colors of an IGES file", () => {
  it("makes the most frequent color the part color when every face is colored", () => {
    const faces = [1, 2, 3, 4, 5, 6].map((face) => ({ face, color: face === 2 ? "#ff0000" : "#808080" }));
    expect(igesPartColors({ count: 6, faces })).toEqual({ color: "#808080", faces: [{ rank: 2, color: "#ff0000" }] });
  });
  it("lists the colored faces only otherwise", () => {
    expect(igesPartColors({ count: 6, faces: [{ face: 3, color: "#00ff00" }] })).toEqual({ faces: [{ rank: 3, color: "#00ff00" }] });
    expect(igesPartColors({ count: 6, faces: [] })).toBeNull();
    expect(igesPartColors(null)).toBeNull();
  });
});

describe("Parasolid and JT", () => {
  it("reads Parasolid transmit files through the converter", () => {
    expect(CONVERTER_INPUTS.x_t).toBe("Parasolid");
    expect(CONVERTER_INPUTS.x_b).toBe("Parasolid");
    const listed = converterInputs([{ id: "xt", read: true, write: true, extensions: ["x_b", "x_t"] }]);
    expect(listed).toEqual({ x_b: "Parasolid", x_t: "Parasolid" });
  });
  it("says that JT is not read, and does not take it for a closed format of the converter", () => {
    expect(unreadableFormat("carter.JT")).toBe("import.jt");
    expect(unreadableFormat("carter.step")).toBeUndefined();
    expect(closedFormat("carter.jt")).toBeUndefined();
  });
});
