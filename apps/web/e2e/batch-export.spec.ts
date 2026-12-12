import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

test("batch export: assembly STEP, STEP and DXF flat pattern of its sheet metal part, in one zip", async ({ page }) => {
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

  // Part 1: a flat sheet (rectangle + base sheet).
  await page.getByRole("tab", { name: "Tôlerie", exact: true }).click();
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const box = (await page.locator(".viewport").boundingBox())!;
  const o = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.keyboard.press("r");
  await page.mouse.click(o.x, o.y);
  await page.mouse.move(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 120, o.y - 80);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "Tôle de base" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(status).toContainText("Volume");

  // Assembly: two occurrences of the sheet.
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Insérer" }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("2 occurrence(s)");

  // File › Export as › Batch export…
  await page.evaluate(() => delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker);
  await page.getByRole("button", { name: "Fichier" }).click();
  await page.locator(".menu-popup .has-sub").hover();
  await page.locator(".menu-popup .submenu").getByRole("button", { name: "Export par lot…" }).click();
  const dialog = page.getByRole("dialog", { name: /Export par lot/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".batch-list .check")).toHaveCount(3);
  await expect(dialog).toContainText("Pièce1 ×2");
  await expect(dialog).toContainText("assemblage complet");
  await dialog.screenshot({ path: process.env.SHOT_BATCH ?? "test-results/batch-export.png" });

  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Exporter (3)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/-export\.zip$/);
  const zip = unzipSync(await (await file.createReadStream()).toArray().then((c) => new Uint8Array(Buffer.concat(c))));
  const names = Object.keys(zip).sort();
  expect(names).toHaveLength(3);
  expect(names.filter((n) => n.startsWith("STEP/") && n.endsWith(".step"))).toHaveLength(2);
  expect(names).toContain("DXF/Pièce1.dxf");
  expect(names).toContain("STEP/Pièce1.step");
  for (const n of names.filter((n) => n.endsWith(".step"))) expect(strFromU8(zip[n]!.subarray(0, 20))).toContain("ISO-10303-21");
  const dxf = strFromU8(zip["DXF/Pièce1.dxf"]!);
  expect(dxf).toContain("CONTOUR");
  expect(dxf.trim().endsWith("EOF")).toBe(true);
  await expect(dialog).toHaveCount(0);
  await expect(status).toContainText("Lot exporté : 3 fichier(s)");

  // Unchecking a section: only the STEP files.
  await page.getByRole("button", { name: "Fichier" }).click();
  await page.locator(".menu-popup .has-sub").hover();
  await page.locator(".menu-popup .submenu").getByRole("button", { name: "Export par lot…" }).click();
  await dialog.getByLabel("Développés de tôlerie (DXF)").uncheck();
  await expect(dialog.getByRole("button", { name: "Exporter (2)" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});
