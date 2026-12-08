import { expect, test } from "@playwright/test";

test("assembly: constraints on part planes", async ({ page }) => {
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
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Insérer" }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("2 occurrence(s)");

  // Parallel XZ planes, then XY planes at 15 mm: the base planes of both parts are offered.
  const planeSelect = page.locator("label.field", { hasText: "…ou un plan de pièce" }).locator("select");
  await page.getByRole("button", { name: "Parallèle" }).click();
  await planeSelect.selectOption({ label: "Pièce1 <1> — Plan XZ" });
  await expect(page.getByText("Premier élément : Pièce1 <1> (plan)")).toBeVisible();
  // The occurrence already designated is no longer offered.
  await expect(planeSelect.locator("option", { hasText: "Pièce1 <1> — Plan XY" })).toHaveCount(0);
  await planeSelect.selectOption({ label: "Pièce1 <2> — Plan XZ" });
  await expect(page.locator(".mate-row", { hasText: "Parallèle · Pièce1 <1> / Pièce1 <2>" })).toBeVisible();
  await expect(page.getByText("4 degré(s) de liberté")).toBeVisible();

  await page.getByRole("button", { name: "Distance" }).click();
  await page.locator("label.field", { hasText: "Valeur (mm)" }).locator("input").fill("15");
  await planeSelect.selectOption({ label: "Pièce1 <1> — Plan XY" });
  await planeSelect.selectOption({ label: "Pièce1 <2> — Plan XY" });
  await expect(page.locator(".mate-row", { hasText: "Distance · Pièce1 <1> / Pièce1 <2>" })).toBeVisible();
  // X and Y translations remain; no half turn (same-direction planes are kept).
  await expect(page.getByText("2 degré(s) de liberté")).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: process.env.SHOT_MATES ?? "test-results/assembly-mates.png" });
  expect(errors).toEqual([]);
});

test("assembly: concentric constraint with rotation locked", async ({ page }) => {
  await page.addInitScript(() => { localStorage.clear(); localStorage.setItem("cad.lang", "fr"); });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Cylindre" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await page.waitForTimeout(1500);
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) { await page.getByRole("button", { name: "Insérer" }).click(); await page.locator(".insert-row", { hasText: "Pièce1" }).click(); }
  await expect(status).toContainText("2 occurrence(s)");
  await page.waitForTimeout(800);
  // Concentric with rotation locked on the cylindrical faces: the translation along the axis remains.
  await page.getByRole("button", { name: "Concentrique" }).click();
  await page.getByLabel("Bloquer la rotation").check();
  await page.mouse.click(555, 470); await page.waitForTimeout(300);
  await page.mouse.click(870, 650); await page.waitForTimeout(800);
  await expect(page.locator(".mate-row", { hasText: "Concentrique", has: page.locator(".icon.mini") })).toBeVisible();
  await expect(page.getByText("1 degré(s) de liberté")).toBeVisible();
  // Context menu: free, then lock again.
  await page.locator(".mate-row", { hasText: "Concentrique" }).click({ button: "right" });
  await page.getByText("Libérer la rotation").click();
  await expect(page.getByText("2 degré(s) de liberté")).toBeVisible();
  await page.locator(".mate-row", { hasText: "Concentrique" }).click({ button: "right" });
  await page.getByText("Bloquer la rotation").click();
  await expect(page.getByText("1 degré(s) de liberté")).toBeVisible();
});

test("assembly: base planes of the assembly, edit panel and values under the occurrences", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Insérer" }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("2 occurrence(s)");
  const planeSelect = page.locator("label.field", { hasText: "…ou un plan de pièce" }).locator("select");
  const datumSelect = page.locator("label.field", { hasText: "Plan de référence de l'assemblage" }).locator("select");

  // Base plane XY of the assembly (offered without any reference plane created) coincident with a part plane.
  await page.getByRole("button", { name: "Coïncidence" }).click();
  await datumSelect.selectOption({ label: "Dessus (XY)" });
  await expect(page.getByText("Premier élément : Dessus (XY) (plan)")).toBeVisible();
  await planeSelect.selectOption({ label: "Pièce1 <2> — Plan XY" });
  const coincident = page.locator(".tree-section .mate-row", { hasText: "Coïncidence · Dessus (XY) / Pièce1 <2>" });
  await expect(coincident).toBeVisible();

  await page.getByRole("button", { name: "Distance" }).click();
  await page.locator("label.field", { hasText: "Valeur (mm)" }).locator("input").fill("15");
  await planeSelect.selectOption({ label: "Pièce1 <1> — Plan XZ" });
  await planeSelect.selectOption({ label: "Pièce1 <2> — Plan XZ" });
  const distance = page.locator(".tree-section .mate-row:not(.sub-row)", { hasText: "Distance · Pièce1 <1> / Pièce1 <2>" });
  await expect(distance).toBeVisible();

  // Right click › Edit: type, elements, value; the value typed in the panel reaches the list.
  await distance.click({ button: "right" });
  await page.getByText("Éditer", { exact: true }).click();
  const panel = page.locator(".mate-edit");
  await expect(panel).toContainText("Modifier la contrainte");
  await expect(panel).toContainText("Premier élément : Pièce1 <1> (plan)");
  await expect(panel).toContainText("Second élément : Pièce1 <2> (plan)");
  await panel.locator("input.mate-value").fill("25");
  await panel.locator("input.mate-value").press("Enter");
  await expect(distance.locator("input.mate-value")).toHaveValue("25");

  // The field widens while it has the focus.
  const field = distance.locator("input.mate-value");
  const narrow = (await field.boundingBox())!.width;
  await field.focus();
  await page.waitForTimeout(300);
  expect((await field.boundingBox())!.width).toBeGreaterThan(narrow + 30);
  await field.blur();

  // Value editable under the occurrence too.
  await page.locator(".tree-row", { hasText: "Pièce1 <1>" }).first().locator("button.twisty").click();
  const own = page.locator(".sub-row.mate-row", { hasText: "Distance" }).first().locator("input.mate-value");
  await expect(own).toHaveValue("25");
  await own.fill("30");
  await own.press("Enter");
  await expect(distance.locator("input.mate-value")).toHaveValue("30");

  // Type change in the panel, then the panel closes.
  await panel.locator("select").selectOption({ label: "Parallèle" });
  await expect(page.locator(".tree-section .mate-row:not(.sub-row)", { hasText: "Parallèle · Pièce1 <1> / Pièce1 <2>" })).toBeVisible();
  await panel.getByRole("button", { name: "Fermer" }).click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});
