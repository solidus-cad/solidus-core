import { describe, expect, it } from "vitest";
import { AutoSaver, autosaveKey, hhmm, parseMinutes, statusOf, type AutosaveDoc, type AutosaveEntry, type AutosaveHost } from "../src/docfiles/autosave.ts";
import { memoryStorage } from "../src/docfiles/recovery.ts";

function fakeHost(docs: AutosaveDoc[]) {
  const content = new Map(docs.map((d) => [d.id, `${d.id}-v1`]));
  const encoded: string[] = [];
  let failing: string | null = null;
  const host: AutosaveHost = {
    list: () => docs,
    signature: (id) => content.get(id)!,
    encode: (id) => {
      if (id === failing) throw new Error("disk full");
      encoded.push(id);
      return new TextEncoder().encode(content.get(id)!);
    },
  };
  return { host, content, encoded, docs, fail: (id: string | null) => void (failing = id) };
}

const doc = (id: string, o: Partial<AutosaveDoc> = {}): AutosaveDoc => ({ id, kind: "part", name: id, path: `/p/${id}.vpart`, dirty: true, ...o });

describe("autosave", () => {
  it("copies modified documents only, again only when their content changed", async () => {
    const store = memoryStorage();
    const f = fakeHost([doc("a"), doc("b", { dirty: false })]);
    let now = 1000;
    const s = new AutoSaver(store, f.host, () => now);
    expect((await s.save()).saved).toEqual(["a"]);
    const e = await s.latest("/p/a.vpart");
    expect(e).toMatchObject({ path: "/p/a.vpart", kind: "part", name: "a", at: 1000 });
    expect(new TextDecoder().decode(e!.data)).toBe("a-v1");
    expect(store.map.has(autosaveKey("/p/b.vpart"))).toBe(false);

    now = 2000;
    expect((await s.save()).saved).toEqual([]);
    expect(f.encoded).toEqual(["a"]);
    f.content.set("a", "a-v2");
    expect((await s.save()).saved).toEqual(["a"]);
    expect((await s.latest("/p/a.vpart"))!.at).toBe(2000);
    expect(s.savedAt("a", "a-v2")).toBe(2000);
    expect(s.savedAt("a", "a-v3")).toBeUndefined();
  });

  it("removes the copy once the file is saved, the document closed or saved elsewhere", async () => {
    const store = memoryStorage();
    const f = fakeHost([doc("a"), doc("b"), doc("c")]);
    const s = new AutoSaver(store, f.host);
    await s.save();
    expect(store.map.size).toBe(3);
    await s.saved("/p/a.vpart");
    f.docs[0] = doc("a", { dirty: false });
    expect(await s.latest("/p/a.vpart")).toBeUndefined();
    // b closed, c saved as another file.
    f.docs.splice(1, 1);
    f.docs[1] = doc("c", { path: "/q/c.vpart" });
    await s.tidy();
    expect([...store.map.keys()]).toEqual([]);
    // Not modified any more (saved by another means): removed as well.
    f.docs[1] = doc("c", { path: "/q/c.vpart" });
    await s.save();
    f.docs[1] = doc("c", { path: "/q/c.vpart", dirty: false });
    await s.tidy();
    expect(store.map.size).toBe(0);
  });

  it("reports a failing document without stopping the others, and keeps a copy left by an earlier session", async () => {
    const store = memoryStorage();
    const old: AutosaveEntry = { path: "/p/z.vpart", kind: "part", name: "z", at: 5, data: new Uint8Array([1]) };
    await store.set(autosaveKey("/p/z.vpart"), old);
    const f = fakeHost([doc("a"), doc("b")]);
    f.fail("a");
    const s = new AutoSaver(store, f.host);
    const r = await s.save();
    expect(r.saved).toEqual(["b"]);
    expect(r.failed).toEqual([{ id: "a", error: "disk full" }]);
    await s.tidy();
    expect((await s.latest("/p/z.vpart"))!.at).toBe(5);
    await s.forget("/p/z.vpart");
    expect(await s.latest("/p/z.vpart")).toBeUndefined();
  });

  it("runs one save at a time", async () => {
    const store = memoryStorage();
    const f = fakeHost([doc("a")]);
    const s = new AutoSaver(store, f.host);
    const [r1, r2] = await Promise.all([s.save(), s.save()]);
    expect(r1.saved).toEqual(["a"]);
    expect(r2.saved).toEqual([]);
  });

  it("reads the interval preference", () => {
    expect(parseMinutes(null)).toBe(5);
    expect(parseMinutes("")).toBe(5);
    expect(parseMinutes("0")).toBe(0);
    expect(parseMinutes("10")).toBe(10);
    expect(parseMinutes("0.05")).toBe(0.05);
    expect(parseMinutes("-3")).toBe(5);
    expect(parseMinutes("abc")).toBe(5);
    expect(parseMinutes("99999")).toBe(1440);
  });

  it("status of the active document", () => {
    const base = { dirty: true, hasFile: true, enabled: true, saving: false };
    expect(statusOf({ ...base, dirty: false })).toEqual({ kind: "none" });
    expect(statusOf({ ...base, hasFile: false })).toEqual({ kind: "modified" });
    expect(statusOf({ ...base, enabled: false, savedAt: 3 })).toEqual({ kind: "modified" });
    expect(statusOf(base)).toEqual({ kind: "modified" });
    expect(statusOf({ ...base, saving: true })).toEqual({ kind: "saving" });
    expect(statusOf({ ...base, error: "x", savedAt: 3 })).toEqual({ kind: "error", error: "x" });
    expect(statusOf({ ...base, savedAt: 3 })).toEqual({ kind: "saved", at: 3 });
    expect(hhmm(new Date(2026, 0, 1, 9, 5).getTime())).toBe("09:05");
  });
});
