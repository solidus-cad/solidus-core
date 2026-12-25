import { expect, test } from "@playwright/test";

/**
 * Named exploded view made of steps: step created from the selection, direction and distance, order, trails;
 * reused for a drawing (flattenExploded) and replayed from the Motion workbench. Positions of the document unchanged.
 */
test("assembly: exploded view with steps, reused by drawings and Motion", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/?exemple=cardan");
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double", { timeout: 60_000 });
  await expect(page.locator(".tree-row", { hasText: "Croisillon" }).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  const matrices = () =>
    page.evaluate(async () => {
      const w = (await import("/src/workspace.ts")).ws;
      return JSON.stringify(w.asm?.components.map((c) => c.matrix.map((x) => Math.round(x * 1e4) / 1e4 || 0)));
    });
  const before = await matrices();

  await page.locator(".ribbon-btn", { hasText: "Éclaté" }).click();
  await page.locator(".explode-controls select.explode-view").selectOption("+");
  const panel = page.getByTestId("explode-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Aucune étape");
  // Quick-explode settings hidden for a named view.
  await expect(page.locator(".explode-controls .explode-axis")).toHaveCount(0);

  // Step 1: the first cross piece, along -Z, 80 mm.
  await page.locator(".tree-row", { hasText: "Croisillon" }).first().click();
  await page.getByTestId("explode-add-step").click();
  const step = page.getByTestId("explode-step");
  await expect(step).toHaveCount(1);
  await step.first().locator("select").selectOption("-z");
  const dist = step.first().locator(".explode-step-distance");
  await dist.fill("80");
  await dist.press("Enter");
  // Step 2: another part, radial.
  await page.locator(".tree-row", { hasText: "Arbre" }).first().click();
  await page.getByTestId("explode-add-step").click();
  await expect(step).toHaveCount(2);
  await step.nth(1).locator("select").selectOption("radial");
  // Order: step 2 moved up, then back down.
  await step.nth(1).getByTitle("Monter").click();
  await expect(step.first()).toContainText("Arbre");
  await step.first().getByTitle("Descendre").click();
  await expect(step.first()).toContainText("Croisillon");

  const doc = await page.evaluate(async () => {
    const w = (await import("/src/workspace.ts")).ws;
    const v = w.asm!.explodedViews![0]!;
    return { name: v.name, steps: v.steps.map((s) => ({ dir: s.direction, d: s.distance, n: s.components.length })) };
  });
  expect(doc.name).toBe("Éclaté 1");
  expect(doc.steps[0]).toEqual({ dir: [0, 0, -1], d: 80, n: 1 });
  expect(doc.steps[1]!.dir).toBe("radial");

  // Drawing: the parts of the named view are offset (step 1: 80 mm along -Z).
  const offset = await page.evaluate(async () => {
    const { flattenExploded } = await import("/src/assembly/explode.ts");
    const { flattenAssembly, ws } = await import("/src/workspace.ts");
    const a = ws.asm!;
    const s = a.explodedViews![0]!.steps[0]!;
    const k = s.components[0]!;
    const plain = flattenAssembly(a.id)!.find((l) => l.key === k || l.key.startsWith(`${k}/`))!;
    const ex = flattenExploded(a.id, a.explodedViews![0]!.id)!.find((l) => l.key === plain.key)!;
    return [ex.matrix[12]! - plain.matrix[12]!, ex.matrix[13]! - plain.matrix[13]!, ex.matrix[14]! - plain.matrix[14]!].map((x) => Math.round(x * 1000) / 1000);
  });
  expect(offset[0]).toBe(0);
  expect(offset[1]).toBe(0);
  expect(offset[2]).toBeLessThanOrEqual(-80);

  // Play: the steps one after the other (each step highlighted while it plays).
  await page.evaluate(() => {
    const w = window as unknown as { __played: number[] };
    w.__played = [];
    new MutationObserver(() => {
      document.querySelectorAll(".explode-step.playing").forEach((el) => {
        const i = [...el.parentElement!.children].indexOf(el) + 1;
        if (!w.__played.includes(i)) w.__played.push(i);
      });
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
  });
  await panel.getByRole("button", { name: /Lire les étapes/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __played: number[] }).__played), { timeout: 5000 }).toEqual([1, 2]);
  await expect(panel.getByRole("button", { name: /Lire les étapes/ })).toBeEnabled({ timeout: 5000 });
  if (process.env.EXPLODE_SHOTS) await page.screenshot({ path: `${process.env.EXPLODE_SHOTS}/explode-steps.png` });

  // The document positions are unchanged.
  expect(await matrices()).toEqual(before);

  // Motion: replayed from its ribbon, then reassembled (exploded view closed).
  await page.locator(".ribbon-btn", { hasText: "Éclaté" }).click();
  await expect(page.locator(".explode-controls")).toHaveCount(0, { timeout: 2000 });
  const tab = page.locator('.ribbon [role="tab"][data-tab="motion"]');
  if (!(await tab.isVisible())) await page.locator('.ribbon-tabs [data-step="2"]').click();
  await tab.click();
  const replay = page.locator(".ribbon-btn", { hasText: "Rejouer l'éclaté" });
  await expect(replay).toBeVisible({ timeout: 10_000 });
  await replay.click();
  await page.waitForTimeout(1600);
  const explodedInMotion = await page.evaluate(async () => (await import("/src/assembly/explode.ts")).isExploded());
  expect(explodedInMotion).toBe(true);
  await page.locator(".ribbon-btn", { hasText: "Remonter" }).click();
  await expect.poll(async () => page.evaluate(async () => (await import("/src/assembly/explode.ts")).isExploded()), { timeout: 5000 }).toBe(false);
  expect(errors).toEqual([]);
});
