import { beforeEach, describe, expect, it, vi } from "vitest";

const parts = new Map<string, { id: string; name: string; features: unknown[] }>();
const asms = new Map<string, { id: string; leaves: { key: string; partId: string; matrix: number[]; skeleton: boolean }[] }>();
const placedBrep = vi.fn(async (p: { key: string }[]) => new TextEncoder().encode(`brep:${p.map((x) => x.key).join(",")}`));

vi.mock("../src/store.ts", () => ({ placedBrep: (p: { key: string }[]) => placedBrep(p) }));
vi.mock("../src/workspace.ts", () => ({
  partDoc: (id: string) => parts.get(id),
  assemblyDoc: (id: string) => asms.get(id),
  asmLeaves: (a: { leaves: unknown[] }) => a.leaves,
  canonical: (v: unknown) => JSON.stringify(v),
}));

const { prepareShape, readShape, shapeOf, SHAPE_FILE } = await import("../src/docfiles/shape.ts");
const text = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : undefined);

describe("shape.brp of the saved files", () => {
  beforeEach(() => {
    parts.clear();
    asms.clear();
    placedBrep.mockClear();
  });

  it("computes the shape of a part once, and again after a change", async () => {
    parts.set("p1", { id: "p1", name: "Bride", features: [] });
    await prepareShape("p1", "part");
    await prepareShape("p1", "part");
    expect(placedBrep).toHaveBeenCalledTimes(1);
    expect(text(shapeOf("p1", "part"))).toBe("brep:p1");
    parts.get("p1")!.features.push({ type: "box" });
    expect(shapeOf("p1", "part")).toBeUndefined(); // changed since: not written
    await prepareShape("p1", "part");
    expect(placedBrep).toHaveBeenCalledTimes(2);
  });

  it("places the parts of an assembly, skeletons excluded", async () => {
    parts.set("a", { id: "a", name: "A", features: [] });
    parts.set("s", { id: "s", name: "S", features: [] });
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
    asms.set("asm", { id: "asm", leaves: [{ key: "o1", partId: "a", matrix: m, skeleton: false }, { key: "o2", partId: "s", matrix: m, skeleton: true }] });
    await prepareShape("asm", "assembly");
    expect(placedBrep.mock.calls[0]![0]).toEqual([expect.objectContaining({ key: "o1", matrix: m })]);
    expect(text(shapeOf("asm", "assembly"))).toBe("brep:o1");
  });

  it("keeps the shape read from an unchanged file, and writes none without geometry", async () => {
    parts.set("p2", { id: "p2", name: "Lue", features: [] });
    readShape({ [SHAPE_FILE]: new TextEncoder().encode("from file") }, "p2");
    await prepareShape("p2", "part");
    expect(placedBrep).not.toHaveBeenCalled();
    expect(text(shapeOf("p2", "part"))).toBe("from file");
    placedBrep.mockRejectedValueOnce(new Error("Aucune géométrie à exporter"));
    parts.get("p2")!.features.push({ type: "sketch" });
    await prepareShape("p2", "part");
    expect(shapeOf("p2", "part")).toBeUndefined();
  });
});
