import { defineConfig, devices } from "@playwright/test";

/** End-to-end tests of the Project module (a built-in module of every build), on the web application (OPFS). */
const port = Number(process.env.PROJECT_E2E_PORT ?? 5188);

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  use: { baseURL: `http://localhost:${port}`, locale: "fr-FR", screenshot: "only-on-failure", viewport: { width: 1440, height: 900 } },
  projects: [
    { name: "chromium", testIgnore: /firefox-.*\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    // Browsers without File System Access (projects in the browser's own storage): PROJECT_E2E_FIREFOX=1, once
    // `playwright install firefox` is done.
    ...(process.env.PROJECT_E2E_FIREFOX ? [{ name: "firefox", testMatch: /firefox-.*\.spec\.ts/, use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } } }] : []),
  ],
  webServer: {
    command: `pnpm --dir ../../apps/web exec vite --port ${port} --strictPort --bypass-lock`,
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
