import { expect, test } from "@playwright/test";

/** Pattern from a table: a 20 × 20 × 10 box copied at two positions pasted from a CSV (one turned by 45°). */
test("table pattern: positions pasted from a CSV", async ({ page }) => {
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
  await panel.getByLabel("Largeur (X)").fill("20");
  await panel.getByLabel("Profondeur (Y)").fill("20");
  await panel.getByLabel("Hauteur (Z)").fill("10");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 4 cm³");

  await page.getByRole("button", { name: "Sur tableau", exact: true }).click();
  await expect(panel).toContainText("Positions des copies");
  await panel.getByLabel("Fonction à répéter").selectOption({ label: "Boîte1" });
  await panel.getByRole("button", { name: "+ Ligne" }).click();
  // French CSV (semicolons): X;Y;Z;Rotation, the first copy without rotation.
  await panel.getByLabel("X 1", { exact: true }).evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "X;Y;Z;Rotation\r\n30;0;0\r\n60;0;0;45\r\n");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(panel.locator(".table-row")).toHaveCount(2);
  await expect(panel.getByLabel("Rotation 2")).toHaveValue("45");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  expect(await volume()).toBeCloseTo(12, 1);

  // A third row typed by hand, with an expression.
  await page.locator(".tree-row", { hasText: "Répétition sur tableau" }).first().dblclick();
  await panel.getByRole("button", { name: "+ Ligne" }).click();
  await panel.getByLabel("X 3", { exact: true }).fill("0");
  await panel.getByLabel("X 3", { exact: true }).press("Tab");
  await panel.getByLabel("Y 3", { exact: true }).fill("15*2");
  await panel.getByLabel("Y 3", { exact: true }).press("Tab");
  await panel.getByLabel("Z 3", { exact: true }).fill("0");
  await panel.getByLabel("Z 3", { exact: true }).press("Tab");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  expect(await volume()).toBeCloseTo(16, 1);
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_TABLE ?? "test-results/table-pattern.png" });
  expect(errors).toEqual([]);
});
