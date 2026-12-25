import { expect, test, type Locator, type Page } from "@playwright/test";

/** Vertical sweep through the centre of the view, clicking until the panel counts one picked edge. */
async function pickEdge(page: Page, panel: Locator): Promise<boolean> {
  const box = (await page.locator(".viewport").boundingBox())!;
  const x = box.x + box.width / 2;
  for (let y = box.y + 60; y < box.y + box.height - 60; y += 3) {
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    if ((await panel.textContent())!.includes("1 arête(s)")) return true;
  }
  return false;
}

const volume = async (status: Locator) => Number(/Volume ([\d,]+) cm³/.exec((await status.textContent())!)![1]!.replace(",", "."));

test("recompute report: fillet whose edge disappears after a dimension change, then picked again", async ({ page }) => {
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
  const panel = page.locator(".property-panel");

  // Block 100 × 60 × 40, and a cutting box above it (no effect yet).
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await page.getByRole("button", { name: "Boîte" }).click();
  await panel.getByLabel("Opération").selectOption("cut");
  await panel.getByLabel("Position Z").fill("60");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");

  // Fillet on a top edge of the block.
  await page.getByRole("button", { name: "Congé" }).click();
  expect(await pickEdge(page, panel)).toBe(true);
  await panel.getByLabel("Rayon").fill("5");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(status).not.toContainText("en erreur");
  expect(await volume(status)).toBeLessThan(240);

  // The cutting box comes down by 25 mm: the top 5 mm of the block go, with the filleted edge.
  await page.locator(".tree-row", { hasText: "Boîte2" }).dblclick();
  await panel.getByLabel("Position Z").fill("35");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  const count = status.getByRole("button", { name: /1 fonction\(s\) en erreur/ });
  await expect(count).toBeVisible();
  await expect(status).toContainText("Volume 210 cm³");

  // Report: the fillet, its cause in plain words, the lost edge and the corrections.
  await count.click();
  const report = page.getByRole("dialog", { name: "Rapport de recalcul" });
  await expect(report).toBeVisible();
  const entry = report.locator(".rr-entry", { hasText: "Congé1" });
  await expect(entry).toContainText("n'existe plus");
  await expect(entry.locator(".rr-lost")).toContainText("Arête perdue");
  await expect(entry.locator(".rr-ref")).toContainText("Boîte1/");
  for (const fix of ["Désactiver", "Revenir avant cette fonction", "Supprimer la fonction"]) await expect(entry.getByRole("button", { name: fix })).toBeVisible();
  await page.screenshot({ path: process.env.SHOT_REPORT ?? "test-results/recalc-report.png" });

  // « Pick again »: the fillet opens without the lost edge, the next click designates the replacement.
  await entry.getByRole("button", { name: "Re-sélectionner l'arête" }).click();
  await expect(report).toHaveCount(0);
  await expect(panel).toContainText("0 arête(s) désignée(s)");
  await expect(status).toContainText("Cliquez l'arête de remplacement");
  expect(await pickEdge(page, panel)).toBe(true);
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(status).not.toContainText("en erreur");
  const v = await volume(status);
  expect(v).toBeLessThan(210);
  expect(v).toBeGreaterThan(210 - 0.55);

  await status.getByRole("button", { name: /en erreur/ }).waitFor({ state: "detached" });
  expect(errors).toEqual([]);
});

test("recompute report: too large a fillet radius is halved from the report", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const panel = page.locator(".property-panel");
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await page.getByRole("button", { name: "Congé" }).click();
  expect(await pickEdge(page, panel)).toBe(true);
  await panel.getByLabel("Rayon").fill("80");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status.getByRole("button", { name: /1 fonction\(s\) en erreur/ })).toBeVisible();

  // From the error badge of the tree row.
  await page.locator(".tree-row", { hasText: "Congé1" }).locator(".badge-error").click();
  const report = page.getByRole("dialog", { name: "Rapport de recalcul" });
  const entry = report.locator(".rr-entry", { hasText: "Congé1" });
  await expect(entry).toContainText("rayon est sans doute trop grand");
  // 80 → 40 (may still not fit a 40 mm high block) → 20: halved until the fillet passes.
  await entry.getByRole("button", { name: "Réduire le rayon (→ 40)" }).click();
  const next = entry.getByRole("button", { name: "Réduire le rayon (→ 20)" });
  await expect(next.or(report.getByText("Aucune fonction en erreur."))).toBeVisible();
  if (await next.isVisible()) await next.click();
  await expect(report).toContainText("Aucune fonction en erreur.");
  await expect(status).not.toContainText("en erreur");
});
