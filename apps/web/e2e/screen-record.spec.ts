import { expect, test } from "@playwright/test";

// Chromium accepts the capture of the current tab without the picker (second test).
test.use({ launchOptions: { args: ["--auto-accept-this-tab-capture", "--use-fake-ui-for-media-stream"] } });

/** Status bar REC button: records (here the 3D view, screen capture refused by the platform) and saves an MP4. */
test("screen recording from the status bar saves an MP4", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException("no screen", "NotSupportedError"));
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const rec = status.locator(".status-flag.rec");
  await expect(rec).toHaveAttribute("title", "Enregistrer l'écran en vidéo (MP4)");
  await rec.click();
  await expect(rec).toHaveClass(/\bon\b/);
  await expect(rec).toContainText("0:02", { timeout: 10_000 });
  const download = page.waitForEvent("download");
  await rec.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^solidus-\d{4}-\d\d-\d\d-\d{6}\.mp4$/);
  const path = await file.path();
  const { statSync, readFileSync } = await import("node:fs");
  expect(statSync(path).size).toBeGreaterThan(1000);
  expect(readFileSync(path).subarray(4, 8).toString("latin1")).toBe("ftyp");
  await expect(rec).not.toHaveClass(/\bon\b/);
  await expect(status).toContainText("Vidéo enregistrée");
  // The video is not black: the 3D view (light background) is in it.
  const bytes = [...readFileSync(path)];
  const light = await page.evaluate(async (bytes) => {
    const v = document.createElement("video");
    v.muted = true;
    v.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "video/mp4" }));
    await new Promise((r) => (v.onloadeddata = r));
    v.currentTime = 1;
    await new Promise((r) => (v.onseeked = r));
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 64;
    const g = c.getContext("2d")!;
    g.drawImage(v, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
    return sum / (d.length / 4) / 3;
  }, bytes);
  expect(light).toBeGreaterThan(60);
  expect(errors).toEqual([]);
});

test.describe("with screen capture", () => {
  test("records the tab through getDisplayMedia", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("cad.lang", "fr");
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
      const real = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = (o) => {
        (window as { __display?: boolean }).__display = true;
        return real(o);
      };
    });
    await page.goto("/");
    const status = page.locator(".statusbar");
    await expect(status).toContainText("Prêt", { timeout: 30_000 });
    const rec = status.locator(".status-flag.rec");
    await rec.click();
    await expect(rec).toContainText("0:02", { timeout: 10_000 });
    expect(await page.evaluate(() => (window as { __display?: boolean }).__display)).toBe(true);
    const download = page.waitForEvent("download");
    await rec.click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.mp4$/);
    const { statSync } = await import("node:fs");
    expect(statSync(await file.path()).size).toBeGreaterThan(1000);
  });
});
