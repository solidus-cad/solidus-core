import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assignHues, hueColor, hueHex, PERSON_HUES, whoWorksOnWhat, type ProjectDocument, type Reservations, type Version } from "../src/engine/index.ts";

const doc = (id: string, name = id): ProjectDocument => ({ id, path: `parts/${name}.vpart`, kind: "part", name, addedAt: "2026-12-01T00:00:00Z", addedBy: "alice" });
const res = (...list: { docId: string; by: string; message?: string; since: string }[]): Reservations => ({ format: 1, list: list.map((r) => ({ message: "", ...r })) });

describe("who works on what: colors", () => {
  it("stable per person, whatever the order, and distinct within the project", () => {
    const a = assignHues(["alice", "bob", "carol", "dave"]);
    const b = assignHues(["dave", "carol", "bob", "alice", "bob"]);
    expect([...a].sort()).toEqual([...b].sort());
    expect(new Set(a.values()).size).toBe(4);
    for (const h of a.values()) expect(PERSON_HUES).toContain(h);
  });

  it("twelve people get twelve colors; the thirteenth shares one", () => {
    const names = Array.from({ length: 13 }, (_, i) => `user${i}`);
    const h = assignHues(names);
    expect(new Set(names.slice(0, 12).map((n) => h.get(n))).size).toBe(12);
    expect(h.size).toBe(13);
  });

  it("hex and CSS colors of the same hue; asleep: greyed", () => {
    expect(hueHex(212)).toMatch(/^#[0-9a-f]{6}$/);
    expect(hueHex(0)).toBe("#c62f2f");
    expect(hueColor(212)).toBe("hsl(212 62% 48%)");
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hueHex(28, true).slice(i, i + 2), 16));
    expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThan(60);
  });
});

describe("who works on what: grouping", () => {
  const docs = [doc("d1", "Bride"), doc("d2", "Arbre"), doc("d3", "Socle"), doc("d4", "Capot")];
  const now = "2026-12-20T12:00:00Z";
  const base = { documents: docs, members: ["alice", "bob", "carol"], now, days: 7, me: "bob" };

  it("by member, with message, days and asleep; free documents apart", () => {
    const versions: Version[] = [];
    const w = whoWorksOnWhat({
      ...base,
      versions,
      reservations: res(
        { docId: "d1", by: "alice", message: "refait les perçages", since: "2026-12-18T09:00:00Z" },
        { docId: "d2", by: "alice", since: "2026-12-01T09:00:00Z" },
        { docId: "d3", by: "bob", since: "2026-12-19T09:00:00Z" },
        { docId: "gone", by: "bob", since: "2026-12-19T09:00:00Z" },
      ),
    });
    expect(w.people.map((p) => p.name)).toEqual(["bob", "alice", "carol"]);
    const alice = w.people.find((p) => p.name === "alice")!;
    expect(alice.docs.map((d) => [d.name, d.dormant, d.sinceDays])).toEqual([
      ["Bride", false, 2],
      ["Arbre", true, 19],
    ]);
    expect(alice.docs[0]!.message).toBe("refait les perçages");
    expect([alice.active, alice.dormant]).toEqual([1, 1]);
    expect(w.people[0]!.me).toBe(true);
    expect(w.people.find((p) => p.name === "carol")!.docs).toEqual([]);
    expect(w.free.map((d) => d.id)).toEqual(["d4"]);
    expect(w.byDoc.get("d2")).toMatchObject({ by: "alice", dormant: true });
    expect(w.byDoc.get("d1")!.hue).toBe(alice.hue);
    expect(w.byDoc.has("gone")).toBe(false);
  });

  it("a version of its author wakes the reservation; a holder outside the members is listed", () => {
    const v = { id: "v1", docId: "d2", author: "alice", at: "2026-12-19T00:00:00Z" } as Version;
    const w = whoWorksOnWhat({ ...base, versions: [v], reservations: res({ docId: "d2", by: "alice", since: "2026-12-01T09:00:00Z" }, { docId: "d4", by: "zoe", since: now }) });
    expect(w.byDoc.get("d2")!.dormant).toBe(false);
    expect(w.people.map((p) => p.name)).toContain("zoe");
    // Same hues as the project's people, holders included.
    expect(w.people.find((p) => p.name === "zoe")!.hue).toBe(assignHues(["alice", "bob", "carol", "zoe"]).get("zoe"));
  });
});

describe("who works on what: texts", () => {
  it("every who.* key in the 13 language packs, placeholders kept", () => {
    const src = readFileSync(path.join(import.meta.dirname, "../src/ui/texts.ts"), "utf8");
    const keys = [...src.matchAll(/^\s+"((?:who\.|ribbon\.who)[\w.]*)":/gm)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(10);
    const dir = path.join(import.meta.dirname, "../src/locales");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const pack = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Record<string, string>;
      for (const k of keys) expect(pack[k], `${f} ${k}`).toBeTruthy();
      expect(pack["who.hover"], f).toContain("{user}");
      expect(pack["who.since"], f).toContain("{days}");
      expect(pack["who.count"], f).toContain("{n}");
    }
  });
});
