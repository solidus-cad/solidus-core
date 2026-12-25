import { beforeEach, describe, expect, it, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/** Partial loading (unloaded.ts): references left unloaded at the opening, kept by the save. Same mocks as openParallel.test.ts. */
const disk = new Map<string, Uint8Array>();
const paths = new Map<string, string>();
const entries: { id: string; kind: string; name: string }[] = [];
const reads: string[] = [];
const added: string[] = [];
let delay = 0;
const comps = new Map<string, { id: string; partId: string; name: string }[]>();

vi.mock("@solidus-cad/assembly", () => ({
  readMachineArchive: (data: Uint8Array) => ({ assembly: JSON.parse(strFromU8(unzipSync(data)["assembly.json"]!)), parts: [], assemblies: [] }),
}));
vi.mock("../src/store.ts", () => ({ setMessage: () => undefined }));
vi.mock("../src/i18n.ts", () => ({ t: (k: string) => k }));
vi.mock("../src/checkpoints.ts", () => ({ readCheckpoints: () => undefined, writeCheckpoints: () => undefined }));
vi.mock("../src/docfiles/thumbnail.ts", () => ({ readThumbnail: () => undefined, thumbnailOf: () => undefined, THUMBNAIL_FILE: "thumbnail.jpg" }));
vi.mock("../src/docfiles/shape.ts", () => ({ prepareShape: async () => undefined, readShape: () => undefined, shapeOf: () => undefined, SHAPE_FILE: "shape.brp" }));
vi.mock("../src/docfiles/recent.ts", () => ({ touchRecent: () => undefined }));
vi.mock("../src/docfiles/sync.ts", () => ({ announceWrite: () => undefined, onFileWritten: () => undefined }));
vi.mock("../src/docfiles/fs.ts", () => ({
  docAtPath: (p: string) => paths.get(p),
  docFile: (id: string) => [...paths].find(([, v]) => v === id)?.[0],
  setDocFile: (id: string, p: string) => void paths.set(p, id),
  docFs: {
    kind: "folder",
    exists: async (p: string) => disk.has(p),
    read: async (p: string) => {
      reads.push(p);
      // Later files answer sooner: the loads finish out of order.
      delay++;
      return disk.get(p)!;
    },
    write: async (p: string, data: Uint8Array) => void disk.set(p, data),
  },
}));
vi.mock("../src/workspace.ts", () => ({
  ws: { entries },
  activate: () => undefined,
  addPartDocument: (doc: { id: string; name: string }) => {
    added.push(doc.id);
    entries.push({ id: doc.id, kind: "part", name: doc.name });
    return doc.id;
  },
  openAssemblyBundle: (b: { assembly: { id: string; name: string } }) => {
    entries.push({ id: b.assembly.id, kind: "assembly", name: b.assembly.name });
    return b.assembly.id;
  },
  partDoc: (id: string) => (entries.some((e) => e.id === id && e.kind === "part") ? { id } : undefined),
  assemblyDoc: (id: string) => (entries.some((e) => e.id === id && e.kind === "assembly") ? { id, name: id, components: comps.get(id) ?? [], mates: [] } : undefined),
  referenceBox: (id: string) => (id === "a" ? { lo: [0, 0, 0], hi: [10, 20, 30] } : undefined),
  refreshAssembly: () => undefined,
  releaseUnusedDocuments: () => undefined,
  hideTab: () => undefined,
  remapAssemblyRef: () => undefined,
  canonical: (v: unknown) => JSON.stringify(v),
  finalPartResult: () => undefined,
  isDirty: () => false,
  markSaved: () => undefined,
  replaceFromFile: () => undefined,
}));

const { openFile, saveDoc, loadReference } = await import("../src/docfiles/documents.ts");
const { unloadedRefs } = await import("../src/docfiles/unloaded.ts");
const { boxLines } = await import("../src/docfiles/unloaded.ts");

const part = (path: string, id: string) =>
  disk.set(path, zipSync({ "document.json": strToU8(JSON.stringify({ format: "cad.part", id, name: id, parameters: [], features: [], appearance: { color: "#888" } })) }));
const asm = (path: string, id: string, refs: { id: string; kind: "part" | "assembly"; path: string; box?: unknown }[]) => {
  const components = refs.map((r) => ({ id: `c-${r.id}`, partId: r.id, name: r.id }));
  comps.set(id, components);
  disk.set(
    path,
    zipSync({
      "assembly.json": strToU8(JSON.stringify({ format: "cad.assembly", id, name: id, components, mates: [] })),
      "references.json": strToU8(JSON.stringify({ format: "cad.references", references: refs.map((r) => ({ ...r, name: r.id })) })),
    }),
  );
};
const refsOn = (path: string) => (JSON.parse(strFromU8(unzipSync(disk.get(path)!)["references.json"]!)) as { references: { id: string; path: string; box?: unknown }[] }).references;

describe("partial loading", () => {
  beforeEach(() => {
    disk.clear();
    paths.clear();
    entries.length = 0;
    reads.length = 0;
    added.length = 0;
  });

  it("opens without the skipped references, keeps them on save, loads them later", async () => {
    part("/p/a.vpart", "a");
    part("/p/b.vpart", "b");
    const box = { lo: [0, 0, 0], hi: [5, 5, 5] };
    asm("/p/top.vasm", "top", [{ id: "a", kind: "part", path: "a.vpart" }, { id: "b", kind: "part", path: "b.vpart", box }]);
    expect(await openFile("/p/top.vasm", { skip: new Set(["b"]) })).toBe("top");
    expect(added).toEqual(["a"]);
    expect(reads).not.toContain("/p/b.vpart");
    expect(unloadedRefs("top").map((r) => [r.id, r.box])).toEqual([["b", box]]);
    expect(await saveDoc("top")).toBe(true);
    const saved = refsOn("/p/top.vasm");
    expect(saved.map((r) => r.id).sort()).toEqual(["a", "b"]);
    // The loaded part gets its box, the unloaded one keeps its own and its path.
    expect(saved.find((r) => r.id === "a")!.box).toEqual({ lo: [0, 0, 0], hi: [10, 20, 30] });
    expect(saved.find((r) => r.id === "b")).toMatchObject({ path: "b.vpart", box });
    expect(await loadReference("top", "b")).toBe(true);
    expect(added.sort()).toEqual(["a", "b"]);
    expect(unloadedRefs("top")).toEqual([]);
  });

  it("box edges: twelve segments", () => {
    expect(boxLines({ lo: [0, 0, 0], hi: [1, 2, 3] }).length).toBe(12 * 2 * 3);
  });
});
