import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { cadExtensions } from "./vite-extensions.js";
import { coreBuildId } from "./vite-core-build.js";
import { viewerPwa } from "./vite-viewer-pwa.js";

export default defineConfig({
  // cadExtensions: private extensions selected at build time (CAD_EXTENSIONS), none by default.
  // viewerPwa: service worker of the installable viewer (dist/viewer-sw.js, registered on viewer.cadycam.com only).
  plugins: [solid(), cadExtensions(), viewerPwa(coreBuildId())],
  worker: { format: "es" },
  // Engine build: meshes kept in the files by another engine are recomputed (src/docfiles/meshCache.ts).
  define: { __CAD_CORE_BUILD__: JSON.stringify(coreBuildId()) },
  // @app: internal application modules, for the modules compiled with it (ext/*, see docs/MODULES.md).
  // dedupe: a single instance of Solid and Three, even if a module is in another folder.
  resolve: { alias: { "@app": fileURLToPath(new URL("./src", import.meta.url)) }, dedupe: ["solid-js", "three"] },
  // Output names « name.hash »: on 2026-12-27 a Cloudflare edge kept the HTML fallback of a chunk requested during a
  // deployment (immutable cache of /assets/*, no purge right): new URLs for every file avoid such stale copies.
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1500,
    rolldownOptions: { output: { entryFileNames: "assets/[name].[hash].js", chunkFileNames: "assets/[name].[hash].js", assetFileNames: "assets/[name].[hash][extname]" } },
  },
});
