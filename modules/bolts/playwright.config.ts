import { defineConfig, devices } from "@playwright/test";

/** End-to-end tests of the fasteners module (open module: always built in, see apps/web/vite-extensions.js). */
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  use: { baseURL: `http://localhost:${process.env.BOLTS_PORT ?? 5181}`, locale: "fr-FR", screenshot: "only-on-failure", viewport: { width: 1440, height: 900 } },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `pnpm --dir ../../apps/web exec vite --port ${process.env.BOLTS_PORT ?? 5181} --strictPort`,
    url: `http://localhost:${process.env.BOLTS_PORT ?? 5181}`,
    reuseExistingServer: true,
  },
});
