import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeStepString, leafCount, parseStep, partStep, stepPartColors, stepStructure } from "../src/exchange/stepAssembly.ts";

// Written by OCCT (write.step.assembly = 1): a plate, a subassembly of two pins (the second turned 90° about X and
// moved 30 mm along Y) placed at (20, 20, 10), and a third pin at (80, 30, 10). The three pins share one product.
const fixture = readFileSync(new URL("./fixtures/step-assembly.step", import.meta.url), "latin1");

const close = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));
const mul = (a: readonly number[], b: readonly number[]) => {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return o;
};

describe("STEP assembly structure", () => {
  it("reads products, subassemblies and placements", () => {
    const s = stepStructure(fixture)!;
    expect(s.roots).toHaveLength(1);
    const root = s.products.get(s.roots[0]!)!;
    expect(root.shapes).toHaveLength(0);
    expect(root.children).toHaveLength(3);
    const [plate, sub, pin] = root.children.map((c) => ({ ...c, p: s.products.get(c.pd)! }));
    expect(plate!.p.shapes.length).toBeGreaterThan(0);
    close(plate!.matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(sub!.p.children).toHaveLength(2);
    close(sub!.matrix.slice(12, 15), [20, 20, 10]);
    close(pin!.matrix.slice(12, 15), [80, 30, 10]);
    // Second pin of the subassembly: Z → −Y, then in the frame of the top.
    const turned = mul(sub!.matrix, sub!.p.children[1]!.matrix);
    close(turned.slice(8, 11), [0, -1, 0]);
    close(turned.slice(12, 15), [20, 50, 10]);
    // The same product for the three pins.
    expect(new Set([pin!.pd, ...sub!.p.children.map((c) => c.pd)]).size).toBe(1);
    expect(leafCount(s)).toBe(4);
  });

  it("writes each part as a STEP of its own", () => {
    const s = stepStructure(fixture)!;
    const pinPd = s.products.get(s.roots[0]!)!.children[2]!.pd;
    const text = new TextDecoder("latin1").decode(partStep(s, pinPd));
    expect(text.startsWith("ISO-10303-21;")).toBe(true);
    expect(text).toContain("MANIFOLD_SOLID_BREP");
    expect(text).not.toContain("NEXT_ASSEMBLY_USAGE_OCCURRENCE");
    expect(text.trimEnd().endsWith("END-ISO-10303-21;")).toBe(true);
    // A single product, whose references are all inside the file.
    const part = parseStep(text);
    expect([...part.entities.values()].filter((e) => e.types.includes("PRODUCT"))).toHaveLength(1);
    for (const e of part.entities.values()) for (const r of e.refs) expect(part.entities.has(r)).toBe(true);
  });

  it("converts the placements to millimetres", () => {
    const metres = fixture.replace(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/g, "SI_UNIT($,.METRE.)");
    const s = stepStructure(metres)!;
    close(s.products.get(s.roots[0]!)!.children[2]!.matrix.slice(12, 15), [80000, 30000, 10000]);
  });

  it("leaves a STEP without assembly to the single-part import", () => {
    const part = fixture.replace(/#\d+ = NEXT_ASSEMBLY_USAGE_OCCURRENCE[^;]*;/g, "");
    expect(stepStructure(part)).toBeNull();
  });

  it("decodes names", () => {
    expect(decodeStepString("Brid\\X2\\00E9\\X0\\")).toBe("Bridé");
    expect(decodeStepString("BridÃ©")).toBe("Bridé");
  });

  it("reads the colors: body color for the part, a face of another color by its rank", () => {
    // Written by OCCT (a block drilled through, four fillets), then styled: solid in blue, the hole in red.
    const colored = readFileSync(new URL("./fixtures/step-colored.step", import.meta.url), "latin1");
    const c = stepPartColors(colored)!;
    expect(c.color).toBe("#1a4dcc");
    expect(c.faces).toHaveLength(1);
    expect(c.faces[0]!.color).toBe("#e61a1a");
    // Rank of the hole as OCCT lists the faces (TopExp::MapShapes): planes and fillets, the hole 11th.
    expect(c.faces[0]!.rank).toBe(11);
    // No style: nothing.
    expect(stepPartColors(fixture)).toBeNull();
  });
});
