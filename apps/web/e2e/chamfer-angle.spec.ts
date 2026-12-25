import { expect, test } from "@playwright/test";

/** Chamfer by distance and angle on an edge of the default box, then measured from the other face. */
test("chamfer: distance and angle, reference face flipped", async ({ page }) => {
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

  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");

  await page.getByRole("button", { name: "Chanfrein", exact: true }).click();
  const box = (await page.locator(".viewport").boundingBox())!;
  const x = box.x + box.width / 2;
  let found = false;
  for (let y = box.y + 60; y < box.y + box.height - 60 && !found; y += 3) {
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    found = (await panel.textContent())!.includes("1 arête(s)");
  }
  expect(found).toBe(true);
  await panel.getByRole("combobox", { name: "Type", exact: true }).selectOption("distanceAngle");
  await panel.getByRole("textbox", { name: "Distance mm", exact: true }).fill("4");
  await panel.getByLabel("Angle depuis la face de référence").fill("60");
  await expect(panel.getByLabel("Seconde distance")).toHaveCount(0);
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Removed: 4 × 4 tan 60° / 2 × L, L between 40 and 100 mm.
  const removed = 240 - (await volume());
  const section = (4 * 4 * Math.tan(Math.PI / 3)) / 2;
  expect(removed).toBeGreaterThan((section * 40) / 1000 - 0.05);
  expect(removed).toBeLessThan((section * 100) / 1000 + 0.05);

  await page.locator(".tree-row", { hasText: "Chanfrein" }).first().dblclick();
  await panel.getByLabel("Mesurer la distance sur l'autre face").selectOption("yes");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  expect(240 - (await volume())).toBeCloseTo(removed, 1);
  expect(errors).toEqual([]);
});
