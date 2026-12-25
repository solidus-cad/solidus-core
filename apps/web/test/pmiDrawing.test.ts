import { describe, expect, it, vi } from "vitest";
import type { PmiNote } from "@solidus-cad/sdk";

// The presentation is pure geometry: the stores of the application are left out.
const stored = new Map<string, string>([["cad.units", "mm"]]);
vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
vi.mock("../src/store.ts", () => ({ commitAnnotation: () => {}, state: {} }));
vi.mock("../src/workspace.ts", () => ({ activeKind: () => "part", commitAsm: () => {}, leafMatrix: () => null, ws: {} }));
vi.mock("../src/assembly/flex.ts", () => ({ invRigid: (m: number[]) => m }));

const { pmiDrawing } = await import("../src/pmi.ts");
const { stepPmiDims } = await import("../src/exchange/stepPmi.ts");

describe("graphic presentation of the dimensions", () => {
  it("sends the lines and the label of the 3D view, with a decimal point", () => {
    const note: PmiNote = { id: "a", kind: "distance", at: [{ p: [0, 0, 0] }, { p: [12.5, 0, 0] }], offset: [0, 0, 10], tol: "±0.1" };
    const g = { kind: "distance" as const, a: [0, 0, 0] as [number, number, number], b: [12.5, 0, 0] as [number, number, number], offset: [0, 0, 10] as [number, number, number], dir: null, value: 12.5, lost: false };
    const d = pmiDrawing(note, g, false);
    expect(d.text).toBe("12.5 ±0.1");
    expect(d.label).toEqual([6.25, 0, 10]);
    // Two extension lines, the dimension line, two arrows of two strokes.
    expect(d.segments.length).toBe(7);
    const { dims } = stepPmiDims([note], [g], [d]);
    expect(dims[0]!.presentation).toEqual({ segments: d.segments, polylines: [], label: [6.25, 0, 10], text: "12.5 ±0.1" });
    expect(stepPmiDims([note], [g]).dims[0]!.presentation).toBeUndefined();
  });
});

