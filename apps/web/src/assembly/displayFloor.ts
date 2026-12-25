/**
 * Display meshes of a large assembly: a lower bound of the deflection (cad-core MeshOptions::minDeflection), so that
 * small parts seen among large ones get fewer triangles. Faces and edges keep their identifiers and names.
 */

/** Large assembly: from this many occurrences, small parts get a mesh suited to the size of the whole. */
const FLOOR_LEAVES = 20;
/** Fraction of the size of the assembly (diagonal of the occurrence origins) taken as the lower bound. */
const FLOOR_RATIO = 2e-4;

/**
 * Lower bound for an assembly: a fraction of the extent of its occurrences (their origins: known before any mesh).
 * Without effect on small assemblies, where every part keeps its own resolution.
 */
export function assemblyFloor(leaves: readonly { matrix: readonly number[]; skeleton?: boolean }[]): number {
  const shown = leaves.filter((l) => !l.skeleton);
  if (shown.length < FLOOR_LEAVES) return 0;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const l of shown) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k]!, l.matrix[12 + k]!);
      hi[k] = Math.max(hi[k]!, l.matrix[12 + k]!);
    }
  }
  const diag = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  // Rounded (0.01 mm): a small move of an occurrence does not change the bound.
  return Math.round(diag * FLOOR_RATIO * 100) / 100;
}
