import { expect, test, type Page } from "@playwright/test";

/** Center of the view (initial sketch origin: 1 px = 1 mm, Y up). */
async function origin(page: Page) {
  const box = (await page.locator(".viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page: Page, a: { x: number; y: number }, b: { x: number; y: number }) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

test("sketch: rectangle selection (window and crossing), then mirror about the vertical axis", async ({ page }) => {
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

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);

  // Triangle to the right of the vertical axis, closed on its first point.
  await page.mouse.click(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 140, o.y - 40);
  await page.mouse.click(o.x + 100, o.y - 120);
  await page.mouse.click(o.x + 60, o.y - 40);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Sélection", exact: true })).toHaveAttribute("aria-pressed", "true");
  const curves = page.locator(".sk-curve:not(.external)");
  await expect(curves).toHaveCount(3);
  const selected = page.locator(".sk-curve.selected");

  // Crossing (right to left): only the bottom line is touched; window (left to right) of the same area: nothing inside.
  await drag(page, { x: o.x + 125, y: o.y - 30 }, { x: o.x + 85, y: o.y - 50 });
  await expect(selected).toHaveCount(1);
  await drag(page, { x: o.x + 85, y: o.y - 50 }, { x: o.x + 125, y: o.y - 30 });
  await expect(selected).toHaveCount(0);
  // Window around the whole triangle: its three lines (and their points).
  await drag(page, { x: o.x + 40, y: o.y - 140 }, { x: o.x + 160, y: o.y - 20 });
  await expect(selected).toHaveCount(3);

  // Mirror: the selection is kept, the axis is picked in the view, preview, then applied.
  await page.getByRole("button", { name: "Symétrie", exact: true }).click();
  const panel = page.getByTestId("sketch-mirror");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("À désigner");
  await expect(page.getByRole("button", { name: "Appliquer la symétrie" })).toBeDisabled();
  await page.mouse.click(o.x, o.y - 200);
  await expect(panel).toContainText("Choisi");
  await expect(page.locator(".sk-axis.mirror-axis")).toHaveCount(1);
  await expect(page.locator(".sk-preview.mirror")).toHaveCount(1);
  await page.getByRole("button", { name: "Appliquer la symétrie" }).click();
  await expect(panel).toHaveCount(0);
  await expect(curves).toHaveCount(6);
  // One symmetry constraint per mirrored point (badge on both points).
  await expect(page.locator(".sk-badge", { hasText: "⇋" })).toHaveCount(6);
  await expect(page.locator(".property-panel")).toContainText("2 contour(s) fermé(s)");

  // The copy follows the original: same degrees of freedom as the triangle alone (5, its base is horizontal).
  await expect(page.locator(".property-panel")).toContainText("5 degré(s) de liberté");

  // Mirror with a line drawn in the sketch as axis, elements picked by clicking.
  await page.getByRole("button", { name: "Symétrie", exact: true }).click();
  await expect(panel).toContainText("0 élément(s)");
  await page.mouse.click(o.x + 100, o.y - 40); // bottom line of the triangle
  await expect(panel).toContainText("1 élément(s)");
  await panel.getByRole("button", { name: /Axe de symétrie/ }).click();
  await page.mouse.click(o.x + 120, o.y - 80); // right side of the triangle
  await page.getByRole("button", { name: "Appliquer la symétrie" }).click();
  await expect(curves).toHaveCount(7);

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("sketch: with a drawing tool, a click on a curve switches back to the selection; a point stays a starting point", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);
  const lineBtn = page.getByRole("button", { name: "Ligne", exact: true });
  const selectBtn = page.getByRole("button", { name: "Sélection", exact: true });

  await page.mouse.click(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 160, o.y - 40);
  await page.keyboard.press("Escape"); // polyline ended, Line tool still active
  await expect(lineBtn).toHaveAttribute("aria-pressed", "true");

  // Click on the end point: a new line starts there (tool kept).
  await page.mouse.click(o.x + 160, o.y - 40);
  await page.mouse.click(o.x + 160, o.y - 120);
  await page.keyboard.press("Escape");
  await expect(lineBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sk-curve")).toHaveCount(2);

  // Click on a line (away from its midpoint, which starts a drawing): selection tool, line selected, nothing drawn.
  await page.mouse.click(o.x + 85, o.y - 40);
  await expect(selectBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sk-curve.selected")).toHaveCount(1);
  await expect(page.locator(".sk-curve")).toHaveCount(2);

  // Same with the circle tool on the vertical line.
  await page.getByRole("button", { name: "Cercle", exact: true }).click();
  await page.mouse.click(o.x + 160, o.y - 60);
  await expect(selectBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sk-curve.selected")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("sketch: trim a circle at its tangency points with two lines, without redundant constraints", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);
  const status = page.locator(".sk-status");

  // Circle of radius 50 centred at (0, 100), two horizontal lines near its top and bottom.
  await page.getByRole("button", { name: "Cercle", exact: true }).click();
  await page.mouse.click(o.x, o.y - 100);
  await page.mouse.click(o.x + 50, o.y - 100);
  await page.getByRole("button", { name: "Ligne", exact: true }).click();
  await page.mouse.click(o.x - 120, o.y - 154);
  await page.mouse.click(o.x + 120, o.y - 154);
  await page.keyboard.press("Escape");
  await page.mouse.click(o.x - 120, o.y - 46);
  await page.mouse.click(o.x + 120, o.y - 46);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // Tangency of each line with the circle (line selected, then the circle with Shift).
  for (const y of [-154, -46]) {
    await page.mouse.click(o.x + 100, o.y + y);
    await page.keyboard.down("Shift");
    await page.mouse.click(o.x - 50, o.y - 100);
    await page.keyboard.up("Shift");
    await page.getByRole("button", { name: "Tangente", exact: true }).click();
  }
  await expect(page.locator(".sk-badge", { hasText: "T" })).toHaveCount(4);
  await expect(status).not.toContainText("conflit");

  // Trim the left half of the circle: cut at the two contact points.
  await page.getByRole("button", { name: "Ajuster", exact: true }).click();
  await page.mouse.click(o.x - 50, o.y - 100);
  await expect(page.locator(".sk-curve")).toHaveCount(3);
  await expect(status).not.toContainText("conflit");
  await expect(status).not.toContainText("échec");
  // The arc keeps its contacts: the right half remains (width = radius, about 54 once the tangencies are solved).
  const widths = await page.evaluate(() => [...document.querySelectorAll(".sk-curve")].map((p) => (p as SVGPathElement).getBBox().width));
  expect(widths.filter((w) => w > 45 && w < 60)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("sketch: Construction on a selection puts everything in construction first, then everything back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);
  const construction = page.getByRole("button", { name: "Construction", exact: true });
  const cons = page.locator(".sk-curve.construction");

  // Two parallel lines; the first one alone in construction.
  await page.mouse.click(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 160, o.y - 40);
  await page.keyboard.press("Escape");
  await page.mouse.click(o.x + 60, o.y - 80);
  await page.mouse.click(o.x + 160, o.y - 80);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(o.x + 110, o.y - 40);
  await construction.click();
  await expect(cons).toHaveCount(1);

  // Mixed selection (rectangle around both): everything in construction, then everything back to normal.
  await drag(page, { x: o.x + 40, y: o.y - 100 }, { x: o.x + 180, y: o.y - 20 });
  await expect(page.locator(".sk-curve.selected")).toHaveCount(2);
  await construction.click();
  await expect(cons).toHaveCount(2);
  await construction.click();
  await expect(cons).toHaveCount(0);
  await expect(construction).toHaveAttribute("aria-pressed", "false"); // the drawing mode was not switched on

  // Without a selection: the construction mode for the next drawings.
  await page.keyboard.press("Escape");
  await construction.click();
  await expect(construction).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});
