import { expect, test, type Page } from "@playwright/test";

/**
 * Edges selectable in the part view (outside feature editing): a click near an edge of the default box selects it
 * (the status bar gives its length), Ctrl adds a second one (total length), Escape clears, and a fillet started with
 * an edge selected takes it as its element.
 */

/** Heights (px in the view) of the edges met on a vertical line through the middle of the view, by plain clicks. */
async function edgeRows(page: Page): Promise<number[]> {
  const box = (await page.locator(".viewport").boundingBox())!;
  const x = box.x + box.width / 2;
  const summary = page.getByTestId("selection-summary");
  const rows: number[] = [];
  for (let y = 60; y < box.height - 60; y += 3) {
    await page.mouse.move(x, box.y + y);
    await page.mouse.click(x, box.y + y);
    const text = (await summary.count()) ? await summary.textContent() : "";
    // One row per edge: the first height at which it is picked.
    if (/^Longueur/.test(text ?? "") && !rows.some((r) => y - r < 15)) rows.push(y);
  }
  return rows;
}

async function clickAt(page: Page, y: number, modifiers: ("Control" | "Shift")[] = []): Promise<void> {
  const box = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + y);
  await page.mouse.click(box.x + box.width / 2, box.y + y, { modifiers });
}

test("part view: edges selected, measured in the status bar, passed on to the fillet", async ({ page }) => {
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
  const summary = page.getByTestId("selection-summary");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");

  const rows = await edgeRows(page);
  expect(rows.length).toBeGreaterThanOrEqual(2);
  // A single edge: its length (box edges are straight).
  await clickAt(page, rows[0]!);
  await expect(summary).toContainText(/^Longueur [\d,]+ mm/);
  // A second edge with Ctrl: count and total length.
  await clickAt(page, rows[1]!, ["Control"]);
  await expect(summary).toContainText(/2 arête\(s\) · Longueur totale [\d,]+ mm/);
  // Ctrl again on the second one: removed, the first one stays.
  await clickAt(page, rows[1]!, ["Control"]);
  await expect(summary).toContainText(/^Longueur [\d,]+ mm/);
  // Escape clears the selection.
  await page.keyboard.press("Escape");
  await expect(summary).toHaveCount(0);

  // Fillet started with an edge selected: the edge is its element.
  await clickAt(page, rows[0]!);
  await expect(summary).toContainText(/^Longueur/);
  await page.getByRole("button", { name: "Congé", exact: true }).click();
  await expect(page.locator(".property-panel")).toContainText("1 arête(s) désignée(s)");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_EDGE_SELECT ?? "test-results/edge-select.png" });
  expect(errors).toEqual([]);
});
