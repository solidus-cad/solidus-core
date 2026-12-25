import { expect, test, type Page } from "@playwright/test";

/** Center of the view (initial sketch origin: 1 px = 1 mm, Y up). */
async function origin(page: Page) {
  const box = (await page.locator(".viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("sketch: live circular pattern of a hole, count changed, extruded, edited again by double-click", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);

  // Disc R100 at the origin, hole R10 centred on the X axis at 60.
  await page.getByRole("button", { name: "Cercle", exact: true }).click();
  await page.mouse.click(o.x, o.y);
  await page.mouse.click(o.x + 100, o.y);
  await page.mouse.click(o.x + 60, o.y);
  await page.mouse.click(o.x + 60, o.y - 10);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const curves = page.locator(".sk-curve:not(.external)");
  await expect(curves).toHaveCount(2);
  await page.getByRole("button", { name: "Sélection", exact: true }).click();
  await page.mouse.click(o.x + 60, o.y - 10);
  await expect(page.locator(".sk-curve.selected")).toHaveCount(1);

  // Circular pattern around the origin: 6 instances by default (5 copies).
  await page.getByRole("button", { name: "Répétition circulaire", exact: true }).click();
  const panel = page.getByTestId("sketch-pattern");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("1 élément(s)");
  await panel.getByRole("button", { name: "Créer la répétition" }).click();
  const copies = page.locator(".sk-curve.pattern-copy");
  await expect(copies).toHaveCount(5);
  await expect(page.getByTestId("pattern-count")).toHaveValue("6");

  // Count changed live: 8 instances.
  await page.getByTestId("pattern-count").fill("8");
  await page.getByTestId("pattern-count").press("Enter");
  await expect(copies).toHaveCount(7);
  await expect(page.locator(".property-panel")).toContainText("1 contour(s) fermé(s)");
  await panel.getByRole("button", { name: "✓ Valider" }).click();
  await expect(panel).toHaveCount(0);

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(page.locator(".sketch-overlay")).toHaveCount(0);

  // Extrusion by 10: disc minus 8 holes (hole radius = disc radius / 10, whatever the view scale).
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  const props = page.locator(".property-panel");
  await props.getByLabel("Longueur", { exact: false }).last().fill("10");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  const volume = async () => Number((await status.textContent())!.match(/Volume ([\d,]+)/)?.[1]?.replace(",", ".") ?? NaN);
  await expect.poll(volume).toBeGreaterThan(0);
  const v8 = await volume();

  // Sketch reopened, double-click on a copy: its pattern is edited; 6 instances.
  await page.locator(".tree-row", { hasText: "Extrusion1" }).locator(".fold").click();
  await page.locator(".tree-row.nested", { hasText: "Esquisse1" }).dblclick();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  await expect(copies).toHaveCount(7);
  const b = await page.evaluate(() => document.querySelector(".sk-curve.pattern-copy")!.getBoundingClientRect().toJSON() as DOMRect);
  await page.mouse.dblclick(b.x + b.width / 2, b.y + 0.5);
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("pattern-count")).toHaveValue("8");
  await page.getByTestId("pattern-count").fill("6");
  await page.getByTestId("pattern-count").press("Enter");
  await expect(copies).toHaveCount(5);
  await panel.getByRole("button", { name: "✓ Valider" }).click();
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(page.locator(".sketch-overlay")).toHaveCount(0);
  // Disc minus 6 holes: volume ∝ 100 − 6 instead of 100 − 8.
  await expect.poll(async () => (await volume()) / v8).toBeCloseTo(94 / 92, 2);
  await expect(page.locator(".feature-tree .error")).toHaveCount(0);
  expect(errors).toEqual([]);
});
