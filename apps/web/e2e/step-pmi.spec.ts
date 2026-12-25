import { expect, test, type Page } from "@playwright/test";

/** File › Export as › STEP, through the dialog of the 3D dimensions; returns the text of the downloaded file. */
async function exportStep(page: Page, pmi: boolean): Promise<string> {
  await page.evaluate(() => delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Fichier" }).click();
  await page.locator(".menu-popup .has-sub").hover();
  await page.locator(".menu-popup .submenu").getByRole("button", { name: "STEP" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Exporter la pièce en STEP");
  const box = dialog.getByTestId("export-pmi");
  if ((await box.isChecked()) !== pmi) await box.click();
  await dialog.getByRole("button", { name: "Exporter" }).click();
  const file = await download;
  return (await (await file.createReadStream()).toArray().then((c) => Buffer.concat(c))).toString("utf8");
}

/** STEP AP242 with PMI: the diameter of a cylinder and its fit written as semantic dimensions. */
test("STEP export with the 3D dimensions (AP242 PMI)", async ({ page }) => {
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
  await page.getByRole("button", { name: "Cylindre" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");

  // Diameter of the cylindrical face, with a fit.
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Cote 3D" }).click();
  const panel = page.locator(".measure-panel");
  await panel.getByRole("radio", { name: "Diamètre / rayon" }).click();
  const box = (await page.locator(".canvas-host canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + 30);
  await expect(page.locator(".pmi-label", { hasText: "⌀" })).toHaveText("⌀ 30");
  await panel.getByLabel("Tolérance 1").fill("H7");
  await panel.getByLabel("Tolérance 1").press("Enter");
  await panel.getByRole("button", { name: "Fermer la mesure" }).click();

  const step = await exportStep(page, true);
  expect(step).toContain("AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF");
  expect(step).toMatch(/DIMENSIONAL_SIZE\(#\d+,'diameter'\)/);
  expect(step).toContain("LIMITS_AND_FITS('H','hole','7','')");
  expect(step).toContain("GEOMETRIC_ITEM_SPECIFIC_USAGE");
  expect(step).toMatch(/POSITIVE_LENGTH_MEASURE\(30\.\)/);
  await expect(status).toContainText("1 cote(s) 3D écrite(s) dans le STEP (AP242)");

  // Without the dimensions: the usual AP214 file.
  const plain = await exportStep(page, false);
  expect(plain).not.toContain("DIMENSIONAL_SIZE");
  expect(plain).toContain("AUTOMOTIVE_DESIGN");
  expect(errors).toEqual([]);
});
