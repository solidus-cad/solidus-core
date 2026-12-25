import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import type { MeshPayload } from "@solidus-cad/sdk";
import { AssemblyLayer } from "../src/assembly-layer.ts";
import { LOD_HYSTERESIS, LOD_PIXELS, lodLevel, simplifyMesh } from "../src/lod.ts";

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;

/** UV sphere of radius r (seg × seg/2 quads), one face. */
function sphere(r: number, seg: number): MeshPayload {
  const rows = seg / 2;
  const pos: number[] = [];
  const nor: number[] = [];
  for (let i = 0; i <= rows; i++)
    for (let j = 0; j <= seg; j++) {
      const th = (i / rows) * Math.PI;
      const ph = (j / seg) * 2 * Math.PI;
      const n = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      pos.push(n[0]! * r, n[1]! * r, n[2]! * r);
      nor.push(...n);
    }
  const idx: number[] = [];
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j;
      const b = a + seg + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    indices: new Uint32Array(idx),
    faceGroups: new Int32Array([0, idx.length, 0]),
    edges: new Float32Array([0, 0, 0, r, 0, 0]),
    edgeGroups: new Int32Array([0, 2, 0]),
  } as MeshPayload;
}

describe("levels of detail", () => {
  it("simplifies a fine mesh: fewer triangles, same bounds, unit normals", () => {
    const m = sphere(20, 64);
    const medium = simplifyMesh(m, 24)!;
    const coarse = simplifyMesh(m, 8)!;
    const n = m.indices.length / 3;
    expect(medium.indices.length / 3).toBeLessThan(n * 0.75);
    expect(coarse.indices.length / 3).toBeLessThan(medium.indices.length / 3);
    expect(coarse.indices.length / 3).toBeGreaterThan(20);
    for (let i = 0; i < coarse.positions.length; i++) expect(Math.abs(coarse.positions[i]!)).toBeLessThanOrEqual(20.001);
    for (let i = 0; i < coarse.normals.length; i += 3) expect(Math.hypot(coarse.normals[i]!, coarse.normals[i + 1]!, coarse.normals[i + 2]!)).toBeCloseTo(1, 5);
    for (const k of coarse.indices) expect(k).toBeLessThan(coarse.positions.length / 3);
  });

  it("keeps small meshes as they are", () => {
    expect(simplifyMesh(sphere(20, 12), 8)).toBeNull();
  });

  it("chooses the level from the size on screen, with hysteresis", () => {
    expect(lodLevel(500, 0)).toBe(0);
    expect(lodLevel(LOD_PIXELS[1] - 1, 0)).toBe(1);
    expect(lodLevel(LOD_PIXELS[2] - 1, 1)).toBe(2);
    // Just above the threshold, a coarser part stays coarse until the margin is passed.
    expect(lodLevel(LOD_PIXELS[1] + 1, 1)).toBe(1);
    expect(lodLevel(LOD_PIXELS[1] * LOD_HYSTERESIS + 1, 1)).toBe(0);
    expect(lodLevel(LOD_PIXELS[2] + 1, 2)).toBe(2);
    expect(lodLevel(LOD_PIXELS[2] * LOD_HYSTERESIS + 1, 2)).toBe(1);
  });

  it("assembly layer: the batch draws the coarse geometry when zoomed out, the lone occurrence keeps the fine one", () => {
    const dom = { addEventListener() {}, removeEventListener() {}, style: {}, ownerDocument: { addEventListener() {}, removeEventListener() {} }, getRootNode: () => ({}) } as unknown as HTMLElement;
    const l = new AssemblyLayer(new THREE.Scene(), new THREE.OrthographicCamera(), dom, { enabled: true } as never, () => {}, () => {});
    const m = sphere(20, 64);
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    l.setItems([
      { key: "a", mesh: m, matrix: I, color: "#888888", selected: true },
      { key: "b", mesh: m, matrix: [...I.slice(0, 12), 50, 0, 0, 1], color: "#888888" },
    ]);
    const batch = () => {
      let found: THREE.InstancedMesh | null = null;
      l.root.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) found = o as THREE.InstancedMesh;
      });
      return found! as THREE.InstancedMesh;
    };
    const fine = m.indices.length;
    expect(batch().geometry.getIndex()!.count).toBe(fine);
    l.updateLod(0.5); // 20 px across: coarse
    expect(l.stats().lod).toEqual([0, 0, 1]);
    expect(batch().geometry.getIndex()!.count).toBeLessThan(fine / 4);
    const lone = [...l.solids()].find((s) => s.key === "a")!;
    expect(lone.mesh.geometry.getIndex()!.count).toBe(fine);
    l.updateLod(0); // off: full resolution
    expect(l.stats().lod).toEqual([1, 0, 0]);
    expect(batch().geometry.getIndex()!.count).toBe(fine);
  });
});
