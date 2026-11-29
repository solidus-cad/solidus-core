import { expect, test } from "@playwright/test";

const SHOTS = process.env.SPLIT_SHOTS;

test("split view: layouts, preview cells, click to activate, layout remembered", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    if (sessionStorage.getItem("split-e2e")) return;
    sessionStorage.setItem("split-e2e", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  // Pièce1: a box; then an assembly with one occurrence of it.
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await expect(status).toContainText("1 occurrence(s)");

  // Single view by default: no preview cell.
  await expect(page.locator(".split-cell.preview")).toHaveCount(0);
  const picker = page.locator(".layout-picker");
  await expect(picker).toBeVisible();

  // Two cells side by side: the assembly in the active one, the part in the other.
  await picker.click();
  await page.locator(".menu-popup.context").getByRole("button", { name: "2 vues côte à côte" }).click();
  const previews = page.locator(".split-cell.preview:not(.hidden)");
  await expect(previews).toHaveCount(1);
  await expect(previews.first().locator(".split-label")).toContainText("Pièce1");
  await page.waitForTimeout(800);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split-2v.png` });

  // Click in the preview: the part becomes active (the real viewport moves there), the assembly goes to the other cell.
  const box = (await previews.first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.75);
  await expect(page.getByRole("tab", { name: /Pièce1/ }).first()).toBeVisible();
  await expect(previews.first().locator(".split-label")).toContainText("Assemblage");
  await expect(page.locator(".tree-section-title", { hasText: "Paramètres" })).toBeVisible();

  // Four cells: the two documents, then two empty cells.
  await picker.click();
  await page.locator(".menu-popup.context").getByRole("button", { name: "4 vues" }).click();
  await expect(previews).toHaveCount(3);
  await expect(page.locator(".split-empty")).toHaveCount(2);
  await page.waitForTimeout(800);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split-4.png` });

  // Three cells, then stacked: the layout follows.
  for (const [name, n] of [["3 vues (une grande, deux petites)", 2], ["2 vues l'une au-dessus de l'autre", 1]] as const) {
    await picker.click();
    await page.locator(".menu-popup.context").getByRole("button", { name }).click();
    await expect(previews).toHaveCount(n);
  }
  await page.waitForTimeout(800);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split-2h.png` });

  // The layout is remembered.
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await expect(page.locator(".split-grid.split")).toBeVisible();
  await expect(previews).toHaveCount(1);

  // Back to a single view.
  await picker.click();
  await page.locator(".menu-popup.context").getByRole("button", { name: "Une seule vue" }).click();
  await expect(page.locator(".split-cell.preview")).toHaveCount(0);
  expect(errors.filter((e) => !/favicon|Failed to load resource/.test(e))).toEqual([]);
});
