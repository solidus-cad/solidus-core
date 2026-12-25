import { expect, test } from "@playwright/test";

/**
 * Pull: a jug (cylinder hollowed afterwards) whose handle is a 12 × 6 section of the YZ plane pulled in three
 * segments (out, bend down, bend back toward the body) and closed on the outer face of the jug.
 */
test("pull: jug handle in three segments closed on the body", async ({ page }) => {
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

  // Handle section 20 × 10 centred on the origin of the YZ plane (sketch x = Y, y = Z): the jug is placed around it.
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  await panel.locator("select").first().selectOption("YZ");
  // The camera turns to the new plane: the origin is read once it has stopped.
  await page.waitForTimeout(1000);
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  // Tools by their buttons: the focus is still in the plane list (shortcuts would not reach the sketch).
  await page.getByRole("button", { name: "Rectangle centré", exact: true }).click();
  await page.mouse.click(ox, oy);
  await page.mouse.move(ox + 30, oy - 15);
  await page.mouse.click(ox + 40, oy - 20);
  await page.getByRole("button", { name: "Sélection", exact: true }).click();
  // Sides of the rectangle (the centred rectangle also draws a construction diagonal): a horizontal one, a vertical one.
  const side = async (horizontal: boolean) => {
    const boxes = await page.evaluate(() =>
      [...document.querySelectorAll(".sk-curve:not(.projected)")].map((e) => e.getBoundingClientRect().toJSON() as DOMRect),
    );
    return boxes.find((b) => (horizontal ? b.height < 6 && b.width > 6 : b.width < 6 && b.height > 6))!;
  };
  for (const [horizontal, v] of [[true, "20"], [false, "10"]] as const) {
    // Read again each time: the previous dimension resized the rectangle.
    const b = await side(horizontal);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.getByRole("button", { name: "Cote intelligente", exact: true }).click();
    await page.locator(".sk-dim-input").fill(v);
    await page.locator(".sk-dim-input").press("Enter");
  }
  await expect(panel).toContainText("Totalement contrainte");
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();

  // Jug body: cylinder R40 × 100 whose wall crosses the origin (axis x = −38, from z = −80): solid for now, the
  // handle starts inside it.
  await page.getByRole("button", { name: "Cylindre" }).click();
  await panel.getByLabel("Rayon").fill("40");
  await panel.getByLabel("Hauteur").fill("100");
  await panel.getByLabel("Position X").fill("-38");
  await panel.getByLabel("Position Z").fill("-80");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");

  // Pull: out 60 mm along +X, bend 90° down (R10) then 30 mm, bend 90° back toward the body, up to its outer face.
  await page.getByRole("button", { name: "Tirer", exact: true }).click();
  await expect(panel).toContainText("Segments");
  await panel.getByRole("combobox", { name: "Segments", exact: true }).selectOption("3");
  await panel.getByLabel("Segment 1 : longueur").fill("60");
  await panel.getByLabel("Segment 2 : direction du coude").fill("-90");
  await panel.getByLabel("Segment 2 : longueur").fill("30");
  await panel.getByLabel("Segment 3 : direction du coude").fill("-90");
  await panel.getByLabel("Fin du dernier segment").selectOption("upToFace");
  await expect(panel).toContainText("Face d'arrivée du dernier segment");
  // The length of the last segment comes from the face: its field is hidden.
  await expect(panel.getByLabel("Segment 3 : longueur")).toHaveCount(0);
  // Front view (focus out of the fields first): the middle of the view is the side of the jug.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+1");
  await page.waitForTimeout(400);
  const vp = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.click(vp.x + vp.width / 2 - 20, vp.y + vp.height / 2);
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);

  // Hollowed afterwards: R36 from z = 5 (removes the start of the handle inside the jug).
  await page.getByRole("button", { name: "Cylindre" }).click();
  await panel.getByLabel("Opération").selectOption("cut");
  await panel.getByLabel("Rayon").fill("36");
  await panel.getByLabel("Hauteur").fill("100");
  await panel.getByLabel("Position X").fill("-38");
  await panel.getByLabel("Position Z").fill("-75");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error, .tree-row .error")).toHaveCount(0);

  // Jug alone: π (40² × 100 − 36² × 95) = 115,9 cm³; the handle (200 mm²) adds ~39 cm³ (path ≈ 58 + 23,6 + 30 + 23,6 + 58 mm).
  const volume = Number((await status.textContent())!.match(/Volume ([\d,]+) cm³/)![1]!.replace(",", "."));
  expect(volume).toBeGreaterThan(148);
  expect(volume).toBeLessThan(160);

  await page.keyboard.press("Shift+7");
  await page.waitForTimeout(600);
  await page.locator(".viewport").screenshot({ path: process.env.SHOT_PULL ?? "test-results/pull-jug.png" });
  expect(errors).toEqual([]);
});
