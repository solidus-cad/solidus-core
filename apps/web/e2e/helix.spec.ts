import { expect, test, type Page } from "@playwright/test";

/**
 * Helical sweep and spring (core/part/helix.cpp): a compression spring from the Primitives group with its defaults, then a
 * helical groove cut in a shaft (circle section centred on the surface, operation "remove material").
 */
async function start(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
}

const volume = async (page: Page) => Number((await page.locator(".statusbar").textContent())!.match(/Volume ([\d,]+) cm³/)![1]!.replace(",", "."));

test("spring: closed and ground compression spring with the default values", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  await start(page, errors);
  const panel = page.locator(".property-panel");
  await page.getByRole("button", { name: "Ressort", exact: true }).click();
  await expect(panel).toContainText("Spires actives");
  await expect(panel.getByLabel("Extrémités")).toHaveValue("closedGround");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Wire Ø2 on Ø18 (mean), 8 active + 2 closed coils, the ends ground: about π·(π·18)·10 mm³ less the ground halves.
  const v = await volume(page);
  expect(v).toBeGreaterThan(1.65);
  expect(v).toBeLessThan(1.85);
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_SPRING ?? "test-results/spring.png" });
  expect(errors).toEqual([]);
});

test("helical sweep: groove cut in a shaft", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  await start(page, errors);
  const panel = page.locator(".property-panel");
  await page.getByRole("button", { name: "Cylindre", exact: true }).click();
  await panel.getByLabel("Rayon").fill("10");
  await panel.getByLabel("Hauteur").fill("40");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".statusbar")).toContainText("Prêt");
  const before = await volume(page);

  await page.getByRole("button", { name: "Balayage hélicoïdal", exact: true }).click();
  await expect(panel).toContainText("Diamètre de l'hélice");
  await panel.getByLabel("Opération").selectOption("cut");
  await panel.getByLabel("Décalage du plan").fill("5");
  await panel.getByLabel("Diamètre de section").fill("3");
  await panel.getByRole("textbox", { name: "Pas mm", exact: true }).fill("6");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Wire Ø3 on Ø20, pitch 6, height 30: a little less than half of the tube is inside the shaft.
  const tube = (Math.PI * 1.5 * 1.5 * 5 * Math.hypot(Math.PI * 20, 6)) / 1000;
  const removed = before - (await volume(page));
  expect(removed).toBeGreaterThan(0.4 * tube);
  expect(removed).toBeLessThan(0.5 * tube);

  // Pitch below the section: French error in the tree, the groove is not applied.
  await page.locator(".tree-row", { hasText: "Balayage hélicoïdal" }).first().dblclick();
  await panel.getByRole("textbox", { name: "Pas mm", exact: true }).fill("2");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await expect(page.locator(".tree-row.error, .tree-row .error").first()).toBeVisible();
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_HELIX ?? "test-results/helix.png" });
  expect(errors.filter((e) => !/spires se recoupent|turns overlap/.test(e))).toEqual([]);
});
