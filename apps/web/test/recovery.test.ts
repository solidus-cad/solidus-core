import { describe, expect, it } from "vitest";
import { memoryStorage, Recorder, restoreOrder, type RecoveryEntry, type RecoveryHost } from "../src/docfiles/recovery.ts";

const entry = (id: string, kind: string, o: Partial<RecoveryEntry> = {}): RecoveryEntry => ({
  id,
  kind,
  name: id,
  background: false,
  dirty: false,
  active: false,
  order: 0,
  refs: [],
  ...o,
});

/** Documents of a fake window: content per id, encode counter. */
function fakeHost(list: RecoveryEntry[]) {
  const content = new Map(list.map((e) => [e.id, `${e.id}-v1`]));
  const encoded: string[] = [];
  let marked = false;
  const host: RecoveryHost = {
    list: () => list,
    signature: (id) => content.get(id)!,
    encode: (id) => {
      encoded.push(id);
      return new TextEncoder().encode(content.get(id)!);
    },
    mark: (on) => void (marked = on),
  };
  return { host, content, encoded, list, marked: () => marked };
}

describe("crash recovery", () => {
  it("keeps every document while one is modified, rewriting only those that changed", async () => {
    const store = memoryStorage();
    const docs = [entry("p1", "part", { order: 0 }), entry("a1", "assembly", { order: 1, dirty: true, active: true, refs: ["p1", "p2"] }), entry("p2", "part", { order: 2, background: true })];
    const f = fakeHost(docs);
    const rec = new Recorder(store, "main", f.host);
    await rec.snapshot();
    expect(f.encoded.sort()).toEqual(["a1", "p1", "p2"]);
    expect(f.marked()).toBe(true);
    expect(await store.get<RecoveryEntry[]>("main/manifest")).toEqual(docs);

    // Nothing changed: nothing encoded again. One part changed: only it.
    f.encoded.length = 0;
    await rec.snapshot();
    expect(f.encoded).toEqual([]);
    f.content.set("p2", "p2-v2");
    await rec.snapshot();
    expect(f.encoded).toEqual(["p2"]);

    // Read back by the next session: parts before the assembly, contents and flags kept.
    const next = new Recorder(store, "main", fakeHost([]).host);
    const kept = await next.read();
    expect(kept.map((k) => k.entry.id)).toEqual(["p1", "p2", "a1"]);
    expect(new TextDecoder().decode(kept[1]!.data)).toBe("p2-v2");
    expect(kept[1]!.entry.background).toBe(true);
    expect(kept[2]!.entry).toMatchObject({ dirty: true, active: true });
  });

  it("drops closed documents and empties the base once nothing is modified", async () => {
    const store = memoryStorage();
    const docs = [entry("p1", "part", { dirty: true }), entry("p2", "part")];
    const f = fakeHost(docs);
    const rec = new Recorder(store, "main", f.host);
    await rec.snapshot();
    docs.pop();
    await rec.snapshot();
    expect(await store.keys("main/")).toEqual(["main/doc/p1", "main/manifest"]);
    docs[0]!.dirty = false; // saved
    await rec.snapshot();
    expect(await store.keys("main/")).toEqual([]);
    expect(f.marked()).toBe(false);
  });

  it("proper close: base emptied and nothing written afterwards; other windows untouched", async () => {
    const store = memoryStorage();
    const other = new Recorder(store, "w-2", fakeHost([entry("x", "part", { dirty: true })]).host);
    await other.snapshot();
    const f = fakeHost([entry("p1", "part", { dirty: true })]);
    const rec = new Recorder(store, "main", f.host);
    await rec.snapshot();
    await rec.close();
    await rec.snapshot();
    expect(await store.keys("main/")).toEqual([]);
    expect(f.marked()).toBe(false);
    expect(await store.keys("w-2/")).toEqual(["w-2/doc/x", "w-2/manifest"]);
  });

  it("first write of a session removes what an earlier session left", async () => {
    const store = memoryStorage();
    await store.set("main/doc/old", new Uint8Array([1]));
    const rec = new Recorder(store, "main", fakeHost([entry("p1", "part", { dirty: true })]).host);
    await rec.snapshot();
    expect(await store.keys("main/")).toEqual(["main/doc/p1", "main/manifest"]);
  });

  it("reopening order: parts, sub-assemblies before their parents, then module documents", () => {
    const order = restoreOrder([
      entry("cam", "cam", { order: 0, refs: ["top"] }),
      entry("top", "assembly", { order: 1, refs: ["sub", "p1"] }),
      entry("sub", "assembly", { order: 2, refs: ["p1"] }),
      entry("p1", "part", { order: 3 }),
      entry("loop", "assembly", { order: 4, refs: ["loop"] }),
    ]);
    expect(order.map((e) => e.id)).toEqual(["p1", "sub", "top", "loop", "cam"]);
  });
});
