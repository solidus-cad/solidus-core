import { expect, test } from "@playwright/test";

/** Exploded view of an assembly: display only (positions and history unchanged), distance set in mm, trail lines, closed again. */
test("assembly: exploded view with its distance", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/?exemple=cardan");
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double", { timeout: 60_000 });
  await expect(page.locator(".tree-row", { hasText: "Croisillon" }).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  const state = () =>
    page.evaluate(async () => {
      const w = (await import("/src/workspace.ts")).ws;
      // Rounded: the solver settles the example to within 1e-12 after loading.
      return { comps: JSON.stringify(w.asm?.components.map((c) => c.matrix.map((x) => Math.round(x * 1e4) / 1e4 || 0))), undo: w.canUndo };
    });
  const before = await state();
  const viewport = page.locator(".viewport");
  const shot0 = await viewport.screenshot();

  const button = page.locator(".ribbon-btn", { hasText: "Éclaté" });
  await button.click();
  await expect(button).toHaveClass(/pressed/);
  const distance = page.locator(".explode-controls .explode-value");
  await expect(distance).toBeVisible();
  expect(Number(await distance.inputValue())).toBeGreaterThan(0);
  await page.waitForTimeout(600);
  const shot1 = await viewport.screenshot();
  expect(shot1.equals(shot0)).toBe(false);

  // Distance typed in mm, then along Z only.
  await distance.fill("150");
  await distance.press("Enter");
  await page.waitForTimeout(200);
  const shot2 = await viewport.screenshot();
  expect(shot2.equals(shot1)).toBe(false);
  await page.locator(".explode-controls select.explode-axis").selectOption("z");
  await page.waitForTimeout(200);
  if (process.env.EXPLODE_SHOTS) await viewport.screenshot({ path: `${process.env.EXPLODE_SHOTS}/explode-z.png` });
  await page.locator(".explode-controls select.explode-axis").selectOption("radial");
  await page.waitForTimeout(200);
  if (process.env.EXPLODE_SHOTS) await page.screenshot({ path: `${process.env.EXPLODE_SHOTS}/explode.png` });

  // Trail lines shown by default, hidden by their box (choice kept).
  const trails = page.locator(".explode-controls .explode-trails input");
  await expect(trails).toBeChecked();
  const withTrails = await viewport.screenshot();
  await trails.uncheck();
  await page.waitForTimeout(200);
  expect((await viewport.screenshot()).equals(withTrails)).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("cad.explode.trails"))).toBe("0");
  await trails.check();
  await page.waitForTimeout(200);

  // The document is not modified.
  expect(await state()).toEqual(before);

  // Closed: assembled again.
  await button.click();
  await expect(page.locator(".explode-controls")).toHaveCount(0, { timeout: 2000 });
  await expect(button).not.toHaveClass(/pressed/);
  expect(await state()).toEqual(before);
  expect(errors).toEqual([]);
});
