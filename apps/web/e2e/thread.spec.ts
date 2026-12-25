import { expect, test } from "@playwright/test";

/**
 * Thread: a Ø20 shaft, an M20 thread picked on its side face; cosmetic first (body unchanged, no error), then switched
 * to modeled (helical ISO groove removed from the shaft).
 */
test("thread: cosmetic then modeled M20 on a shaft", async ({ page }) => {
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
  await panel.getByLabel("Rayon").fill("10");
  await panel.getByLabel("Hauteur").fill("40");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  const shaft = await volume();
  expect(shaft).toBeCloseTo((Math.PI * 100 * 40) / 1000, 1);

  // Thread, M20 coarse (pitch 2.5), picked on the side of the shaft in the front view.
  await page.getByRole("button", { name: "Filetage", exact: true }).click();
  await expect(panel).toContainText("Face cylindrique");
  await panel.getByLabel("Taille").selectOption("M20");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+1");
  await page.waitForTimeout(400);
  const vp = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.click(vp.x + vp.width / 2, vp.y + vp.height / 2);
  await expect(panel.locator(".field.refs")).toContainText("1");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  expect(await volume()).toBeCloseTo(shaft, 2);

  // Modeled: edit the feature from the tree and switch the representation.
  await page.locator(".tree-row", { hasText: "Filetage" }).first().dblclick();
  await panel.getByLabel("Représentation").selectOption("modeled");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Groove of an M20 (1.84 mm² at r ≈ 9.4 mm, 16 turns over 40 mm): about 1.74 cm³ removed.
  const removed = shaft - (await volume());
  expect(removed).toBeGreaterThan(1.4);
  expect(removed).toBeLessThan(2.1);
  expect(errors).toEqual([]);
});
