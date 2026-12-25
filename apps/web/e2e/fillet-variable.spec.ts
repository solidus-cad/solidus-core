import { expect, test } from "@playwright/test";

/**
 * Variable fillet: an edge of the default box picked in the view, radius 2 at the start and 6 at the end, then two
 * intermediate radii pasted into the table as if copied from a spreadsheet.
 */
test("fillet: variable radius with intermediate radii pasted into the table", async ({ page }) => {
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
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");

  await page.getByRole("button", { name: "Congé", exact: true }).click();
  await expect(panel).toContainText("0 arête(s) désignée(s)");
  const box = (await page.locator(".viewport").boundingBox())!;
  const x = box.x + box.width / 2;
  let found = false;
  for (let y = box.y + 60; y < box.y + box.height - 60 && !found; y += 3) {
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    found = (await panel.textContent())!.includes("1 arête(s)");
  }
  expect(found).toBe(true);

  await panel.getByLabel("Évolution le long de l'arête").selectOption("variable");
  await panel.getByRole("textbox", { name: "Rayon mm", exact: true }).fill("2");
  await panel.getByLabel("Rayon à l'extrémité la plus éloignée de l'origine").fill("6");
  await expect(panel).toContainText("Rayons intermédiaires");
  // A row, then cells pasted from a spreadsheet (tabs, decimal comma, title row): two rows filled from the first cell.
  await panel.getByRole("button", { name: "+ Ligne" }).click();
  await panel.getByLabel("Position 1").evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "Position\tRayon\n25\t3,5\n75\t5\n");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(panel.locator(".table-row")).toHaveCount(2);
  await expect(panel.getByLabel("Rayon 1", { exact: true })).toHaveValue("3.5");
  await expect(panel.getByLabel("Position 2")).toHaveValue("75");
  await expect(panel).toContainText("2 ligne(s) collée(s).");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  // Removed (1 − π/4)·r²·L with r between 2 and 6 and L between 40 and 100 mm.
  const v = await volume();
  expect(v).toBeLessThan(240 - (1 - Math.PI / 4) * 4 * 40 / 1000);
  expect(v).toBeGreaterThan(240 - (1 - Math.PI / 4) * 36 * 100 / 1000);
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_FILLET ?? "test-results/fillet-variable.png" });
  expect(errors).toEqual([]);
});
