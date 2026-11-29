import { expect, test, type Page } from "@playwright/test";

/** Center of the view (initial sketch origin: 1 px = 1 mm, Y up). */
async function origin(page: Page) {
  const box = (await page.locator(".viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("extrusion up to a face picked in the view", async ({ page }) => {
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

  // Block 100 × 60 × 40 from a dimensioned rectangle.
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await origin(page);
  await page.keyboard.press("r");
  await page.mouse.click(o.x, o.y);
  await page.mouse.move(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 100, o.y - 60);
  const clickCurve = async (i: number) => {
    const b = await page.evaluate((n) => document.querySelectorAll(".sk-curve")[n]!.getBoundingClientRect().toJSON() as DOMRect, i);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  };
  await page.keyboard.press("s");
  for (const [i, v] of [[0, "100"], [1, "60"]] as const) {
    await clickCurve(i);
    await page.getByRole("button", { name: "Cote intelligente", exact: true }).click();
    await page.locator(".sk-dim-input").fill(v);
    await page.locator(".sk-dim-input").press("Enter");
  }
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await panel.getByLabel("Longueur", { exact: false }).last().fill("40");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");

  // Ø20 circle on the bottom plane, under the middle of the block.
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const p = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = p.x + p.width / 2;
  const oy = p.y + p.height / 2;
  await page.keyboard.press("c");
  await page.mouse.click(ox + 50, oy - 30);
  await page.mouse.click(ox + 60, oy - 30);
  await page.keyboard.press("Escape");
  // Ø4 whatever the scale of the view (the camera framed the block).
  await page.keyboard.press("s");
  const c = await page.evaluate(() => {
    const curves = [...document.querySelectorAll(".sk-curve")].filter((e) => !e.classList.contains("projected"));
    return curves.at(-1)!.getBoundingClientRect().toJSON() as DOMRect;
  });
  await page.mouse.click(c.x + c.width, c.y + c.height / 2);
  await page.getByRole("button", { name: "Cote intelligente", exact: true }).click();
  await page.locator(".sk-dim-input").fill("4");
  await page.locator(".sk-dim-input").press("Enter");
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();

  // Remove material up to the top face, picked in the view (top view: the first face under the pointer).
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await panel.getByLabel("Opération").selectOption("cut");
  await panel.getByLabel("Limite").selectOption("upToFace");
  await expect(panel).toContainText("Face d'arrivée");
  // Depth and direction come from the face: their fields are hidden.
  await expect(panel.getByRole("textbox", { name: "Longueur" })).toHaveCount(0);
  await expect(panel.getByLabel("Inverser le sens")).toHaveCount(0);
  await page.mouse.click(ox + 15, oy - 10);
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  // Ø4 hole through the 40 mm: 240 − π × 2² × 40 / 1000 = 239,50 cm³.
  await expect(status).toContainText("Volume 239,5");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  await page.screenshot({ path: process.env.SHOT_UPTO ?? "test-results/uptoface.png" });
  expect(errors).toEqual([]);
});
