import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { MeshPayload } from "@solidus-cad/sdk";
import { GhostLayer } from "../src/ghost-layer.ts";

/** Triangle in the plane z = 0 covering (0..10, 0..10). */
const tri = (): MeshPayload =>
  ({
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceGroups: new Int32Array([0, 3, 0]),
    edges: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeGroups: new Int32Array([0, 2, 0]),
  }) as MeshPayload;

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const ray = () => new THREE.Raycaster(new THREE.Vector3(2, 2, 50), new THREE.Vector3(0, 0, -1));

describe("ghosts of the in-place edit: skeleton bodies", () => {
  it("translucent skeleton: lighter than a part, its face pickable", () => {
    const g = new GhostLayer();
    g.setItems([
      { key: "part", mesh: tri(), matrix: I },
      { key: "skel", mesh: tri(), matrix: I, display: "ghost" },
    ]);
    const [part, skel] = g.group.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh);
    const op = (m: THREE.Mesh) => (m.material as THREE.MeshStandardMaterial).opacity;
    expect(op(skel!)).toBeLessThan(op(part!));
  });

  it("wireframe skeleton: faces not drawn but still under the ray, edges kept", () => {
    const g = new GhostLayer();
    g.setItems([{ key: "skel", mesh: tri(), matrix: I, display: "wire" }]);
    const mesh = g.group.children.find((o): o is THREE.Mesh => o instanceof THREE.Mesh)!;
    expect((mesh.material as THREE.Material).visible).toBe(false);
    expect(g.group.children.some((o) => o instanceof THREE.LineSegments)).toBe(true);
    g.group.updateMatrixWorld(true);
    expect(g.faceAt(ray())?.key).toBe("skel");
  });

  it("display changed on the same mesh: materials follow", () => {
    const g = new GhostLayer();
    const mesh = tri();
    g.setItems([{ key: "skel", mesh, matrix: I, display: "wire" }]);
    g.setItems([{ key: "skel", mesh, matrix: I, display: "ghost" }]);
    const m = g.group.children.find((o): o is THREE.Mesh => o instanceof THREE.Mesh)!;
    expect((m.material as THREE.Material).visible).toBe(true);
  });
});
