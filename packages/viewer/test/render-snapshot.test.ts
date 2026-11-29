import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { MeshPayload } from "@solidus-cad/sdk";
import { disposeRenderSnapshot, renderMeshes } from "../src/render-snapshot.ts";

/** Three faces of one triangle each. */
function payload(): MeshPayload {
  return {
    positions: new Float32Array(9 * 3),
    normals: new Float32Array(9 * 3),
    indices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    faceGroups: Int32Array.from([0, 3, 0, 3, 3, 1, 6, 3, 2]),
    edges: new Float32Array(0),
    edgeGroups: new Int32Array(0),
  } as MeshPayload;
}

function source(colors?: (string | null)[]) {
  const m = payload();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(m.indices, 1));
  const material = new THREE.MeshStandardMaterial({ color: 0x336699, metalness: 1, roughness: 0.3, polygonOffset: true });
  const matrixWorld = new THREE.Matrix4().makeTranslation(10, 0, 0);
  return { geometry, payload: m, matrixWorld, material, finish: "brushed" as const, colors };
}

describe("renderMeshes", () => {
  it("keeps the shared geometry and copies the material without the view tricks", () => {
    const s = source();
    const [mesh, ...rest] = renderMeshes(s);
    expect(rest).toHaveLength(0);
    expect(mesh!.geometry).toBe(s.geometry);
    const mat = mesh!.material as THREE.MeshStandardMaterial;
    expect(mat).not.toBe(s.material);
    expect(mat.polygonOffset).toBe(false);
    expect(mat.metalness).toBe(1);
    expect(mat.roughness).toBeCloseTo(0.3);
    expect(mat.color.getHex()).toBe(0x336699);
    expect(mat.userData.finish).toBe("brushed");
    expect(mesh!.matrixWorld.elements[12]).toBe(10);
  });

  it("splits the painted faces out of the body, one mesh per color, without overlap", () => {
    const meshes = renderMeshes(source([null, "#ff0000", "#ff0000"]));
    expect(meshes).toHaveLength(2);
    const counts = meshes.map((m) => m.geometry.getIndex()!.count).sort();
    expect(counts).toEqual([3, 6]);
    const red = meshes.find((m) => m.geometry.getIndex()!.count === 6)!;
    expect((red.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("ff0000");
    expect((red.material as THREE.MeshStandardMaterial).metalness).toBe(1);
    const all = meshes.flatMap((m) => [...m.geometry.getIndex()!.array]).sort();
    expect(all).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("carries the occurrence opacity", () => {
    const mat = renderMeshes({ ...source(), opacity: 0.4 })[0]!.material as THREE.MeshStandardMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.4);
  });

  it("disposes only what the snapshot owns", () => {
    const s = source([null, "#00ff00", null]);
    const objects = new THREE.Group();
    objects.add(...renderMeshes(s), ...renderMeshes(source()));
    let disposed = 0;
    s.geometry.addEventListener("dispose", () => disposed++);
    disposeRenderSnapshot({ objects, bounds: new THREE.Box3(), view: { position: new THREE.Vector3(), target: new THREE.Vector3(), up: new THREE.Vector3(0, 0, 1), height: 1, aspect: 1 } });
    expect(disposed).toBe(0);
    expect(objects.children).toHaveLength(0);
  });
});
