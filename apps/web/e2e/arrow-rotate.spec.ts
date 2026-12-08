import { expect, test } from "@playwright/test";

test("arrow keys rotate the 3D view, and the opposite key turns it back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("cad.lang", "fr"));
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  const canvas = page.locator(".viewport canvas").first();
  await page.waitForTimeout(500);
  const before = await canvas.screenshot();

  for (const [key, back] of [
    ["ArrowRight", "ArrowLeft"],
    ["ArrowUp", "ArrowDown"],
  ]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(400);
    const turned = await canvas.screenshot();
    expect(turned.equals(before), `${key} turns the view`).toBe(false);
    await page.screenshot({ path: `test-results/arrow-${key}.png` });
    await page.keyboard.press(back);
    await page.waitForTimeout(400);
    expect((await canvas.screenshot()).equals(before), `${back} turns it back`).toBe(true);
  }

  // Held key: continuous rotation (key repeat), stops shortly after release.
  await page.keyboard.down("ArrowRight");
  await page.waitForTimeout(900);
  await page.keyboard.up("ArrowRight");
  await page.waitForTimeout(300);
  const held = await canvas.screenshot();
  await page.waitForTimeout(300);
  expect((await canvas.screenshot()).equals(held), "stopped after release").toBe(true);
  expect(errors).toEqual([]);
});
