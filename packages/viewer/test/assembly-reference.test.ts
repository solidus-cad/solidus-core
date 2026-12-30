import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import type { MeshPayload } from "@solidus-cad/sdk";
import { AssemblyLayer, preferredHit, REFERENCE_OPACITY, type AsmItem } from "../src/assembly-layer.ts";

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;

/** Triangle in the plane z = `z` covering (0..10, 0..10). */
const tri = (z: number): MeshPayload =>
  ({
    positions: new Float32Array([0, 0, z, 10, 0, z, 0, 10, z]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceGroups: new Int32Array([0, 3, 0]),
    edges: new Float32Array([0, 0, z, 10, 0, z]),
    edgeGroups: new Int32Array([0, 2, 0]),
  }) as MeshPayload;

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Part "p" at z = 0 behind a skeleton body "s" at z = 5, seen from +Z. */
function layer(reference: AsmItem["reference"]): AssemblyLayer {
  const dom = { addEventListener() {}, removeEventListener() {}, style: {}, ownerDocument: { addEventListener() {}, removeEventListener() {} }, getRootNode: () => ({}) } as unknown as HTMLElement;
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  cam.position.set(2, 2, 100);
  cam.updateMatrixWorld();
  const l = new AssemblyLayer(new THREE.Scene(), cam, dom, { enabled: true } as never, () => {}, () => {});
  l.setItems([
    { key: "p", mesh: tri(0), matrix: I, color: "#8fa8c8" },
    { key: "s", mesh: tri(5), matrix: I, color: "#9aa5b4", ...(reference ? { reference } : {}) },
  ]);
  l.root.updateMatrixWorld(true);
  return l;
}

const material = (l: AssemblyLayer, key: string) => (l.snapTargets().find((t) => t.key === key)!.mesh.material as THREE.MeshStandardMaterial);

describe("reference bodies of the assembly (skeleton)", () => {
  it("an ordinary body in front is picked first", () => {
    expect(layer(undefined).pick(new THREE.Vector2(0, 0))?.key).toBe("s");
  });

  it("ghost: translucent, clicks go through to the part behind, flagged as a constraint target", () => {
    const l = layer("ghost");
    expect(l.pick(new THREE.Vector2(0, 0))?.key).toBe("p");
    const m = material(l, "s");
    expect(m.opacity).toBeCloseTo(REFERENCE_OPACITY);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    const targets = l.snapTargets();
    expect(targets.find((t) => t.key === "s")?.reference).toBe(true);
    expect(targets.find((t) => t.key === "p")?.reference).toBe(false);
  });

  it("not capped by a section nor rendered offline", () => {
    const l = layer("ghost");
    expect(l.solids().map((s) => s.key)).toEqual(["p"]);
    expect(l.renderSources()).toHaveLength(1);
  });

  it("wire: faces invisible, its edges kept in the shaded display (edges of the parts hidden)", () => {
    const l = layer("wire");
    expect(material(l, "s").opacity).toBe(0);
    expect(l.pick(new THREE.Vector2(0, 0))?.key).toBe("p");
    const edges: THREE.Object3D[] = [];
    const restore = l.displayPass("shaded");
    l.root.traverseVisible((o) => void (o.userData.edges && edges.push(o)));
    restore();
    expect(edges.map((e) => e.parent?.userData.asmKey)).toEqual(["s"]);
  });

  it("back to an ordinary occurrence: opaque and pickable again", () => {
    const l = layer("ghost");
    l.setItems([
      { key: "p", mesh: tri(0), matrix: I, color: "#8fa8c8" },
      { key: "s", mesh: tri(5), matrix: I, color: "#9aa5b4" },
    ]);
    expect(material(l, "s").opacity).toBe(1);
    expect(l.pick(new THREE.Vector2(0, 0))?.key).toBe("s");
  });
});

describe("constraint element under a translucent skeleton (preferredHit)", () => {
  const hits = [{ key: "s", ref: true }, { key: "p", ref: false }];
  const isRef = (h: { ref: boolean }) => h.ref;

  it("the part behind comes first", () => {
    expect(preferredHit(hits, isRef)?.key).toBe("p");
  });

  it("Alt held: the skeleton comes first, even behind a part", () => {
    expect(preferredHit(hits, isRef, true)?.key).toBe("s");
    expect(preferredHit([...hits].reverse(), isRef, true)?.key).toBe("s");
  });

  it("only one kind under the pointer: the nearest one", () => {
    expect(preferredHit([{ key: "p", ref: false }], isRef, true)?.key).toBe("p");
    expect(preferredHit([{ key: "s", ref: true }], isRef)?.key).toBe("s");
    expect(preferredHit([], isRef)).toBeUndefined();
  });
});
