import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import type { MeshPayload } from "@solidus-cad/sdk";
import { AssemblyLayer, type AsmItem } from "../src/assembly-layer.ts";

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

/** Part "back" at z = 0 behind part "front" at z = 5 (given extra fields), seen from +Z. */
function layer(front: Partial<AsmItem>): AssemblyLayer {
  const dom = { addEventListener() {}, removeEventListener() {}, style: {}, ownerDocument: { addEventListener() {}, removeEventListener() {} }, getRootNode: () => ({}) } as unknown as HTMLElement;
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  cam.position.set(2, 2, 100);
  cam.updateMatrixWorld();
  const l = new AssemblyLayer(new THREE.Scene(), cam, dom, { enabled: true } as never, () => {}, () => {});
  l.setItems([
    { key: "back", mesh: tri(0), matrix: I, color: "#8fa8c8" },
    { key: "front", mesh: tri(5), matrix: I, color: "#9aa5b4", ...front },
  ]);
  l.root.updateMatrixWorld(true);
  return l;
}

const material = (l: AssemblyLayer, key: string) => l.snapTargets().find((t) => t.key === key)!.mesh.material as THREE.MeshStandardMaterial;

describe("opacity of an occurrence chosen by the user (lot 13)", () => {
  it("transparent material without depth writing, drawn alone (outside the batch of its part)", () => {
    const l = layer({ opacity: 0.4, pickable: true });
    const m = material(l, "front");
    expect(m.opacity).toBeCloseTo(0.4);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    // Drawn alone: its own material is visible; the opaque one, unselected, is drawn by its batch.
    expect(m.visible).toBe(true);
    expect(material(l, "back").visible).toBe(false);
    expect(material(l, "back").transparent).toBe(false);
  });

  it("pickable: the transparent occurrence in front is picked, not the part behind", () => {
    expect(layer({ opacity: 0.4, pickable: true }).pick(new THREE.Vector2(0, 0))?.key).toBe("front");
  });

  it("not pickable (stock of the CAM workbench): clicks go through", () => {
    expect(layer({ opacity: 0.4 }).pick(new THREE.Vector2(0, 0))?.key).toBe("back");
  });

  it("painted faces take the opacity of their occurrence", () => {
    const l = layer({ opacity: 0.4, pickable: true, faceColors: ["#ff0000"] });
    const body = l.snapTargets().find((t) => t.key === "front")!.mesh;
    // The paint layer: the other mesh of the occurrence group (the edges are line segments).
    const paint = body.parent!.children.find((o) => o !== body && (o as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
    expect(paint).toBeDefined();
    const pm = paint!.material as THREE.MeshStandardMaterial;
    expect(pm.opacity).toBeCloseTo(0.4);
    expect(pm.transparent).toBe(true);
  });

  it("see-through view fades it further, then gives its own opacity back", () => {
    const l = layer({ opacity: 0.4, pickable: true });
    l.setSeeThrough(true);
    expect(material(l, "front").opacity).toBeLessThan(0.4);
    l.setSeeThrough(false);
    expect(material(l, "front").opacity).toBeCloseTo(0.4);
  });

  it("offline render (captures, realistic render) keeps the opacity", () => {
    const l = layer({ opacity: 0.4, pickable: true });
    expect(l.renderSources().find((s) => s.payload?.positions[2] === 5)?.opacity).toBeCloseTo(0.4);
  });

  it("back to opaque: depth written again, back in its batch", () => {
    const l = layer({ opacity: 0.4, pickable: true });
    l.setItems([
      { key: "back", mesh: tri(0), matrix: I, color: "#8fa8c8" },
      { key: "front", mesh: tri(5), matrix: I, color: "#9aa5b4" },
    ]);
    const m = material(l, "front");
    expect(m.opacity).toBe(1);
    expect(m.depthWrite).toBe(true);
    expect(m.visible).toBe(false);
  });
});
