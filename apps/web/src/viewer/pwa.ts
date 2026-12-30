import { createSignal } from "solid-js";
import { VIEWER_HOST } from "./mode.ts";

/**
 * Installable viewer (PWA) for iPhone and Android browsers, no store and no Apple account needed: in viewer mode only,
 * the page gets the web app manifest (public/viewer.webmanifest), the iOS home-screen tags and, on viewer.cadycam.com,
 * a service worker (viewer-sw.js, written by vite-viewer-pwa.js at build time) that keeps the application and the
 * WebAssembly kernel for offline starts. Nothing of this happens in the full application (app.cadycam.com), in the
 * desktop application (Tauri) or in the Capacitor application (files already on the device).
 */

export const MANIFEST_HREF = "/viewer.webmanifest";
export const SW_URL = "/viewer-sw.js";
export const THEME_COLOR = "#ff5a1f";

export interface SwEnv {
  host: string;
  search: string;
  capacitor: boolean;
  desktop: boolean;
  supported: boolean;
}

/**
 * The service worker is registered on the viewer's own host only: its scope is the whole origin, and on
 * app.cadycam.com it would also take over the full application. `?sw=1` on localhost: test of a local build.
 */
export function shouldRegisterSw(e: SwEnv): boolean {
  if (!e.supported || e.capacitor || e.desktop) return false;
  const host = e.host.toLowerCase();
  if (host === VIEWER_HOST) return true;
  return (host === "localhost" || host === "127.0.0.1") && new URLSearchParams(e.search).get("sw") === "1";
}

function addHead(doc: Document, tag: "link" | "meta", attrs: Record<string, string>): void {
  const key = tag === "link" ? `link[rel="${attrs.rel}"]` : `meta[name="${attrs.name}"]`;
  if (doc.head.querySelector(key)) return;
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  doc.head.appendChild(el);
}

/** Manifest and home-screen tags (iOS reads them when the user adds the page to the home screen). */
export function installPwaHead(doc: Document = document): void {
  addHead(doc, "link", { rel: "manifest", href: MANIFEST_HREF });
  addHead(doc, "link", { rel: "apple-touch-icon", href: "/pwa/apple-touch-icon.png" });
  addHead(doc, "meta", { name: "theme-color", content: THEME_COLOR });
  addHead(doc, "meta", { name: "mobile-web-app-capable", content: "yes" });
  addHead(doc, "meta", { name: "apple-mobile-web-app-capable", content: "yes" });
  addHead(doc, "meta", { name: "apple-mobile-web-app-title", content: "cadycam" });
  addHead(doc, "meta", { name: "apple-mobile-web-app-status-bar-style", content: "default" });
}

/** Opened from the home screen (installed PWA). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

/** `beforeinstallprompt` (Chrome, Edge, Samsung Internet), kept for the banner's button. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
const [installPrompt, setInstallPrompt] = createSignal<InstallPromptEvent | null>(null);
export { installPrompt };

/** Shows the browser's install prompt; true when the user accepted. */
export async function promptInstall(): Promise<boolean> {
  const ev = installPrompt();
  if (!ev) return false;
  setInstallPrompt(null);
  await ev.prompt();
  return (await ev.userChoice).outcome === "accepted";
}

let started = false;

/** Viewer mode: head tags, install prompt kept, service worker where it belongs. Called once at startup. */
export function startPwa(env: { capacitor: boolean; desktop: boolean }): void {
  if (started || typeof window === "undefined") return;
  started = true;
  if (env.capacitor || env.desktop) return;
  installPwaHead();
  // Files loaded before the service worker takes over are sent to it (startPwa below): keep all their entries.
  performance.setResourceTimingBufferSize?.(5000);
  window.addEventListener("beforeinstallprompt", (ev) => {
    ev.preventDefault();
    setInstallPrompt(ev as InstallPromptEvent);
  });
  window.addEventListener("appinstalled", () => setInstallPrompt(null));
  const sw = shouldRegisterSw({ host: location.hostname, search: location.search, ...env, supported: "serviceWorker" in navigator });
  if (!sw) return;
  void navigator.serviceWorker
    .register(SW_URL, { scope: "/" })
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      // First visit: what the page already loaded is cached too (the worker did not see it), for offline starts.
      const urls = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => u.startsWith(location.origin + "/"));
      reg.active?.postMessage({ type: "cache", urls });
    })
    .catch((e) => console.warn("[viewer] service worker:", e));
}
