import { expect, test, devices } from "@playwright/test";

/**
 * Installable viewer (src/viewer/pwa.ts, InstallBanner.tsx): head tags in viewer mode only, the iOS « Add to Home
 * Screen » banner (iPhone emulated in Chromium), remembered once closed.
 * PWA_PREVIEW=<url of a built dist served locally> also checks the service worker of a build (vite-viewer-pwa.js):
 * registered with ?sw=1, then an offline reload still starts the viewer from the cache.
 */

const { defaultBrowserType: _b, ...iphone } = devices["iPhone 15"];

test.describe("viewer PWA on an iPhone", () => {
  test.use({ ...iphone, locale: "fr-FR" });
  test.setTimeout(120_000);

  test("manifest and iOS tags in viewer mode only, Add to Home Screen banner closed for good", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("cad.lang", "fr"));
    await page.goto("/?viewer=1");
    await expect(page.locator(".viewer-app")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/viewer.webmanifest");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/pwa/apple-touch-icon.png");
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
    const manifest = await (await page.request.get("/viewer.webmanifest")).json();
    expect(manifest.start_url).toBe("/?viewer=1");
    expect(manifest.display).toBe("standalone");
    expect((manifest.icons as { purpose?: string }[]).some((i) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons as { src: string }[]) expect((await page.request.get(icon.src)).ok()).toBe(true);

    const banner = page.locator(".vw-install");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Touchez Partager");
    await expect(banner).toContainText("Sur l'écran d'accueil");
    await expect(banner.locator(".vw-install-ico")).toHaveCount(2);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}install-ios.png` });
    await banner.getByRole("button", { name: "Fermer" }).tap();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".viewer-app")).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(500);
    await expect(page.locator(".vw-install")).toHaveCount(0);
    // No service worker outside viewer.cadycam.com (here: no ?sw=1).
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  });

  test("the full application gets no manifest and no banner", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".app")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
    await expect(page.locator(".vw-install")).toHaveCount(0);
  });
});

test.describe("service worker of a build", () => {
  const base = process.env.PWA_PREVIEW;
  test.skip(!base, "PWA_PREVIEW not set (url of a built dist served locally)");
  test.setTimeout(180_000);

  test("caches the application and the kernel, starts offline", async ({ page, context }) => {
    await page.goto(`${base}/?viewer=1&sw=1`);
    await expect(page.locator(".viewer-app")).toBeVisible({ timeout: 60_000 });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 30_000 }).toBe(true);
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      const c = await caches.open(keys.find((k) => k.startsWith("cadycam-viewer-"))!);
      return (await c.keys()).map((r) => new URL(r.url).pathname);
    });
    expect(cached).toContain("/");
    // What the first visit loaded before the worker took over is cached too (message from the page).
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const keys = await caches.keys();
            const c = await caches.open(keys.find((k) => k.startsWith("cadycam-viewer-"))!);
            const have = new Set((await c.keys()).map((r) => new URL(r.url).pathname));
            const loaded = performance.getEntriesByType("resource").map((e) => new URL(e.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith("/assets/"));
            return loaded.every((u) => have.has(u.pathname));
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    expect(cached.some((p) => /\/assets\/kernel[^/]*\.wasm$/.test(p))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".viewer-app")).toBeVisible({ timeout: 60_000 });
    await context.setOffline(false);
  });
});
