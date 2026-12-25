import { expect, test, type Page } from "@playwright/test";

/** Center of the view (initial sketch origin: 1 px = 1 mm, Y up). */
async function origin(page: Page) {
  const box = (await page.locator(".viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("sketch blocks: a rod block inserted twice, constrained into a slider-crank, dragged", async ({ page }) => {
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
  const panel = page.locator(".property-panel");
  const ov = (await page.locator(".sketch-overlay").boundingBox())!;
  /** Sketch points in sketch coordinates (mm, Y up), by identifier. */
  const points = async () => {
    const raw = await page.evaluate(() => [...document.querySelectorAll(".sk-point")].map((c) => ({ id: c.getAttribute("data-id") ?? "", x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")) })));
    const o0 = raw.find((p) => p.id === "O")!;
    return raw.map((p) => ({ id: p.id, x: p.x - o0.x, y: o0.y - p.y }));
  };
  const near = async (x: number, y: number, tol = 1.5) => (await points()).filter((p) => Math.hypot(p.x - x, p.y - y) < tol);
  const screen = (x: number, y: number) => ({ x: o.x + x, y: o.y - y });
  expect(ov.width).toBeGreaterThan(0);

  // The rod: one horizontal line of 100 mm.
  await page.mouse.click(o.x + 50, o.y - 50);
  await page.mouse.click(o.x + 150, o.y - 50);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(o.x + 80, o.y - 50);
  await expect(page.locator(".sk-curve.selected")).toHaveCount(1);

  // Block from the selection, insertion point on its left end: the line becomes its first instance (3 dof, rigid).
  await page.getByRole("button", { name: "Bloc", exact: true }).click();
  await expect(panel).toContainText("cliquez sur son point d'insertion");
  await page.mouse.click(o.x + 50, o.y - 50);
  const rows = page.getByTestId("block-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("×1");
  await expect(panel).toContainText("3 degré(s) de liberté");

  // Second instance (construction), then scaled ×2: the connecting rod.
  await rows.first().getByTestId("block-insert").click();
  await page.mouse.click(o.x + 50, o.y - 150);
  await expect(rows.first()).toContainText("×2");
  await expect(panel).toContainText("6 degré(s) de liberté");
  await page.mouse.click(o.x + 80, o.y - 150);
  await expect(page.getByTestId("block-instance")).toBeVisible();
  await page.getByTestId("block-scale").fill("2");
  await page.getByTestId("block-scale").press("Enter");
  await expect.poll(async () => (await near(250, 150)).length).toBeGreaterThan(0);

  const coincident = async (a: { x: number; y: number }, b: { x: number; y: number }) => {
    await page.keyboard.press("Escape");
    await page.mouse.click(a.x, a.y);
    await page.keyboard.down("Shift");
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up("Shift");
    await page.getByRole("button", { name: "Coïncidence", exact: true }).click();
  };
  // Points followed by identifier: crank pin, rod start and rod end.
  const crankEnd = (await near(150, 50))[0]!;
  const rodStart = (await near(50, 150)).find((p) => !p.id.endsWith("/@"))!;
  const rodEnd = (await near(250, 150))[0]!;
  expect(crankEnd && rodStart && rodEnd).toBeTruthy();
  const at = async (id: string) => {
    const p = (await points()).find((q) => q.id === id)!;
    return screen(p.x, p.y);
  };
  // Crank pivot on the origin.
  await coincident(screen(50, 50), screen(0, 0));
  await expect(panel).toContainText("4 degré(s) de liberté");
  // Rod start on the crank pin.
  await coincident(await at(rodStart.id), await at(crankEnd.id));
  await expect(panel).toContainText("2 degré(s) de liberté");
  // Rod end on the horizontal axis: a slider. One degree of freedom left, the crank angle.
  await coincident(await at(rodEnd.id), { x: o.x - 300, y: o.y + 1 });
  await expect(panel).toContainText("1 degré(s) de liberté");
  await expect(panel).not.toContainText("surcontrainte");

  // Drag the crank pin up to 90°: the rod follows, its end slides on the axis to √(200² − 100²).
  const pin = (await points()).find((p) => p.id === crankEnd.id)!;
  await page.keyboard.press("Escape");
  const from = screen(pin.x, pin.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    const a = (Math.atan2(pin.y, pin.x) * (12 - i)) / 12 + (Math.PI / 2) * (i / 12);
    await page.mouse.move(o.x + 100 * Math.cos(a), o.y - 100 * Math.sin(a), { steps: 2 });
  }
  await page.mouse.up();
  const after = await points();
  const pinAfter = after.find((p) => p.id === crankEnd.id)!;
  const endAfter = after.find((p) => p.id === rodEnd.id)!;
  expect(Math.hypot(pinAfter.x, pinAfter.y)).toBeCloseTo(100, 0);
  expect(pinAfter.y).toBeGreaterThan(95);
  expect(Math.abs(endAfter.y)).toBeLessThan(0.5);
  expect(Math.hypot(endAfter.x - pinAfter.x, endAfter.y - pinAfter.y)).toBeCloseTo(200, 0);
  await expect(panel).toContainText("1 degré(s) de liberté");

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});
