import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { checkAssemblyLinks, checkDocumentRefs, checkUnfolded, memoryReader, unfoldArchive } from "../src/engine/index.ts";

const j = (v: unknown) => strToU8(JSON.stringify(v, null, 2));
const part = {
  format: "cad.part",
  formatVersion: 1,
  id: "p1",
  name: "Bride",
  units: "mm",
  parameters: [{ name: "L", expr: "40" }],
  features: [
    { id: "sk1", type: "sketch", name: "Esquisse", params: {} },
    { id: "ex1", type: "extrude", name: "Extrusion", params: { sketch: "sk1", depth: "L" } },
    { id: "f1", type: "fillet", name: "Congé", params: { radius: "2" }, body: "ex1" },
  ],
  rollback: 3,
  interfaces: [{ id: "i1", kind: "face", name: "Appui" }],
};
const unfolded = (doc: unknown) => unfoldArchive(zipSync({ "document.json": j(doc) }), ".vpart");

describe("checks after a merge", () => {
  it("passes a clean unfolded part", async () => {
    expect(await checkUnfolded(memoryReader(unfolded(part)))).toEqual([]);
  });

  it("finds ids listed twice, item files that are not their id, lost files and conflict markers (blocking)", async () => {
    const files = unfolded(part);
    const skel = JSON.parse(new TextDecoder().decode(files["document.json"]));
    skel.features.ids = ["sk1", "ex1", "f1", "ex1"];
    files["document.json"] = j(skel);
    files["features/f1.json"] = j({ id: "f9", type: "fillet" });
    const issues = await checkUnfolded(memoryReader(files));
    expect(issues).toContainEqual(expect.objectContaining({ code: "duplicate-id", itemId: "ex1", blocking: true }));
    expect(issues).toContainEqual(expect.objectContaining({ code: "id-mismatch", file: "features/f1.json", target: "f9", blocking: true }));

    const lost = unfolded(part);
    delete lost["features/ex1.json"];
    lost["features/sk1.json"] = strToU8('<<<<<<< HEAD\n{"id":"sk1"}\n=======\n{"id":"sk1","x":1}\n>>>>>>> theirs\n');
    const r = await checkUnfolded(memoryReader(lost));
    expect(r.map((i) => [i.code, i.file])).toEqual([
      ["conflict-markers", "features/sk1.json"],
      ["missing-file", "features/ex1.json"],
    ]);
    expect(await checkUnfolded(memoryReader({}))).toEqual([{ code: "missing-file", blocking: true, file: "cadycam.unfolded.json" }]);
  });

  it("finds features whose sketch or body is gone (a merge kept the extrusion, the other side deleted its sketch)", async () => {
    const doc = { ...part, features: part.features.filter((f) => f.id !== "sk1") };
    const issues = await checkUnfolded(memoryReader(unfolded(doc)));
    expect(issues).toEqual([{ code: "dangling-ref", blocking: false, itemId: "ex1", field: "params.sketch", target: "sk1" }]);
    const loft = { format: "cad.part", features: [{ id: "a", type: "sketch", params: {} }, { id: "l", type: "loft", params: { sections: "a, b", guides: "" }, body: "zz" }] };
    expect(checkDocumentRefs({ "document.json": loft }).map((i) => [i.field, i.target])).toEqual([
      ["params.sections", "b"],
      ["body", "zz"],
    ]);
  });

  it("finds mates on missing occurrences, duplicated ids in any list, and mates on lost interfaces or faces", () => {
    const asm = {
      format: "cad.assembly",
      components: [{ id: "c1", partId: "p1" }, { id: "c2", partId: "p2" }],
      groups: [{ id: "g", name: "A" }, { id: "g", name: "B" }],
      mates: [
        { id: "m1", type: "coincident", a: { component: "c1", iface: "i1" }, b: { component: "c3", topo: { element: "face", name: "F1" } } },
        { id: "m2", type: "concentric", a: { component: "c1", iface: "gone" }, b: { component: "c2", topo: { element: "face", name: "F9" } } },
        { id: "m3", type: "distance", a: { component: "", datum: "XY" }, b: { component: "c2", topo: { element: "edge", name: "E1" } } },
      ],
    };
    expect(checkDocumentRefs({ "assembly.json": asm }).map((i) => [i.code, i.itemId, i.target ?? i.field])).toEqual([
      ["duplicate-id", "g", "groups"],
      ["missing-component", "m1", "c3"],
    ]);
    const targets = (c: string) => (c === "c1" ? { interfaces: new Set(["i1"]) } : c === "c2" ? { interfaces: new Set<string>(), faces: new Set(["F1"]), edges: new Set(["E1"]) } : null);
    expect(checkAssemblyLinks(asm, targets).map((i) => [i.code, i.itemId, i.target])).toEqual([
      ["missing-interface", "m2", "gone"],
      ["missing-face", "m2", "F9"],
    ]);
  });
});
