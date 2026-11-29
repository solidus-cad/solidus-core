import { expect, test } from "@playwright/test";

test("ribbon video preview: stays under the pointer and enlarges", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  const button = page.locator('[data-preview$="box.webm"]').first();
  await button.hover();
  const tip = page.locator(".hover-preview");
  await expect(tip).toBeVisible();
  // The pointer goes from the button to the tooltip: it stays.
  const b = (await button.boundingBox())!;
  const r = (await tip.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height + 3);
  await page.mouse.move(r.x + r.width / 2, r.y + 40, { steps: 4 });
  await page.waitForTimeout(500);
  await expect(tip).toBeVisible();
  await tip.getByRole("button", { name: "Agrandir la vidéo" }).click();
  const box = page.locator(".preview-lightbox");
  await expect(box).toBeVisible();
  await expect(tip).toHaveCount(0);
  await expect(box.locator("video")).toHaveAttribute("src", /box\.webm$/);
  expect((await box.locator("video").boundingBox())!.width).toBeGreaterThan(600);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  // Leaving the tooltip hides it.
  await button.hover();
  await expect(tip).toBeVisible();
  await page.mouse.move(5, 600);
  await expect(tip).toHaveCount(0);
  expect(errors).toEqual([]);
});
