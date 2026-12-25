/** Extensions selected at build time (see vite.config.ts, `CAD_EXTENSIONS`). */
declare module "virtual:cad-extensions" {
  import type { AppExtension } from "@solidus-cad/sdk";
  const extensions: AppExtension[];
  export default extensions;
}

/** Identifier of the cad-core build (vite-core-build.js), defined by vite.config.ts and vitest.config.ts. */
declare const __CAD_CORE_BUILD__: string;
