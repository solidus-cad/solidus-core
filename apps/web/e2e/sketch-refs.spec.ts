import { expect, test } from "@playwright/test";

test("angular dimension to an edge of the model (external reference, not imported)", async ({ page }) => {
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

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  // "Dimensions" and "Tools" groups stacked over several lines.
  await expect(page.locator(".ribbon-buttons.stacked", { hasText: "Cote angulaire" })).toHaveCount(1);
  await expect(page.locator(".ribbon-buttons.stacked", { hasText: "Ajuster" })).toHaveCount(1);

  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  // Inclined line above the box.
  await page.keyboard.press("l");
  await page.mouse.click(ox + 60, oy - 120);
  await page.mouse.click(ox + 160, oy - 60);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve")).toHaveCount(1);

  // Angular dimension: the line, then the front edge of the box (y = 0), which is not in the sketch.
  await page.getByRole("button", { name: "Cote angulaire" }).click();
  await page.mouse.click(ox + 110, oy - 90);
  await page.mouse.click(ox + 40, oy);
  await expect(page.locator(".sk-curve.external")).toHaveCount(1);
  const input = page.locator(".sk-dim-input");
  await expect(input).toBeVisible();
  await input.fill("45");
  await input.press("Enter");
  await expect(page.locator(".sk-dim-label", { hasText: "45°" })).toBeVisible();
  await expect(page.locator(".sk-dim-arc")).toHaveCount(1);

  // The external reference disappears with the dimension that uses it.
  await page.keyboard.press("Escape");
  await page.locator(".sk-dim-label", { hasText: "45°" }).click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".sk-dim-label")).toHaveCount(0);
  await expect(page.locator(".sk-curve.external")).toHaveCount(0);
  await expect(page.locator(".sk-curve")).toHaveCount(1);

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("dimension to the center of a circular edge of the model", async ({ page }) => {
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
  // Hole of radius 15 at the center of the box (100 × 60).
  await page.getByRole("button", { name: "Cylindre" }).click();
  const panel = page.locator(".property-panel");
  await panel.getByLabel("Opération").selectOption("cut");
  await panel.getByLabel("Position X").fill("50");
  await panel.getByLabel("Position Y").fill("30");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).not.toContainText("Volume 240 cm³");

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  // View scale: horizontal line of 200 px below the box, dimensioned.
  await page.keyboard.press("l");
  await page.mouse.click(ox, oy + 60);
  await page.mouse.click(ox + 200, oy + 60);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(ox + 100, oy + 60);
  await page.getByRole("button", { name: "Cote intelligente", exact: true }).click();
  const input = page.locator(".sk-dim-input");
  const mmPerPx = Number(await input.inputValue()) / 200;
  await input.press("Escape");
  const toPx = (x: number, y: number) => ({ x: ox + x / mmPerPx, y: oy - y / mmPerPx });

  // Hover over the hole edge: its center appears, then dimension it relative to the left point of the line.
  await page.getByRole("button", { name: "Cote horizontale" }).click();
  const edge = toPx(65, 30);
  await page.mouse.move(edge.x, edge.y);
  await expect(page.locator(".sk-ext-center")).toHaveCount(1);
  const c = toPx(50, 30);
  await page.mouse.click(ox, oy + 60);
  await page.mouse.click(c.x, c.y);
  await expect(page.locator(".sk-point.external")).toHaveCount(1);
  // The left point is snapped to the vertical axis (x already fixed): the dimension is added as a reference dimension, in parentheses.
  await expect(page.locator(".sk-dim-label", { hasText: /^\(50\)$/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("drawing tools snap onto the edges and vertices of the model (coincidence constraints)", async ({ page }) => {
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

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  // View scale: horizontal line of 200 px below the box, dimensioned.
  await page.keyboard.press("l");
  await page.mouse.click(ox, oy + 60);
  await page.mouse.click(ox + 200, oy + 60);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(ox + 100, oy + 60);
  await page.getByRole("button", { name: "Cote intelligente", exact: true }).click();
  const input = page.locator(".sk-dim-input");
  const mmPerPx = Number(await input.inputValue()) / 200;
  await input.press("Escape");
  await page.keyboard.press("Escape");
  const toPx = (x: number, y: number) => ({ x: ox + x / mmPerPx, y: oy - y / mmPerPx });
  const badges = page.locator(".sk-badge", { hasText: "•" });
  const before = await badges.count();

  // Line tool: hovering over the back edge of the box (y = 60) highlights it; the point clicked there lies on it.
  await page.keyboard.press("l");
  const onEdge = toPx(40, 61);
  await page.mouse.move(onEdge.x, onEdge.y);
  await expect(page.locator(".sk-ext-hover:not(.dot)")).toHaveCount(1);
  await page.mouse.click(onEdge.x, onEdge.y);
  const free = toPx(70, 90);
  await page.mouse.move(free.x, free.y);
  await expect(page.locator(".sk-ext-hover")).toHaveCount(0);
  await page.mouse.click(free.x, free.y);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve.external")).toHaveCount(1);
  await expect(badges).toHaveCount(before + 1);

  // Free corner of the box (on the horizontal axis): highlighted as a point, the end of the line is the external vertex itself.
  const extPoints = page.locator(".sk-point.external");
  const pointsBefore = await extPoints.count();
  const corner = toPx(100, 0);
  await page.mouse.move(corner.x + 2, corner.y + 2);
  await expect(page.locator(".sk-ext-hover.dot")).toHaveCount(1);
  await page.mouse.click(corner.x + 2, corner.y + 2);
  await page.mouse.click(free.x + 40, free.y);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(extPoints).toHaveCount(pointsBefore + 1);
  await expect(page.locator(".sk-curve:not(.external)")).toHaveCount(3);

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("midpoints of the lines, of the sketch and of the model edges, are shown and snapped to", async ({ page }) => {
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

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  // Horizontal line of 200 px below the box, dimensioned to get the view scale.
  await page.keyboard.press("l");
  await page.mouse.click(ox, oy + 60);
  await page.mouse.click(ox + 200, oy + 60);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(ox + 50, oy + 60);
  await page.getByRole("button", { name: "Cote intelligente", exact: true }).click();
  const input = page.locator(".sk-dim-input");
  const mmPerPx = Number(await input.inputValue()) / 200;
  await input.press("Escape");
  await page.keyboard.press("Escape");
  const toPx = (x: number, y: number) => ({ x: ox + x / mmPerPx, y: oy - y / mmPerPx });
  const mark = page.locator(".sk-mid-mark");
  const mids = page.locator(".sk-badge", { hasText: "M" });

  // Line tool over the sketch line: its midpoint is shown, filled once the cursor is on it.
  await page.keyboard.press("l");
  await page.mouse.move(ox + 40, oy + 60);
  await expect(mark).toHaveCount(1);
  await expect(page.locator(".sk-mid-mark.on")).toHaveCount(0);
  await page.mouse.move(ox + 101, oy + 61);
  await expect(page.locator(".sk-mid-mark.on")).toHaveCount(1);
  // Clicked there, the line starts at the midpoint (constraint) instead of selecting the line.
  await page.mouse.click(ox + 101, oy + 61);
  await page.mouse.click(ox + 101, oy + 140);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve:not(.external)")).toHaveCount(2);
  await expect(mids).toHaveCount(1);

  // Back edge of the box (y = 60, x from 0 to 100): midpoint (50, 60) shown and snapped to.
  const onEdge = toPx(20, 60);
  await page.mouse.move(onEdge.x, onEdge.y);
  await expect(mark).toHaveCount(1);
  const mid = toPx(50, 60);
  await page.mouse.move(mid.x + 2, mid.y + 1);
  await expect(page.locator(".sk-mid-mark.on")).toHaveCount(1);
  await page.mouse.click(mid.x + 2, mid.y + 1);
  const free = toPx(50, 100);
  await page.mouse.click(free.x + 30, free.y);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve.external")).toHaveCount(1);
  await expect(mids).toHaveCount(2);

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("midpoint of an arc: shown, snapped to, held by the solver when the arc changes", async ({ page }) => {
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
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  // Arc centred at (200, 0) px from the origin, radius 100 px, counter-clockwise from the right to the left: top half.
  await page.keyboard.press("a");
  const cx = ox + 200;
  const cy = oy - 40;
  await page.mouse.click(cx, cy);
  await page.mouse.click(cx + 100, cy);
  await page.mouse.click(cx - 100, cy);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve")).toHaveCount(1);

  // Point tool over the arc: midpoint shown at the top, filled on it.
  await page.getByRole("button", { name: "Point", exact: true }).click();
  const mark = page.locator(".sk-mid-mark");
  await page.mouse.move(cx + 71, cy - 71);
  await expect(mark).toHaveCount(1);
  await page.mouse.move(cx + 2, cy - 99);
  await expect(page.locator(".sk-mid-mark.on")).toHaveCount(1);
  await page.mouse.click(cx + 2, cy - 99);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-badge", { hasText: "M" })).toHaveCount(1);
  // The point sits on the top of the arc (snapped and solved), within a pixel.
  const top = async () =>
    page.evaluate(() => {
      const pts = [...document.querySelectorAll(".sk-point:not(.origin)")].map((e) => e.getBoundingClientRect());
      const p = pts.reduce((a, b) => (b.y < a.y ? b : a));
      return { x: p.x + p.width / 2, y: p.y + p.height / 2 };
    });
  const t1 = await top();
  expect(Math.abs(t1.x - cx)).toBeLessThan(1.5);
  expect(Math.abs(t1.y - (cy - 100))).toBeLessThan(1.5);

  // Moving the end of the arc: the point follows the new middle (no conflict).
  await page.keyboard.press("s");
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 60, cy + 40, { steps: 5 });
  await page.mouse.move(cx, cy + 100, { steps: 5 });
  await page.mouse.up();
  // The arc moved (the solver may also move its centre): the point is still its middle, on the circle and
  // equidistant from the two ends.
  const held = await page.evaluate(() => {
    const ps = [...document.querySelectorAll(".sk-point:not(.origin)")].map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
    const near = (a: number, b: number) => Math.abs(a - b) < 1.5;
    if (ps.length !== 4) return false;
    for (let c = 0; c < 4; c++)
      for (let m = 0; m < 4; m++) {
        if (m === c) continue;
        const [a, b] = [0, 1, 2, 3].filter((i) => i !== c && i !== m).map((i) => ps[i]!);
        const C = ps[c]!;
        const M = ps[m]!;
        if (near(d(C, a!), d(C, b!)) && near(d(C, a!), d(C, M)) && near(d(M, a!), d(M, b!))) return true;
      }
    return false;
  });
  expect(held).toBe(true);
  const t2 = await top();
  expect(Math.hypot(t2.x - t1.x, t2.y - t1.y)).toBeGreaterThan(5);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("quadrants of a circle: four marks, snapped to, held by the solver when the circle changes", async ({ page }) => {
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
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const cx = o.x + o.width / 2 + 200;
  const cy = o.y + o.height / 2 - 40;
  // Circle centred at (200, 40) px from the origin, radius 100 px.
  await page.keyboard.press("c");
  await page.mouse.click(cx, cy);
  await page.mouse.click(cx + 100, cy);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve")).toHaveCount(1);

  // Point tool over the circle: its four quadrants are marked, the bottom one (Y−) filled near it.
  await page.getByRole("button", { name: "Point", exact: true }).click();
  await page.mouse.move(cx + 71, cy - 71);
  await expect(page.locator(".sk-quad-mark")).toHaveCount(4);
  await page.mouse.move(cx + 3, cy + 99);
  await expect(page.locator(".sk-quad-mark.on")).toHaveCount(1);
  await page.mouse.click(cx + 3, cy + 99);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-badge", { hasText: "⊕" })).toHaveCount(1);

  /** Centre and quadrant point (screen): the centre is the point closest to the middle of the circle's box. */
  const pointsNow = () =>
    page.evaluate(() => {
      const ps = [...document.querySelectorAll(".sk-point:not(.origin)")].map((e) => {
        const r = e.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      return ps.sort((a, b) => a.y - b.y);
    });
  let [c, q] = await pointsNow();
  expect(Math.abs(q!.x - c!.x)).toBeLessThan(1.5);
  expect(Math.abs(q!.y - (c!.y + 100))).toBeLessThan(1.5);

  // Dragging the circle bigger: the point stays at its bottom, below the centre.
  await page.keyboard.press("s");
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 130, cy, { steps: 5 });
  await page.mouse.move(cx - 150, cy, { steps: 5 });
  await page.mouse.up();
  [c, q] = await pointsNow();
  expect(Math.abs(q!.x - c!.x)).toBeLessThan(1.5);
  expect(q!.y - c!.y).toBeGreaterThan(110);
  expect(errors).toEqual([]);
});
