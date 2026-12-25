import { createSignal } from "solid-js";

/**
 * Lightweight representation of large assemblies (user preference, off by default): an assembly opened this way
 * shows its parts from the mesh kept in their files (`mesh.bin`, docfiles/meshCache.ts) as soon as their content is
 * the one the mesh was computed from, even when the mesh comes from another version of the engine or of a plugin, or
 * from a coarser display bound: nothing is recomputed. Such parts are "lightweight" (feather in the tree); a part is
 * resolved (recomputed by the kernel) when it is edited, measured or targeted by a constraint being created or edited,
 * or on demand (Resolve, Resolve all). Without the preference, an out-of-date mesh is recomputed at once, as before.
 */
const KEY = "cad.asmLightweight";

const stored = (() => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
})();

const [lightweightOpen, setOpenSignal] = createSignal(stored === "1");
export { lightweightOpen };

export function setLightweightOpen(on: boolean): void {
  setOpenSignal(on);
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

/** Parts shown from their file mesh, not recomputed yet (reactive). */
const [lightParts, setLightParts] = createSignal<ReadonlySet<string>>(new Set());
export { lightParts };

export const isLight = (partId: string): boolean => lightParts().has(partId);

export function markLight(partId: string): void {
  if (lightParts().has(partId)) return;
  setLightParts((s) => new Set(s).add(partId));
}

/** The part has been recomputed (or closed): it is no longer lightweight. */
export function unmarkLight(partId: string): void {
  if (!lightParts().has(partId)) return;
  setLightParts((s) => {
    const n = new Set(s);
    n.delete(partId);
    return n;
  });
}
