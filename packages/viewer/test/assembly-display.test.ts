import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import type { MeshPayload } from "@solidus-cad/sdk";
import { AssemblyLayer } from "../src/assembly-layer.ts";

// As the view does (viewer.ts): the layer builds a BVH per part geometry.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;

/** Report of 2026-12-22: the wireframe mode had no effect in an assembly (the occurrences stayed shaded). */
const tri = (): MeshPayload =>
  ({
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceGroups: new Int32Array([0, 3, 0]),
    edges: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeGroups: new Int32Array([0, 2, 0]),
  }) as MeshPayload;

function layer(): AssemblyLayer {
  const dom = { addEventListener() {}, removeEventListener() {}, style: {}, ownerDocument: { addEventListener() {}, removeEventListener() {} }, getRootNode: () => ({}) } as unknown as HTMLElement;
  const cam = new THREE.OrthographicCamera();
  const l = new AssemblyLayer(new THREE.Scene(), cam, dom, { enabled: true } as never, () => {}, () => {});
  const m = tri();
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  l.setItems([
    { key: "a", mesh: m, matrix: I, color: "#8fa8c8", selected: true },
    { key: "b", mesh: m, matrix: [...I.slice(0, 12), 20, 0, 0, 1], color: "#8fa8c8", selected: false },
    { key: "c", mesh: m, matrix: [...I.slice(0, 12), 40, 0, 0, 1], color: "#8fa8c8", selected: false },
  ]);
  return l;
}

const visible = (l: AssemblyLayer, pick: (o: THREE.Object3D) => boolean) => {
  const out: THREE.Object3D[] = [];
  l.root.traverseVisible((o) => pick(o) && out.push(o));
  return out;
};
const isFace = (o: THREE.Object3D) => !!(o as THREE.Mesh).isMesh;
const isEdge = (o: THREE.Object3D) => !!o.userData.edges;

describe("display mode of the assembly occurrences", () => {
  it("wireframe: edges only, seen through, the selection in its color; put back after the render", () => {
    const l = layer();
    const faces = visible(l, isFace).length;
    const edges = visible(l, isEdge);
    expect(faces).toBeGreaterThan(0);
    expect(edges.length).toBeGreaterThan(0);
    const restore = l.displayPass("wireframe");
    expect(visible(l, isFace)).toHaveLength(0);
    const shown = visible(l, isEdge);
    expect(shown.length).toBe(edges.length);
    for (const e of shown) expect(((e as THREE.LineSegments).material as THREE.LineBasicMaterial).depthTest).toBe(false);
    restore();
    expect(visible(l, isFace).length).toBe(faces);
    for (const e of visible(l, isEdge)) expect(((e as THREE.LineSegments).material as THREE.LineBasicMaterial).depthTest).toBe(true);
  });

  it("shaded: faces without edges; shaded with edges unchanged", () => {
    const l = layer();
    const faces = visible(l, isFace).length;
    const restore = l.displayPass("shaded");
    expect(visible(l, isEdge)).toHaveLength(0);
    expect(visible(l, isFace).length).toBe(faces);
    restore();
    expect(visible(l, isEdge).length).toBeGreaterThan(0);
    const none = l.displayPass("shadedEdges");
    expect(visible(l, isFace).length).toBe(faces);
    none();
  });
});
