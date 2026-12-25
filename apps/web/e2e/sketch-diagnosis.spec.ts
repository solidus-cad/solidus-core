import { expect, test, type Page } from "@playwright/test";

/** Center of the view (initial sketch origin: 1 px = 1 mm, Y up). */
async function origin(page: Page) {
  const box = (await page.locator(".viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("sketch: constraint diagnosis says why it is over-constrained, free points on demand", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);

  // Rectangle from the origin: horizontals and verticals, 2 degrees of freedom left.
  await page.keyboard.press("r");
  await page.mouse.click(o.x, o.y);
  await page.mouse.move(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 120, o.y - 80);
  const panel = page.locator(".property-panel");
  const status = panel.locator(".sk-status");
  await expect(status).toContainText("2 degré(s) de liberté");

  // Click on the degrees of freedom: arrows on the points that can still move.
  const arrows = page.locator(".sk-free-dof");
  await expect(arrows).toHaveCount(0);
  await status.click();
  await expect(status).toHaveClass(/showing/);
  await expect(arrows).not.toHaveCount(0);
  const shown = await arrows.count();
  expect(shown).toBeGreaterThanOrEqual(2);
  await status.click();
  await expect(arrows).toHaveCount(0);

  // Lines in creation order: bottom, right, top, left.
  const clickCurve = async (i: number, add = false) => {
    const b = await page.evaluate((n) => document.querySelectorAll(".sk-curve")[n]!.getBoundingClientRect().toJSON() as DOMRect, i);
    if (add) await page.keyboard.down("Shift");
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    if (add) await page.keyboard.up("Shift");
  };
  await page.keyboard.press("s");
  await clickCurve(0);
  await clickCurve(2, true);
  await expect(page.locator(".sk-curve.selected")).toHaveCount(2);
  // Parallel on two lines already horizontal: redundant, the diagnosis names the three constraints.
  await page.getByRole("button", { name: "Parallèle", exact: true }).click();
  const box = page.getByTestId("sketch-diagnosis");
  await expect(box).toBeVisible();
  await expect(box).toContainText("Esquisse surcontrainte");
  await expect(box).toContainText("Ces 3 contraintes imposent deux fois la même chose");
  await expect(box.locator(".sk-dg-item")).toHaveCount(3);
  await expect(box.locator(".sk-dg-item.extra")).toContainText("Parallélisme entre L1 et L3");
  await expect(box).toContainText("Horizontale sur L1");
  await expect(box).toContainText("Horizontale sur L3");
  // Highlighted in the view: the two lines and the three badges.
  await expect(page.locator(".sk-curve.diag")).toHaveCount(2);
  await expect(page.locator(".sk-badge.diag")).toHaveCount(4);
  // Hovering one item highlights it alone.
  await box.locator(".sk-dg-item", { hasText: "Horizontale sur L1" }).hover();
  await expect(page.locator(".sk-curve.diag")).toHaveCount(1);
  await page.screenshot({ path: process.env.SHOT_DIAG ?? "test-results/sketch-diagnosis.png" });

  // "Delete" on the constraint in excess: the sketch is consistent again.
  await box.locator(".sk-dg-item.extra").getByRole("button", { name: "Supprimer" }).click();
  await expect(box).toHaveCount(0);
  await expect(status).toContainText("2 degré(s) de liberté");
  await expect(page.locator(".sk-curve.diag")).toHaveCount(0);

  expect(errors).toEqual([]);
});
