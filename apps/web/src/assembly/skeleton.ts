import type { MeshPayload, PartInterface, SkeletonDisplay } from "@solidus-cad/sdk";
import { hideBodies } from "@solidus-cad/viewer";

/** Neutral color of the bodies of a skeleton (translucent or wire, whatever the color of its part). */
export const SKELETON_COLOR = "#9aa5b4";

/**
 * Body drawn for an occurrence: its mesh for an ordinary part; for a skeleton, its bodies as a reference (translucent
 * or wire, see `AssemblyComponent.skeletonDisplay`), none when hidden or when it only holds sketches.
 * `bodies`: display of some bodies of a translucent skeleton (reserved envelopes): "wire" ones are drawn as edges only
 * (`wire`, not picked), "hidden" ones not at all; the others follow the skeleton.
 */
export function skeletonBody(
  l: { skeleton: boolean; skeletonDisplay?: SkeletonDisplay },
  mesh: MeshPayload | null,
  bodies?: ReadonlyMap<string, SkeletonDisplay>,
): { mesh: MeshPayload | null; reference?: "ghost" | "wire"; wire?: Float32Array } {
  if (!l.skeleton) return { mesh };
  const display = l.skeletonDisplay ?? "ghost";
  if (display === "hidden" || !mesh?.indices.length) return { mesh: null };
  if (!bodies?.size || !mesh.bodies?.length) return { mesh, reference: display };
  const split = splitBodies(mesh, display, bodies);
  return { mesh: split.mesh.indices.length ? split.mesh : null, reference: display, ...(split.wire ? { wire: split.wire } : {}) };
}

const splits = new WeakMap<MeshPayload, Map<string, { mesh: MeshPayload; wire?: Float32Array }>>();

/** Mesh without the bodies taken out of the skeleton display, and the edges of the wire ones (cached per mesh). */
function splitBodies(mesh: MeshPayload, display: SkeletonDisplay, bodies: ReadonlyMap<string, SkeletonDisplay>): { mesh: MeshPayload; wire?: Float32Array } {
  const out = new Set<string>();
  const wire = new Set<string>();
  for (const [id, d] of bodies) {
    if (d === display || !mesh.bodies?.some((b) => b.id === id)) continue;
    if (d === "hidden") out.add(id);
    else if (d === "wire" && display === "ghost") {
      out.add(id);
      wire.add(id);
    }
  }
  if (!out.size) return { mesh };
  const key = `${[...out].sort().join(",")}|${[...wire].sort().join(",")}`;
  let cache = splits.get(mesh);
  if (!cache) splits.set(mesh, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const pts: number[] = [];
  for (const b of mesh.bodies ?? []) {
    if (!wire.has(b.id)) continue;
    for (let g = 0; g < mesh.edgeGroups.length; g += 3) {
      const id = mesh.edgeGroups[g + 2]!;
      if (id < b.edges[0] || id >= b.edges[0] + b.edges[1]) continue;
      const [start, count] = [mesh.edgeGroups[g]!, mesh.edgeGroups[g + 1]!];
      for (let i = start * 3; i < (start + count) * 3; i++) pts.push(mesh.edges[i]!);
    }
  }
  const res = { mesh: hideBodies(mesh, out), ...(pts.length ? { wire: Float32Array.from(pts) } : {}) };
  cache.set(key, res);
  return res;
}

/**
 * Skeleton elements (planes, lines of `skeletonEntities`) that are published as interfaces: those a skeleton restricted
 * to its interfaces (`AssemblyComponent.ifacesOnly`) offers in the lists of the constraint panel.
 */
export function publishedEntities<E extends { sketch: string; entity: string }>(entities: readonly E[], interfaces: readonly PartInterface[] | undefined): E[] {
  const keys = new Set((interfaces ?? []).flatMap((i) => (i.ref.sketch && i.ref.entity ? [`${i.ref.sketch}\u0000${i.ref.entity}`] : [])));
  return entities.filter((e) => keys.has(`${e.sketch}\u0000${e.entity}`));
}

/** True if the sketch `id` is published as a « sketch » interface (pattern on points or along a curve). */
export function publishedSketch(id: string, interfaces: readonly PartInterface[] | undefined): boolean {
  return (interfaces ?? []).some((i) => i.kind === "sketch" && i.ref.sketch === id);
}
