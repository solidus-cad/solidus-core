import { describe, expect, it, vi } from "vitest";
import type { ExternalLink, ExternalRef, PartDocument } from "@solidus-cad/sdk";

/** Context assembly seen by the link functions: one occurrence "nb" (« Voisine <1> »). */
vi.mock("../src/workspace.ts", () => ({
  activeKind: () => "assembly",
  assemblyDoc: (id: string) => (id === "A" ? { id: "A", components: [] } : undefined),
  asmLeaves: () => [{ key: "nb", name: "Voisine <1>", partId: "p2" }],
  meshOf: () => null,
  mul4: () => [],
  occurrenceMatrix: () => null,
  partDoc: () => undefined,
  updatePartDoc: () => undefined,
  ws: {},
}));
vi.mock("../src/store.ts", () => ({ state: { doc: {} }, updateLinked: () => undefined }));
vi.mock("../src/i18n.ts", () => ({ t: (k: string) => k }));
vi.mock("@solidus-cad/viewer", () => ({ edgePoints: () => [], edgeRef: () => ({}), faceRef: () => ({}), matchRef: () => -1, planarFace: () => null }));
vi.mock("../src/assembly/flex.ts", () => ({ invRigid: (m: number[]) => m }));

const { breakLink, linkTitle, partLinks, sketchLinks, suspendLinks } = await import("../src/assembly/external.ts");

const link = (): ExternalLink => ({ asm: "A", path: "nb", target: "me", ref: { kind: "face", p: [0, 0, 0] } as never });
const edge = (id: string): never => ({ id, kind: "line", a: "p1", b: "p2", projected: { kind: "external", ...link(), points: [] } as ExternalRef }) as never;

function doc(): PartDocument {
  return {
    features: [
      { id: "s1", type: "sketch", name: "Esquisse1", params: {}, sketch: { plane: { base: "XY", offset: "0", external: link() }, geometry: [edge("g1"), edge("g2")], constraints: [], dimensions: [] } },
      { id: "e1", type: "extrude", name: "Extrusion1", params: {} },
    ],
  } as unknown as PartDocument;
}

describe("external references of a part designed in context", () => {
  it("lists the sketch plane and the projected edges with their source", () => {
    const l = partLinks(doc());
    expect(l.map((e) => [e.featureId, e.kind, e.geoId, e.sourceName, e.state])).toEqual([
      ["s1", "plane", undefined, "Voisine <1>", "ok"],
      ["s1", "edge", "g1", "Voisine <1>", "ok"],
      ["s1", "edge", "g2", "Voisine <1>", "ok"],
    ]);
  });

  it("freezes one link or all of them, and resumes them", () => {
    const d = doc();
    suspendLinks(d, true, "s1", "g1");
    expect(partLinks(d).map((e) => e.state)).toEqual(["ok", "suspended", "ok"]);
    suspendLinks(d, true);
    expect(partLinks(d).every((e) => e.state === "suspended")).toBe(true);
    expect(linkTitle(d.features[0]!)).toContain("link.suspended");
    suspendLinks(d, false);
    expect(partLinks(d).every((e) => e.state === "ok")).toBe(true);
  });

  it("breaks one link (geometry kept, no longer listed) or the whole sketch", () => {
    const d = doc();
    breakLink(d, "s1", "g2");
    expect(partLinks(d).map((e) => e.geoId ?? "plane")).toEqual(["plane", "g1"]);
    breakLink(d, "s1", "plane");
    expect(d.features[0]!.sketch!.plane.external).toBeUndefined();
    breakLink(d, "s1");
    expect(partLinks(d)).toEqual([]);
    expect(sketchLinks(d.features[0]!)).toEqual([]);
  });
});
