import { expect, test } from "@playwright/test";

const open = async (page: import("@playwright/test").Page) => {
  await page.addInitScript(() => {
    // Also runs in the isolated plugin iframe, which has no storage access.
    if (window !== window.top) return;
    // Once only: a reload keeps the user's choices.
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
};

test("plugins: Plugins menu disables a module, the choice is kept", async ({ page }) => {
  await open(page);
  const tab = page.locator(".ribbon-tabs").getByRole("tab", { name: "Tôlerie" });
  await expect(tab).toBeVisible();

  await page.locator(".ribbon-settings").click();
  const dialog = page.getByRole("dialog", { name: "Plugins" });
  await dialog.getByRole("checkbox", { name: /Tôlerie/ }).uncheck();
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await expect(tab).toHaveCount(0);

  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await expect(page.locator(".ribbon-tabs").getByRole("tab", { name: "Tôlerie" })).toHaveCount(0);
});
