import { beforeEach, describe, expect, it, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/** Files on "disk", read with a delay that varies, so that the reads of an opening overlap. */
const disk = new Map<string, Uint8Array>();
const paths = new Map<string, string>();
const entries: { id: string; kind: string; name: string }[] = [];
const reads: string[] = [];
const added: string[] = [];
let delay = 0;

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
      await new Promise((r) => setTimeout(r, Math.max(0, 20 - delay++ * 3)));
      return disk.get(p)!;
    },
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
  assemblyDoc: (id: string) => (entries.some((e) => e.id === id && e.kind === "assembly") ? { id, components: [] } : undefined),
  hideTab: () => undefined,
  remapAssemblyRef: () => undefined,
  canonical: (v: unknown) => JSON.stringify(v),
  finalPartResult: () => undefined,
  isDirty: () => false,
  markSaved: () => undefined,
  replaceFromFile: () => undefined,
}));

const { openFile } = await import("../src/docfiles/documents.ts");
const { missingRefs } = await import("../src/docfiles/missing.ts");

const part = (path: string, id: string) =>
  disk.set(path, zipSync({ "document.json": strToU8(JSON.stringify({ format: "cad.part", id, name: id, parameters: [], features: [], appearance: { color: "#888" } })) }));
const asm = (path: string, id: string, refs: { id: string; kind: "part" | "assembly"; path: string }[]) =>
  disk.set(
    path,
    zipSync({
      "assembly.json": strToU8(JSON.stringify({ format: "cad.assembly", id, name: id, components: [], mates: [] })),
      "references.json": strToU8(JSON.stringify({ format: "cad.references", references: refs.map((r) => ({ ...r, name: r.id })) })),
    }),
  );

describe("opening an assembly: references read in parallel", () => {
  beforeEach(() => {
    disk.clear();
    paths.clear();
    entries.length = 0;
    reads.length = 0;
    added.length = 0;
    delay = 0;
  });

  it("reads a part shared by two sub-assemblies once, without reporting it missing", async () => {
    part("/p/x.vpart", "x");
    part("/p/y.vpart", "y");
    asm("/p/s1.vasm", "s1", [{ id: "x", kind: "part", path: "x.vpart" }, { id: "y", kind: "part", path: "y.vpart" }]);
    asm("/p/s2.vasm", "s2", [{ id: "x", kind: "part", path: "x.vpart" }]);
    asm("/p/top.vasm", "top", [{ id: "s1", kind: "assembly", path: "s1.vasm" }, { id: "s2", kind: "assembly", path: "s2.vasm" }]);
    expect(await openFile("/p/top.vasm")).toBe("top");
    expect(added.sort()).toEqual(["x", "y"]);
    expect(reads.filter((r) => r === "/p/x.vpart")).toHaveLength(1);
    expect(missingRefs("s1")).toEqual([]);
    expect(missingRefs("s2")).toEqual([]);
    expect(entries.map((e) => e.id).sort()).toEqual(["s1", "s2", "top", "x", "y"]);
  });

  it("reads the references of an assembly at the same time", async () => {
    for (const n of ["a", "b", "c", "d"]) part(`/p/${n}.vpart`, n);
    asm("/p/top.vasm", "top", ["a", "b", "c", "d"].map((n) => ({ id: n, kind: "part" as const, path: `${n}.vpart` })));
    const started: number[] = [];
    const t0 = performance.now();
    const opened = openFile("/p/top.vasm");
    await opened;
    started.push(performance.now() - t0);
    // Four reads of up to 20 ms each: in parallel, well under their sum.
    expect(started[0]).toBeLessThan(60);
    expect(added.sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("does not hang on sub-assemblies that reference each other through two branches", async () => {
    asm("/p/x.vasm", "x", [{ id: "y", kind: "assembly", path: "y.vasm" }]);
    asm("/p/y.vasm", "y", [{ id: "x", kind: "assembly", path: "x.vasm" }]);
    asm("/p/top.vasm", "top", [{ id: "x", kind: "assembly", path: "x.vasm" }, { id: "y", kind: "assembly", path: "y.vasm" }]);
    const result = await Promise.race([openFile("/p/top.vasm"), new Promise((r) => setTimeout(() => r("timeout"), 2000))]);
    expect(result).toBe("top");
    // As before: a document already open (registered before its references are read) is simply found again.
    expect(missingRefs("x")).toEqual([]);
    expect(missingRefs("y")).toEqual([]);
    expect(reads.filter((r) => r === "/p/x.vasm")).toHaveLength(1);
  });

  it("opens a direct loop as before", async () => {
    asm("/p/a.vasm", "a", [{ id: "b", kind: "assembly", path: "b.vasm" }]);
    asm("/p/b.vasm", "b", [{ id: "a", kind: "assembly", path: "a.vasm" }]);
    expect(await openFile("/p/a.vasm")).toBe("a");
    expect(entries.map((e) => e.id).sort()).toEqual(["a", "b"]);
  });
});
