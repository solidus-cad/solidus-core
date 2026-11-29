import { expect, test } from "@playwright/test";

// Accessibility themes of the core (theme.ts, CORE_SKINS): offered and unlocked without the themes module.
test("high contrast and easy reading themes: free, chosen in Settings › Appearance", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  const root = page.locator("html");

  const choose = async (name: string) => {
    await page.locator(".menubar").getByRole("button", { name: "Paramètres", exact: true }).click();
    await page.getByRole("button", { name: "Apparence…" }).click();
    const dialog = page.getByRole("dialog", { name: "Apparence" });
    const choice = dialog.getByRole("radio", { name });
    await expect(choice).not.toHaveAttribute("aria-disabled", "true");
    await choice.click();
    await expect(choice).toHaveAttribute("aria-checked", "true");
    return dialog;
  };

  let dialog = await choose("Sombre");
  await dialog.locator(".accent-swatch").nth(1).click();
  await dialog.getByRole("button", { name: "Valider" }).click();
  dialog = await choose("Contraste élevé");
  await expect(root).toHaveAttribute("data-skin", "highcontrast");
  await expect(root).toHaveAttribute("data-theme", "dark");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/highcontrast-dialog.png` });
  // The theme sets its own accent: no accent choice, yellow accent even if another one was chosen before.
  await expect(dialog.locator(".accent-swatch")).toHaveCount(0);
  expect(await root.evaluate((el) => getComputedStyle(el).getPropertyValue("--accent").trim())).toBe("#ffd400");
  await dialog.getByRole("button", { name: "Valider" }).click();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/highcontrast.png` });

  dialog = await choose("Lecture facilitée (dyslexie)");
  await expect(root).toHaveAttribute("data-skin", "dyslexia");
  await expect(root).toHaveAttribute("data-theme", "light");
  expect(await page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("OpenDyslexic");
  await dialog.getByRole("button", { name: "Valider" }).click();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('13px "OpenDyslexic"'))).toBe(true);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/dyslexia.png` });

  // Kept after a reload.
  await page.reload();
  await expect(root).toHaveAttribute("data-skin", "dyslexia");
});
