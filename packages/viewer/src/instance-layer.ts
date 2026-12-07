import * as THREE from "three";

/**
 * Rigid copies of one small mesh moved frame by frame by a module (links of a cable chain…): one InstancedMesh,
 * world coordinates, matrices rewritten in place without rebuilding the geometry.
 */
export interface InstanceSpec {
  /** Mesh of one copy (x, y, z per vertex, triangles). */
  positions: Float32Array;
  indices: Uint32Array;
  /** Pairs of vertex indices drawn as edges (optional). */
  edges?: Uint32Array;
  color: number;
  /** 16 numbers (column-major) per copy; the number of copies is fixed by this first set. */
  matrices: Float32Array;
}

export function buildInstances(s: InstanceSpec): THREE.Group {
  const g = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(s.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(s.indices, 1));
  geo.computeVertexNormals();
  const count = Math.floor(s.matrices.length / 16);
  const mat = new THREE.MeshStandardMaterial({ color: s.color, metalness: 0.1, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.userData.instances = true;
  mesh.frustumCulled = false; // the bounds change on every move
  mesh.raycast = () => {};
  g.add(mesh);
  if (s.edges?.length) {
    const lg = new THREE.InstancedBufferGeometry();
    lg.setAttribute("position", geo.getAttribute("position"));
    lg.setIndex(new THREE.BufferAttribute(s.edges, 1));
    lg.setAttribute("instanceMatrix", mesh.instanceMatrix);
    const lm = new THREE.LineBasicMaterial({ color: 0x1d2430, transparent: true, opacity: 0.5 });
    // Enables the shader instancing block (normally reserved for InstancedMesh), as in the assembly batches.
    lm.defines = { USE_INSTANCING: "" };
    const lines = new THREE.LineSegments(lg, lm);
    lines.frustumCulled = false;
    lines.raycast = () => {};
    g.add(lines);
  }
  moveInstances(g, s.matrices);
  return g;
}

/** Writes new matrices (same count as when the layer was set); false if the layer has no instances. */
export function moveInstances(g: THREE.Group, matrices: Float32Array): boolean {
  const mesh = g.children.find((c): c is THREE.InstancedMesh => c.userData.instances === true);
  if (!mesh) return false;
  const count = Math.min(Math.floor(matrices.length / 16), mesh.instanceMatrix.count);
  (mesh.instanceMatrix.array as Float32Array).set(matrices.subarray(0, count * 16));
  mesh.count = count;
  const lines = g.children.find((c): c is THREE.LineSegments => c instanceof THREE.LineSegments);
  if (lines) (lines.geometry as THREE.InstancedBufferGeometry).instanceCount = count;
  mesh.instanceMatrix.needsUpdate = true;
  return true;
}
