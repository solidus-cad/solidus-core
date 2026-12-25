import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests for the film studio (a built-in module of every build). The design tools of the recipes come from
 * the AI module: STUDIO_AI_EXTENSION (default ../../ext/ai/src/extension.tsx) is added to the build when present.
 */
const ai = process.env.STUDIO_AI_EXTENSION ?? "../../ext/ai/src/extension.tsx";
const port = Number(process.env.STUDIO_E2E_PORT ?? 5187);

export default defineConfig({
  testDir: "e2e",
  timeout: 240_000,
  use: { baseURL: `http://localhost:${port}`, locale: "fr-FR", screenshot: "only-on-failure", viewport: { width: 1440, height: 900 } },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `pnpm --dir ../../apps/web exec vite --port ${port} --strictPort --bypass-lock`,
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
    timeout: 180_000,
    env: { CAD_EXTENSIONS: ai },
  },
});
