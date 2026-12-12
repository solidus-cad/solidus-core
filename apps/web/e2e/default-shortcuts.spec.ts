import { expect, test } from "@playwright/test";

test("default shortcuts: shown under the hover video, run from the keyboard", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("init")) {
      localStorage.clear();
      sessionStorage.setItem("init", "1");
    }
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });

  // The shortcut is in brackets in the label under the video preview.
  const extrude = page.locator('.ribbon-btn[data-cmd="part.extrude"]');
  await expect(extrude).toHaveAttribute("data-preview-label", "Extrusion (E)");
  await expect(page.locator('.ribbon-btn[data-cmd="part.fillet"]')).toHaveAttribute("data-preview-label", "Congé (Maj+F)");
  await extrude.hover();
  await expect(page.locator(".hover-preview-label")).toHaveText("Extrusion (E)");
  await page.mouse.move(700, 600);

  // H starts the hole: without a sketch, it first asks for the sketch plane; Escape cancels.
  const hint = page.locator(".statusbar", { hasText: "Cliquez une face plane ou un plan pour l'esquisse" });
  await page.keyboard.press("h");
  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);

  // Shift+1 (front view) is resolved by the dispatcher whatever the layout (Digit1 code).
  await page.keyboard.press("Shift+Digit1");

  expect(errors).toEqual([]);
});
