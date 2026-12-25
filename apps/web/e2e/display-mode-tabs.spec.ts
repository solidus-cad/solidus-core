import { expect, test } from "@playwright/test";

test("display mode button, Ctrl+N = Home, Ctrl+O = open, + menu inside the window", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("init")) {
      localStorage.clear();
      sessionStorage.setItem("init", "1");
    }
    localStorage.setItem("cad.lang", "fr");
    // Open picker of the web: only records the call.
    const w = window as unknown as Record<string, unknown>;
    w.__picks = 0;
    w.showDirectoryPicker = async () => {
      w.__picks = (w.__picks as number) + 1;
      throw new DOMException("cancel", "AbortError");
    };
    w.showOpenFilePicker = async () => {
      w.__picks = (w.__picks as number) + 1;
      throw new DOMException("cancel", "AbortError");
    };
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();

  // Display mode: shaded with edges → shaded → wireframe → shaded with edges.
  const mode = page.locator(".view-tools .display-mode");
  await expect(mode).toHaveAttribute("data-mode", "shadedEdges");
  await expect(mode).toHaveAttribute("title", "Ombré avec arêtes → Ombré");
  await mode.click();
  await expect(mode).toHaveAttribute("data-mode", "shaded");
  await page.screenshot({ path: process.env.SHOT_MODE ?? "test-results/mode-shaded.png" });
  await mode.click();
  await expect(mode).toHaveAttribute("data-mode", "wireframe");
  await page.screenshot({ path: process.env.SHOT_WIRE ?? "test-results/mode-wire.png" });
  await mode.click();
  await expect(mode).toHaveAttribute("data-mode", "shadedEdges");

  // Ctrl+O: the open picker.
  await page.mouse.click(700, 500);
  await page.keyboard.press("Control+o");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __picks: number }).__picks)).toBeGreaterThan(0);

  // Many tabs: the menu of the + stays inside the window.
  for (let i = 0; i < 14; i++) {
    await page.locator(".doc-tab-add").click();
    await page.locator(".doc-tabs-menu button", { hasText: "Nouvelle pièce" }).click();
  }
  await page.locator(".doc-tab-add").click();
  const menu = page.locator(".doc-tabs-menu");
  await expect(menu).toBeVisible();
  await page.waitForTimeout(100);
  const box = (await menu.boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vw);
  await page.screenshot({ path: process.env.SHOT_MENU ?? "test-results/tabs-menu.png" });
  await page.keyboard.press("Escape");
  await page.mouse.click(700, 500);

  // Ctrl+N: the Home tab.
  await expect(page.locator(".doc-tab-home")).not.toHaveClass(/active/);
  await page.keyboard.press("Control+n");
  await expect(page.locator(".doc-tab-home")).toHaveClass(/active/);

  expect(errors).toEqual([]);
});
