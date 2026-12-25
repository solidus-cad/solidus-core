import { createSignal } from "solid-js";

/**
 * Fluid motion of heavy assemblies (user preference, on by default): while the view turns or pans, the 3D view lowers
 * its resolution, hides the edges and the small parts, then redraws in full quality as soon as it stops. The same
 * preference draws the parts small on screen with a simplified mesh (levels of detail, viewer lod.ts).
 */
const KEY = "cad.fluidMotion";
const stored = (() => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
})();
const [fluidMotion, setFluid] = createSignal(stored !== "0");
export { fluidMotion };

export function toggleFluidMotion(): void {
  const on = !fluidMotion();
  setFluid(on);
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}
