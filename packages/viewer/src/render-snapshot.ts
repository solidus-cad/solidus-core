import * as THREE from "three";
import type { Finish, MeshPayload } from "@solidus-cad/sdk";

/**
 * Scene handed to an offline renderer (path tracing): only the visible bodies, in world coordinates, with plain
 * materials (color, metalness, roughness, opacity), without edges, grid, planes, gizmos, highlights or overlays.
 * The view keeps its own objects: the snapshot is a separate group, its materials and split geometries belong to the
 * caller (`disposeRenderSnapshot`).
 */
export interface RenderSnapshot {
  objects: THREE.Group;
  /** Bounds of the objects (world). */
  bounds: THREE.Box3;
  /** View at the time of the snapshot: orthographic camera, `height` = visible height (world units, mm). */
  view: { position: THREE.Vector3; target: THREE.Vector3; up: THREE.Vector3; height: number; aspect: number };
}

/** A body of the view: shared geometry, mesh payload (face groups), material and own color of its faces. */
export interface RenderSource {
  geometry: THREE.BufferGeometry;
  payload: MeshPayload | null;
  matrixWorld: THREE.Matrix4;
  material: THREE.MeshStandardMaterial;
  finish: Finish | null;
  colors?: readonly (string | null)[];
  opacity?: number;
}

/**
 * Meshes of a body: the faces with their own color are taken out of the body into one mesh per color (same
 * position and normal attributes), rather than laid over it as in the view, which would give two coincident
 * surfaces to the path tracer.
 */
export function renderMeshes(s: RenderSource): THREE.Mesh[] {
  const base = plainMaterial(s.material, s.finish, s.opacity);
  const colors = s.colors;
  const m = s.payload;
  const painted = m && colors && colors.length === m.faceGroups.length / 3 && colors.some((c) => c);
  if (!painted) return [placed(s.geometry, base, s.matrixWorld)];

  const groups = new Map<string, number[]>();
  const g = m.faceGroups;
  for (let k = 0; k < g.length / 3; k++) {
    const key = colors[k] ?? "";
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push(k);
  }
  const out: THREE.Mesh[] = [];
  for (const [color, faces] of groups) {
    const index = new Uint32Array(faces.reduce((n, k) => n + g[k * 3 + 1]!, 0));
    let o = 0;
    for (const k of faces) {
      const tris = m.indices.subarray(g[k * 3]!, g[k * 3]! + g[k * 3 + 1]!);
      index.set(tris, o);
      o += tris.length;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", s.geometry.getAttribute("position"));
    geo.setAttribute("normal", s.geometry.getAttribute("normal"));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.userData.ownedBySnapshot = true;
    let material = base;
    if (color) {
      material = base.clone();
      material.color.set(color);
    }
    out.push(placed(geo, material, s.matrixWorld));
  }
  return out;
}

function placed(geo: THREE.BufferGeometry, material: THREE.Material, matrixWorld: THREE.Matrix4): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, material);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(matrixWorld);
  mesh.matrixWorld.copy(matrixWorld);
  return mesh;
}

/** Plain copy of a view material: no shader patch, no polygon offset, no environment of its own. */
function plainMaterial(src: THREE.MeshStandardMaterial, finish: Finish | null, opacity = 1): THREE.MeshStandardMaterial {
  const op = Math.min(opacity, src.opacity);
  const material = new THREE.MeshStandardMaterial({
    color: src.color.clone(),
    metalness: src.metalness,
    roughness: src.roughness,
    side: THREE.DoubleSide,
    transparent: op < 1,
    opacity: op,
  });
  material.userData.finish = finish;
  return material;
}

/** Releases the materials and the split geometries of a snapshot (the shared geometries stay with the view). */
export function disposeRenderSnapshot(s: RenderSnapshot): void {
  const materials = new Set<THREE.Material>();
  s.objects.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    materials.add(mesh.material as THREE.Material);
    if (mesh.geometry.userData.ownedBySnapshot) mesh.geometry.dispose();
  });
  for (const m of materials) m.dispose();
  s.objects.clear();
}
