import { expect, test } from "@playwright/test";

/** Green check of the 3D view validates the sketch; a right click in the view validates a feature (not a sketch). */
test("sketch check button and right click validate", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const editing = () => page.evaluate(async () => (await import("/src/store.ts")).state.editing?.featureId ?? null);

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const box = (await page.locator(".viewport").boundingBox())!;
  const o = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.keyboard.press("r");
  await page.mouse.click(o.x, o.y);
  await page.mouse.move(o.x + 30, o.y - 20);
  await page.mouse.click(o.x + 60, o.y - 40);

  // Right click in a sketch: does not leave it.
  await page.mouse.click(o.x - 200, o.y + 100, { button: "right" });
  expect(await editing()).not.toBeNull();
  const check = page.locator(".sketch-confirm");
  await expect(check).toBeVisible();
  await page.screenshot({ path: "test-results/sketch-confirm.png" });
  await check.click();
  await expect(check).toBeHidden();
  expect(await editing()).toBeNull();

  // Extrusion: a right click in the view validates it, without opening a menu.
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await expect(page.locator(".property-panel")).toBeVisible();
  await page.locator(".property-panel").getByLabel("Longueur", { exact: false }).last().fill("25");
  await page.mouse.click(o.x - 250, o.y + 150, { button: "right" });
  await expect(page.locator(".property-panel")).toBeHidden();
  expect(await editing()).toBeNull();
  await expect(page.locator(".menu-popup.context")).toHaveCount(0);
  await expect(status).toContainText("Volume");
  expect(errors).toEqual([]);
});
