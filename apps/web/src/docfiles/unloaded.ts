import { createStore, produce } from "solid-js/store";
import type { DocReference } from "./missing.ts";

/**
 * Partial loading of large assemblies: references (parts, sub-assemblies) that an assembly keeps without reading them,
 * chosen at the opening (Open options) or with Unload in the tree. Their occurrences stay in the assembly, with their
 * constraints; the view draws their bounding box (saved in references.json) in their place, and saving the assembly
 * writes their references back unchanged (documents.ts). Load reads them again.
 */
const [unloaded, setUnloaded] = createStore<Record<string, DocReference[]>>({});

/** References not loaded by `owner` (reactive). */
export const unloadedRefs = (owner: string): DocReference[] => unloaded[owner] ?? [];

/** Is document `id` unloaded in `owner`? */
export const isUnloadedIn = (owner: string, id: string): boolean => unloadedRefs(owner).some((r) => r.id === id);

/** Is document `id` unloaded by one of the open assemblies? */
export const isUnloaded = (id: string): boolean => Object.values(unloaded).some((l) => l?.some((r) => r.id === id));

export function addUnloaded(owner: string, ref: DocReference): void {
  setUnloaded(
    produce((m) => {
      m[owner] = [...(m[owner] ?? []).filter((r) => r.id !== ref.id), ref];
    }),
  );
}

export function removeUnloaded(owner: string, id?: string): void {
  setUnloaded(
    produce((m) => {
      if (id === undefined) delete m[owner];
      else if (m[owner]) m[owner] = m[owner].filter((r) => r.id !== id);
    }),
  );
}

/** The twelve edges of a box, as segments (AsmItem.lines). */
export function boxLines(b: NonNullable<DocReference["box"]>): Float32Array {
  const { lo, hi } = b;
  const c = (i: number): [number, number, number] => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const out: number[] = [];
  for (let i = 0; i < 8; i++)
    for (const bit of [1, 2, 4])
      if (!(i & bit)) out.push(...c(i), ...c(i | bit));
  return new Float32Array(out);
}
