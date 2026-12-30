/**
 * Viewer mode (companion viewer): the same web build, read-only, with a compact phone layout (viewer/ViewerApp.tsx).
 * On when the page is served by viewer.cadycam.com, when the address has ?viewer=1, on a share link /s/<id>, and inside
 * the Capacitor application (window.Capacitor). Decided once, when the page loads: the share link leaves the address
 * bar right after (share/receive.ts), the mode stays.
 */

export interface ViewerEnv {
  host: string;
  pathname: string;
  search: string;
  /** Running inside the Capacitor shell (Android / iOS application). */
  capacitor: boolean;
}

export const VIEWER_HOST = "viewer.cadycam.com";

export function detectViewerMode(env: ViewerEnv): boolean {
  if (env.capacitor) return true;
  if (env.host.toLowerCase() === VIEWER_HOST) return true;
  const q = new URLSearchParams(env.search).get("viewer");
  if (q === "0") return false;
  if (q !== null && q !== "false") return true;
  return /^\/s\/[A-Za-z0-9_-]+\/?$/.test(env.pathname);
}

function currentEnv(): ViewerEnv | null {
  if (typeof location === "undefined") return null;
  return { host: location.hostname, pathname: location.pathname, search: location.search, capacitor: typeof window !== "undefined" && !!(window as { Capacitor?: unknown }).Capacitor };
}

const env = currentEnv();
const on = env ? detectViewerMode(env) : false;

/** Inside the Capacitor application (Android / iOS shell). */
export const inCapacitor = (): boolean => !!env?.capacitor;

/** True in viewer mode (constant for the page). */
export const viewerMode = (): boolean => on;

/**
 * Address the page keeps once a share link has been read: the root, with ?viewer=1 where the host alone does not say
 * it (app.cadycam.com/s/… opened in viewer mode stays in it after a reload).
 */
export function viewerHomeUrl(e: ViewerEnv | null = env): string {
  if (!on || !e || e.capacitor || e.host.toLowerCase() === VIEWER_HOST) return "/";
  return "/?viewer=1";
}
