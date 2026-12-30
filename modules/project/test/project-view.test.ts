import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { GraphEdge, GraphNode, ProjectGraph } from "../src/engine/index.ts";
import { availableSubviews, clampZoom, effectiveSubview, fitView, foldGraph, parseRecent, projectTabVisible, RECENT_MAX, SUBVIEWS, withRecent, zoomAt, ZOOM_MAX, ZOOM_MIN } from "../src/ui/view-logic.ts";

const none = { open: false, recent: 0, onlineMine: 0, invitations: 0, resumable: false };

describe("Project ribbon tab: visibility", () => {
  it("hidden for someone without any project", () => {
    expect(projectTabVisible(none)).toBe(false);
  });
  it("shown with an open project, a project of this computer, an online project, an invitation or a project to resume", () => {
    expect(projectTabVisible({ ...none, open: true })).toBe(true);
    expect(projectTabVisible({ ...none, recent: 1 })).toBe(true);
    expect(projectTabVisible({ ...none, onlineMine: 2 })).toBe(true);
    expect(projectTabVisible({ ...none, invitations: 1 })).toBe(true);
    expect(projectTabVisible({ ...none, resumable: true })).toBe(true);
  });
});

describe("Project ribbon tab: sub-views", () => {
  it("without a project: My projects only", () => {
    expect(availableSubviews({ open: false, canModerate: true })).toEqual(["projects"]);
  });
  it("with a project: every sub-view, Moderation only for who may moderate", () => {
    expect(availableSubviews({ open: true, canModerate: false })).toEqual(SUBVIEWS.filter((s) => s !== "moderation"));
    expect(availableSubviews({ open: true, canModerate: true })).toEqual([...SUBVIEWS]);
  });
  it("a sub-view not offered falls back to the architecture (project open) or My projects", () => {
    expect(effectiveSubview("tasks", { open: true, canModerate: false })).toBe("tasks");
    expect(effectiveSubview("moderation", { open: true, canModerate: false })).toBe("architecture");
    expect(effectiveSubview("discussion", { open: false, canModerate: false })).toBe("projects");
    expect(effectiveSubview("projects", { open: true, canModerate: false })).toBe("projects");
  });
});

describe("projects opened before", () => {
  it("last one first, one entry per folder, at most RECENT_MAX", () => {
    let list = withRecent([], { root: "a", name: "A", at: "1" });
    list = withRecent(list, { root: "b", name: "B", at: "2" });
    list = withRecent(list, { root: "a", name: "A2", at: "3" });
    expect(list.map((p) => `${p.root}:${p.name}`)).toEqual(["a:A2", "b:B"]);
    for (let i = 0; i < 20; i++) list = withRecent(list, { root: `r${i}`, name: "", at: "" });
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0]!.root).toBe("r19");
  });
  it("unreadable storage gives an empty list; bad entries are dropped", () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent("{")).toEqual([]);
    expect(parseRecent('{"root":"x"}')).toEqual([]);
    expect(parseRecent('[{"root":"x","name":"X"},{"name":1},null]')).toEqual([{ root: "x", name: "X", at: "" }]);
  });
});

/** Robot (assembly) places Chassis (sub-assembly, placed twice) and Arbre; Chassis places Bride; Bride publishes an interface; a drawing of Robot. */
function sample(): ProjectGraph {
  const doc = (id: string, kind = "part"): GraphNode =>
    ({ type: "document", id: `doc:${id}`, docId: id, kind, name: id, path: `${id}.v`, state: "todo", reservation: "free", holder: null, head: null, versions: 0, branches: [], updates: 0 }) as unknown as GraphNode;
  const occ = (from: string, to: string): GraphEdge => ({ from: `doc:${from}`, to: `doc:${to}`, kind: "occurrence", count: 1 });
  return {
    nodes: [doc("Robot", "assembly"), doc("Chassis", "assembly"), doc("Bride"), doc("Arbre"), doc("Plan", "drawing"), { type: "interface", id: "iface:Bride:j", docId: "Bride", ifaceId: "j", name: "joint", kind: "plane" } as GraphNode],
    edges: [occ("Robot", "Chassis"), occ("Robot", "Arbre"), occ("Chassis", "Bride"), { from: "iface:Bride:j", to: "doc:Bride", kind: "interface", count: 1 }, { from: "doc:Plan", to: "doc:Robot", kind: "drawing", count: 1 }],
  };
}

describe("architecture: folded sub-assemblies", () => {
  it("nothing folded: the whole graph", () => {
    const f = foldGraph(sample(), new Set());
    expect(f.graph.nodes).toHaveLength(6);
    expect(f.graph.edges).toHaveLength(5);
    expect([...f.foldable].sort()).toEqual(["doc:Chassis", "doc:Robot"]);
  });
  it("a folded sub-assembly hides what it places and their interfaces, with a count", () => {
    const f = foldGraph(sample(), new Set(["doc:Chassis"]));
    expect(f.graph.nodes.map((n) => n.id).sort()).toEqual(["doc:Arbre", "doc:Chassis", "doc:Plan", "doc:Robot"]);
    expect(f.graph.edges.every((e) => e.from !== "iface:Bride:j" && e.to !== "doc:Bride")).toBe(true);
    expect(f.hiddenUnder["doc:Chassis"]).toBe(2);
  });
  it("the folded root keeps the documents outside the product tree (drawings)", () => {
    const f = foldGraph(sample(), new Set(["doc:Robot"]));
    expect(f.graph.nodes.map((n) => n.id).sort()).toEqual(["doc:Plan", "doc:Robot"]);
    expect(f.hiddenUnder["doc:Robot"]).toBe(4);
  });
  it("a part placed under a folded and an unfolded assembly stays", () => {
    const g = sample();
    g.edges.push({ from: "doc:Robot", to: "doc:Bride", kind: "occurrence", count: 1 });
    const f = foldGraph(g, new Set(["doc:Chassis"]));
    expect(f.graph.nodes.some((n) => n.id === "doc:Bride")).toBe(true);
    expect(f.hiddenUnder["doc:Chassis"]).toBeUndefined();
  });
});

describe("architecture: zoom and fit", () => {
  it("zoom kept between bounds, the point under the cursor stays in place", () => {
    expect(clampZoom(10)).toBe(ZOOM_MAX);
    expect(clampZoom(0.01)).toBe(ZOOM_MIN);
    const v = zoomAt({ zoom: 1, pan: { x: 10, y: 20 } }, 2, { x: 110, y: 120 });
    expect(v.zoom).toBe(2);
    // Drawing point under the cursor: (110 - 10) / 1 = 100 before, (110 - pan.x) / 2 after.
    expect((110 - v.pan.x) / 2).toBeCloseTo(100);
    expect((120 - v.pan.y) / 2).toBeCloseTo(100);
  });
  it("fit: never above 1, centred", () => {
    expect(fitView({ w: 400, h: 200 }, { w: 1000, h: 600 }).zoom).toBe(1);
    const v = fitView({ w: 2000, h: 500 }, { w: 1032, h: 600 });
    expect(v.zoom).toBeCloseTo(0.5);
    expect(v.pan.x).toBeCloseTo(16);
  });
});

describe("Project tab texts", () => {
  const src = readFileSync(path.join(import.meta.dirname, "../src/ui/texts.ts"), "utf8");
  const keys = [...src.matchAll(/^\s+"((?:view|ribbon|arch|wikiView|activity)\.[\w.]+)":/gm)].map((m) => m[1]!);
  it("every sub-view has a name, every key in the 13 language packs", () => {
    for (const s of SUBVIEWS) expect(keys).toContain(`view.sub.${s}`);
    const dir = path.join(import.meta.dirname, "../src/locales");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(13);
    for (const f of files) {
      const pack = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Record<string, string>;
      for (const k of keys) expect(pack[k], `${f} ${k}`).toBeTruthy();
      for (const v of ["{docs}", "{requests}", "{tasks}"]) expect(pack["view.stats"], f).toContain(v);
      expect(pack["arch.unfold"], f).toContain("{n}");
    }
  });
});
