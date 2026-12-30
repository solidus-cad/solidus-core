import { describe, expect, it } from "vitest";
import {
  addDocument,
  buildProjectGraph,
  createBranch,
  dependenciesOf,
  docNodeId,
  emptyReservations,
  findCycles,
  ifaceNodeId,
  impactOf,
  layoutGraph,
  newProject,
  newRefs,
  newVersion,
  publishVersion,
  reserve,
  setBranchStatus,
  snapshotFile,
  wouldCreateCycle,
  type Actor,
  type DocFiles,
  type DocRefs,
  type GraphDocNode,
  type GraphIfaceNode,
  type Project,
  type Version,
} from "../src/engine/index.ts";

const alice: Actor = { user: "Alice", now: "2026-12-25T10:00:00.000Z" };
const bob: Actor = { user: "Bob", now: "2026-12-25T11:00:00.000Z" };

/**
 * Robot project: a skeleton publishing two interfaces, a flange deriving one of them, a shaft, an assembly placing the
 * skeleton, two flanges (one frozen on v1) and the shaft, with a constraint on a skeleton interface; a drawing of the
 * flange; a CAM program of the shaft.
 */
function robot() {
  let p: Project = newProject("prj", "Robot", alice);
  const docs = [
    { id: "sk", path: "parts/Squelette.vpart", kind: "part", name: "Squelette" },
    { id: "fl", path: "parts/Bride.vpart", kind: "part", name: "Bride" },
    { id: "sh", path: "parts/Arbre.vpart", kind: "part", name: "Arbre" },
    { id: "asm", path: "Robot.vasm", kind: "assembly", name: "Robot" },
    { id: "drw", path: "drawings/Bride.vdrw", kind: "drawing", name: "Bride (plan)" },
    { id: "cam", path: "cam/Arbre.vcam", kind: "cam", name: "Arbre (FAO)" },
  ];
  for (const d of docs) p = addDocument(p, d, alice);
  const files: Record<string, DocFiles> = {
    sk: {
      "document.json": {
        format: "cad.part",
        id: "sk",
        features: [],
        interfaces: [
          { id: "i-joint", name: "Plan de joint", kind: "plane", ref: {} },
          { id: "i-axe", name: "Axe moteur", kind: "axis", ref: {} },
        ],
      },
    },
    // The flange file keeps its old application id: the derive source names the skeleton by its file id.
    fl: { "document.json": { format: "cad.part", id: "app-fl", features: [{ id: "d1", type: "derive", derive: { source: "sk", ifaces: ["i-joint"], version: "latest" } }] } },
    sh: { "document.json": { format: "cad.part", id: "sh", features: [] } },
    asm: {
      "assembly.json": {
        format: "cad.assembly",
        id: "asm",
        components: [
          { id: "c1", partId: "sk", name: "Squelette <1>" },
          { id: "c2", partId: "app-fl", name: "Bride <1>" },
          { id: "c3", partId: "fl-v", name: "Bride <2>" },
          { id: "c4", partId: "sh", name: "Arbre <1>" },
        ],
        mates: [
          { id: "m1", type: "coincident", a: { component: "c1", iface: "i-joint" }, b: { component: "c2" } },
          { id: "m2", type: "concentric", a: { component: "c1", iface: "i-axe" }, b: { component: "c4" } },
          { id: "m3", type: "concentric", a: { component: "c1", iface: "i-axe" }, b: { component: "c3" } },
        ],
      },
      "references.json": {
        format: "cad.references",
        references: [
          { id: "sk", kind: "part", name: "Squelette", path: "parts/Squelette.vpart" },
          { id: "app-fl", kind: "part", name: "Bride", path: "parts/Bride.vpart" },
          { id: "fl-v", kind: "part", name: "Bride", path: "" },
          { id: "sh", kind: "part", name: "Arbre", path: "parts/Arbre.vpart" },
        ],
      },
    },
    drw: { "drawing.json": { format: "cad.drawing", id: "drw" }, "references.json": { format: "cad.references", references: [{ id: "app-fl", kind: "part", name: "Bride", path: "../parts/Bride.vpart" }] } },
    cam: { "cam.json": { format: "cad.cam", id: "cam", partId: "sh", machineId: "nowhere" } },
  };
  return { p, files };
}

async function versionsOf(docId: string, n: number, refs: DocRefs, store: Record<string, Version>): Promise<DocRefs> {
  for (let i = 0; i < n; i++) {
    const head = refs.branches.main?.head;
    const v = await newVersion({ docId, content: `${docId}${i}`.padEnd(64, "0"), parents: head ? [head] : [], author: "Alice", message: `v${i + 1}`, at: alice.now, branch: "main", ext: ".vpart" });
    store[v.id] = v;
    refs = publishVersion(refs, v);
  }
  return refs;
}

describe("project graph", () => {
  it("documents, interfaces and typed edges", () => {
    const { p, files } = robot();
    const g = buildProjectGraph({ project: p, files });
    expect(g.nodes.filter((n) => n.type === "document")).toHaveLength(6);
    expect((g.nodes.filter((n) => n.type === "interface") as GraphIfaceNode[]).map((n) => [n.name, n.kind, !!n.missing])).toEqual([
      ["Plan de joint", "plane", false],
      ["Axe moteur", "axis", false],
    ]);
    const e = (from: string, to: string) => g.edges.filter((x) => x.from === from && x.to === to).map((x) => `${x.kind}×${x.count}`);
    const sk = docNodeId("sk");
    const joint = ifaceNodeId("sk", "i-joint");
    const axe = ifaceNodeId("sk", "i-axe");
    expect(e(joint, sk)).toEqual(["interface×1"]);
    expect(e(docNodeId("fl"), joint)).toEqual(["derive×1"]);
    expect(e(docNodeId("asm"), sk)).toEqual(["occurrence×1"]);
    // Bride <2> has no resolvable path but its id is unknown: only Bride <1> counts.
    expect(e(docNodeId("asm"), docNodeId("fl"))).toEqual(["occurrence×1"]);
    expect(e(docNodeId("asm"), joint)).toEqual(["mate×1"]);
    expect(e(docNodeId("asm"), axe)).toEqual(["mate×2"]);
    expect(e(docNodeId("drw"), docNodeId("fl"))).toEqual(["drawing×1"]);
    expect(e(docNodeId("cam"), docNodeId("sh"))).toEqual(["cam×1"]);
    expect(findCycles(g)).toEqual([]);
    // Follow-up fields (tasks, comments, progress) are left for a later lot.
    expect(g.nodes.every((n) => n.progress === undefined && n.openTasks === undefined && n.comments === undefined)).toBe(true);
  });

  it("impact, dependencies and cycles", () => {
    const { p, files } = robot();
    const g = buildProjectGraph({ project: p, files });
    const joint = ifaceNodeId("sk", "i-joint");
    // A change of the joint plane reaches the flange, its drawing and the assembly; not the shaft nor its program.
    expect(impactOf(g, joint).sort()).toEqual([docNodeId("asm"), docNodeId("drw"), docNodeId("fl")].sort());
    expect(impactOf(g, docNodeId("sk")).sort()).toEqual([docNodeId("asm"), docNodeId("drw"), docNodeId("fl"), joint, ifaceNodeId("sk", "i-axe")].sort());
    expect(impactOf(g, docNodeId("sh")).sort()).toEqual([docNodeId("asm"), docNodeId("cam")].sort());
    expect(impactOf(g, docNodeId("asm"))).toEqual([]);
    // Nearest first.
    expect(impactOf(g, joint)[0]).not.toBe(docNodeId("drw"));
    expect(dependenciesOf(g, docNodeId("drw"))).toEqual([docNodeId("fl"), joint, docNodeId("sk")]);
    // Inserting the assembly into the skeleton (or the skeleton deriving from the flange) would loop.
    expect(wouldCreateCycle(g, docNodeId("sk"), docNodeId("asm"))).toBe(true);
    expect(wouldCreateCycle(g, docNodeId("sk"), docNodeId("fl"))).toBe(true);
    expect(wouldCreateCycle(g, docNodeId("asm"), docNodeId("asm"))).toBe(true);
    expect(wouldCreateCycle(g, docNodeId("sh"), docNodeId("sk"))).toBe(false);
    expect(wouldCreateCycle(g, docNodeId("asm"), docNodeId("cam"))).toBe(false);
    // A hand-made cycle is found.
    const looped = { ...g, edges: [...g.edges, { from: docNodeId("sk"), to: docNodeId("fl"), kind: "derive" as const, count: 1 }] };
    expect(findCycles(looped).length).toBeGreaterThan(0);
    expect(() => layoutGraph(looped, "deps")).not.toThrow();
  });

  it("missing interface, frozen occurrence with an update, branch copy", async () => {
    const { p, files } = robot();
    const store: Record<string, Version> = {};
    const refs: Record<string, DocRefs> = {};
    for (const id of ["sk", "fl", "sh", "asm"]) refs[id] = newRefs(id, alice);
    refs.fl = await versionsOf("fl", 2, refs.fl!, store);
    const v1 = Object.values(store).find((v) => v.docId === "fl" && v.message === "v1")!;
    refs.sh = createBranch(refs.sh!, "fork/bob/leger", bob, { fork: true });
    const asm = files.asm!["references.json"] as { references: { id: string; path: string }[] };
    asm.references[2]!.path = snapshotFile("fl", v1.id, ".vpart");
    asm.references[3]!.path = ".cadycam/work/sh/fork/bob/leger.vpart";
    (files.fl!["document.json"] as { features: { derive: { ifaces: string[] } }[] }).features[0]!.derive.ifaces.push("i-gone");
    const g = buildProjectGraph({ project: p, files, refs, versions: store, now: alice.now });
    const occ = g.edges.filter((e) => e.kind === "occurrence" && e.to === docNodeId("fl"));
    expect(occ.map((e) => [e.frozen ? "frozen" : "follow", !!e.updateAvailable])).toEqual([
      ["follow", false],
      ["frozen", true],
    ]);
    expect(g.edges.find((e) => e.kind === "occurrence" && e.to === docNodeId("sh"))?.branch).toBe("fork/bob/leger");
    const asmNode = g.nodes.find((n) => n.id === docNodeId("asm")) as GraphDocNode;
    expect(asmNode.updates).toBe(1);
    const gone = g.nodes.find((n) => n.id === ifaceNodeId("sk", "i-gone")) as GraphIfaceNode;
    expect(gone.missing).toBe(true);
    expect(impactOf(g, gone.id)).toContain(docNodeId("fl"));
  });

  it("state of the nodes: to do, in progress, to review, done", async () => {
    const { p, files } = robot();
    const store: Record<string, Version> = {};
    const refs: Record<string, DocRefs> = {};
    for (const d of p.documents) refs[d.id] = newRefs(d.id, alice);
    refs.fl = await versionsOf("fl", 1, refs.fl!, store);
    refs.sh = await versionsOf("sh", 1, refs.sh!, store);
    refs.sk = await versionsOf("sk", 1, refs.sk!, store);
    refs.sh = setBranchStatus(createBranch(refs.sh, "fork/bob/x", bob, { fork: true }), "fork/bob/x", "proposed");
    const res = reserve(emptyReservations(), { docId: "fl", message: "allègement" }, alice, { versions: Object.values(store), days: 7 });
    const g = buildProjectGraph({ project: p, files, refs, versions: store, reservations: res, now: alice.now });
    const node = (id: string) => g.nodes.find((n) => n.id === docNodeId(id)) as GraphDocNode;
    expect([node("fl").state, node("fl").holder, node("fl").versions]).toEqual(["progress", "Alice", 1]);
    expect([node("sh").state, node("sh").branches]).toEqual(["review", ["fork/bob/x"]]);
    expect(node("sk").state).toBe("done");
    expect(node("asm").state).toBe("todo");
    expect(node("asm").head).toBeNull();
    // A document whose file could not be read stays a node.
    const g2 = buildProjectGraph({ project: p, files: { ...files, cam: undefined } });
    expect((g2.nodes.find((n) => n.id === docNodeId("cam")) as GraphDocNode).unreadable).toBe(true);
  });

  it("layouts: product tree and dependencies", () => {
    const { p, files } = robot();
    const g = buildProjectGraph({ project: p, files });
    const tree = layoutGraph(g, "tree");
    expect(tree.pos[docNodeId("asm")]!.layer).toBe(0);
    expect(tree.pos[docNodeId("fl")]!.layer).toBe(1);
    expect(tree.pos[ifaceNodeId("sk", "i-joint")]!.layer).toBe(2);
    expect(tree.pos[docNodeId("drw")]!.layer).toBe(1);
    const deps = layoutGraph(g, "deps");
    expect(deps.pos[docNodeId("sk")]!.layer).toBe(0);
    expect(deps.pos[ifaceNodeId("sk", "i-joint")]!.layer).toBe(1);
    expect(deps.pos[docNodeId("fl")]!.layer).toBe(2);
    expect(deps.pos[docNodeId("asm")]!.layer).toBe(3);
    expect(deps.pos[docNodeId("drw")]!.layer).toBe(3);
    // Rows are distinct within a layer.
    for (const l of [tree, deps]) {
      const seen = new Set(Object.values(l.pos).map((x) => `${x.layer}:${x.row}`));
      expect(seen.size).toBe(g.nodes.length);
    }
  });
});
