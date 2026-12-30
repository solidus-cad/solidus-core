import { expect, test } from "@playwright/test";

// The search of the menu bar (Ctrl+K) finds the buttons of the ribbon on screen, the tabs and the guided tours.
test("search: ribbon on screen, tabs and guided tours", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const search = page.locator(".menubar .search input");
  const results = page.locator(".search-results li");

  // Guided tour (▶) and its launch.
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await search.fill("première pièce");
  const tour = results.filter({ hasText: "▶" });
  await expect(tour.first()).toBeVisible();

  // Tab (▦): the Assembly tab is found and opened.
  await search.fill("assemblage");
  const tab = results.filter({ hasText: "▦" }).first();
  await expect(tab).toBeVisible();
  await tab.locator("button").click();
  await expect(page.locator(".asm-name")).toHaveValue("Assemblage1");

  // Button of the assembly ribbon now on screen.
  await search.fill("nomenclature");
  await expect(results.first()).toContainText("Nomenclature");
  await search.press("Enter");
  await expect(page.locator(".bom-table")).toBeVisible();
  expect(errors).toEqual([]);
});
