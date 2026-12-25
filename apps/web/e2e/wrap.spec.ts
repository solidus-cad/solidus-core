import { expect, test } from "@playwright/test";

/** Wrap: a rectangle drawn on the XZ plane rolled onto the front of a Ø40 shaft and embossed by 1 mm. */
test("wrap: sketch rectangle embossed on a shaft", async ({ page }) => {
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

  await page.getByRole("button", { name: "Cylindre" }).click();
  await panel.getByLabel("Rayon").fill("20");
  await panel.getByLabel("Hauteur").fill("40");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  const shaft = await volume();

  // Rectangle in the XZ plane, above the origin (sketch y = Z).
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  await panel.locator("select").first().selectOption("XZ");
  await page.waitForTimeout(1000);
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  await page.getByRole("button", { name: "Rectangle", exact: true }).click();
  await page.mouse.click(ox - 30, oy - 60);
  await page.mouse.move(ox, oy - 90);
  await page.mouse.click(ox + 30, oy - 120);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve:not(.projected)")).toHaveCount(4);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();

  await page.getByRole("button", { name: "Enroulement", exact: true }).click();
  await expect(panel).toContainText("Face cylindrique");
  await panel.getByLabel("Hauteur ou profondeur").fill("1");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+1");
  await page.waitForTimeout(400);
  const vp = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.click(vp.x + vp.width / 2, vp.y + vp.height / 2 + 20);
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Embossed: the shaft grows a little (≈ 2 % of the rectangle area × 1 mm, whatever its size in mm).
  expect(await volume()).toBeGreaterThan(shaft);
  expect(errors).toEqual([]);
});
