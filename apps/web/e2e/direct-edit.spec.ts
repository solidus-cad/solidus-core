import { expect, test } from "@playwright/test";

/** Direct editing: the side face of a Ø40 cylinder offset outward by 2 mm (radius 22), without touching its feature. */
test("direct editing: offset the side face of a cylinder", async ({ page }) => {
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

  await page.getByRole("button", { name: "Décaler des faces", exact: true }).click();
  await expect(panel).toContainText("Faces à décaler");
  await panel.getByLabel("Distance (négative : vers la matière)").fill("2");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+1");
  await page.waitForTimeout(400);
  const vp = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.click(vp.x + vp.width / 2, vp.y + vp.height / 2);
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  expect(await volume()).toBeCloseTo((Math.PI * 22 * 22 * 40) / 1000, 1);
  expect(errors).toEqual([]);
});
