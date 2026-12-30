import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { GraphEdge, GraphNode, ProjectGraph } from "../src/engine/index.ts";
import { addHereDenial, cleanDocName, insertCandidates } from "../src/ui/view-logic.ts";
import { PROJECT_KEYS, tt } from "../src/ui/texts.ts";

const free = { banned: false, notMember: false, reservedBy: null, unreadable: false };

describe("Architecture, add here: rights", () => {
  it("allowed to a member on a free assembly (or one taken by themselves: reservedBy is null then)", () => {
    expect(addHereDenial(free)).toBeNull();
  });
  it("refused, with the first reason: barred, public project not joined, unreadable file, someone else's reservation", () => {
    expect(addHereDenial({ ...free, banned: true, notMember: true, reservedBy: "Bob" })).toBe("banned");
    expect(addHereDenial({ ...free, notMember: true, reservedBy: "Bob" })).toBe("notMember");
    expect(addHereDenial({ ...free, unreadable: true, reservedBy: "Bob" })).toBe("unreadable");
    expect(addHereDenial({ ...free, reservedBy: "Bob" })).toBe("reserved");
  });
  it("every denial has its text, the reservation names the assembly and who holds it", () => {
    for (const d of ["banned", "notMember", "unreadable", "reserved"]) expect(PROJECT_KEYS).toContain(`add.denied.${d}`);
    expect(tt("add.denied.reserved")).toContain("{user}");
    expect(tt("add.denied.reserved")).toContain("{name}");
  });
});

describe("Architecture, add here: name", () => {
  it("trimmed, spaces collapsed, at most 80 characters; blank: empty", () => {
    expect(cleanDocName("  Support   moteur \n")).toBe("Support moteur");
    expect(cleanDocName("   ")).toBe("");
    expect(cleanDocName("x".repeat(120))).toHaveLength(80);
  });
});

describe("Architecture, add here: existing documents", () => {
  const doc = (id: string, kind = "part"): GraphNode =>
    ({ type: "document", id: `doc:${id}`, docId: id, kind, name: id, path: `${id}.v`, state: "todo", reservation: "free", holder: null, head: null, versions: 0, branches: [], updates: 0 }) as unknown as GraphNode;
  const occ = (from: string, to: string): GraphEdge => ({ from: `doc:${from}`, to: `doc:${to}`, kind: "occurrence" }) as GraphEdge;
  const g: ProjectGraph = {
    nodes: [doc("Robot", "assembly"), doc("Chassis", "assembly"), doc("Roue", "assembly"), doc("Bride"), doc("Arbre"), doc("Plan", "drawing"), { type: "interface", id: "iface:Bride:j", docId: "Bride", ifaceId: "j", name: "joint", kind: "plane" } as GraphNode],
    edges: [occ("Robot", "Chassis"), occ("Chassis", "Roue"), occ("Roue", "Bride"), { from: "doc:Plan", to: "doc:Robot", kind: "drawing" } as GraphEdge],
  };
  const names = (target: string) => insertCandidates(g, `doc:${target}`).map((n) => n.name);
  it("parts and assemblies sorted by name, without drawings nor interfaces nor the target", () => {
    expect(names("Robot")).toEqual(["Arbre", "Bride", "Chassis", "Roue"]);
  });
  it("never an assembly that already contains the target (no loop)", () => {
    expect(names("Roue")).toEqual(["Arbre", "Bride"]);
    expect(names("Chassis")).toEqual(["Arbre", "Bride", "Roue"]);
  });
});

describe("Architecture, add here: texts", () => {
  const keys = PROJECT_KEYS.filter((k) => k.startsWith("add.") || k.startsWith("arch.add"));
  it("the old « soon » entry is gone, the three entries are there", () => {
    expect(PROJECT_KEYS as string[]).not.toContain("arch.addSoon");
    for (const k of ["arch.addPart", "arch.addAssembly", "arch.addExisting"]) expect(PROJECT_KEYS).toContain(k);
  });
  it("every language pack has every key, with the same placeholders", () => {
    const dir = path.join(import.meta.dirname, "../src/locales");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(13);
    for (const f of files) {
      const pack = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Record<string, string>;
      expect(pack["arch.addSoon"], f).toBeUndefined();
      for (const k of keys) {
        expect(pack[k], `${f} ${k}`).toBeTruthy();
        for (const v of tt(k).match(/\{\w+\}/g) ?? []) expect(pack[k], `${f} ${k}`).toContain(v);
      }
    }
  });
});
