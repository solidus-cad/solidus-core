import { defineConfig } from "vitest/config";
import { coreBuildId } from "./vite-core-build.js";

// Unit tests (pure logic, Node): without the Solid plugin of vite.config.ts. End-to-end tests are in e2e/ (Playwright).
export default defineConfig({
  define: { __CAD_CORE_BUILD__: JSON.stringify(coreBuildId()) },
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
