import { expect, test } from "@playwright/test";

/**
 * Rib: L bracket from two boxes whose inner corner is the origin, a slanted line drawn in the XZ plane (mid-plane of
 * the bracket), then a rib 4 mm thick: the line is extended up to the wall and the base, the triangle is filled.
 */
test("rib: gusset of an L bracket from an open sketch line", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  const panel = page.locator(".property-panel");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const volume = async () => Number((await status.textContent())!.match(/Volume ([\d,]+) cm³/)![1]!.replace(",", "."));

  // Base 110 × 40 × 10 and wall 10 × 40 × 110, both from (−10, −20, −10): inner corner on the Y axis.
  for (const [w, h] of [
    ["110", "10"],
    ["10", "110"],
  ] as const) {
    await page.getByRole("button", { name: "Boîte" }).click();
    await panel.getByLabel("Largeur (X)").fill(w);
    await panel.getByLabel("Profondeur (Y)").fill("40");
    await panel.getByLabel("Hauteur (Z)").fill(h);
    await panel.getByLabel("Position X").fill("-10");
    await panel.getByLabel("Position Y").fill("-20");
    await panel.getByLabel("Position Z").fill("-10");
    await page.getByRole("button", { name: "✓ Valider" }).click();
    await expect(status).toContainText("Prêt");
  }
  const before = await volume();

  // Slanted line in the corner (sketch x = X, y = Z), short of the wall and the base.
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  await panel.locator("select").first().selectOption("XZ");
  await page.waitForTimeout(1000);
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  await page.getByRole("button", { name: "Ligne", exact: true }).click();
  await page.mouse.click(ox + 25, oy - 90);
  await page.mouse.click(ox + 90, oy - 25);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve:not(.projected)")).toHaveCount(1);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(status).toContainText("Prêt");

  await page.getByRole("button", { name: "Nervure", exact: true }).click();
  await expect(panel).toContainText("Direction de la matière");
  await panel.getByRole("textbox", { name: "Épaisseur mm", exact: true }).fill("4");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Triangle of the extended line: at least the part drawn (legs > 10 mm), 4 mm thick.
  const added = (await volume()) - before;
  expect(added).toBeGreaterThan(0.2);
  expect(added).toBeLessThan(110 * 110 * 4 / 2 / 1000);

  // One side: half the thickness on each side becomes 4 mm on one side, same volume.
  await page.locator(".tree-row", { hasText: "Nervure" }).first().dblclick();
  await panel.getByLabel("Côtés de la ligne").selectOption("one");
  await expect(panel.getByLabel("Épaisseur de l'autre côté")).toBeVisible();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  expect((await volume()) - before).toBeCloseTo(added, 1);
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_RIB ?? "test-results/rib.png" });
  expect(errors).toEqual([]);
});
