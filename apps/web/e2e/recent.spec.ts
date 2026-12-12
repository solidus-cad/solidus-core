import { expect, test } from "@playwright/test";

/** File › Open recent: one row per kind by default, all together with the toggle; pinned files stay on top. */
test("open recent: rows by kind, all files toggle, pinned files", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    const now = Date.now();
    const files = [
      ["Bride.vpart", "Bride"],
      ["Presse.vasm", "Presse"],
      ["Bride.vdrw", "Plan bride"],
      ["Arbre.vpart", "Arbre"],
      ["Bride.vcam", "Usinage bride"],
    ].map(([path, name], i) => ({ path, root: null, name, when: now - i * 60_000 }));
    localStorage.setItem("cad.recentFiles", JSON.stringify(files));
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });

  const openDialog = async () => {
    await page.getByRole("button", { name: "Fichier", exact: true }).click();
    await page.getByRole("button", { name: /Ouvrir récent/ }).click();
  };
  await openDialog();
  const dialog = page.locator(".recent-dialog");
  const sections = dialog.locator(".recent-section");
  // By kind (default): assemblies, parts, drawings, CAM programs, one line each.
  await expect(sections).toHaveText(["Assemblages", "Pièces", "Mises en plan", "Programmes FAO"]);
  await expect(dialog.locator(".recent-row").nth(1).locator(".recent-name")).toHaveText(["Bride", "Arbre"]);

  // Pinned: own row on top, kept when reopening.
  await dialog.locator(".recent-card", { hasText: "Arbre" }).hover();
  await dialog.locator(".recent-card", { hasText: "Arbre" }).getByRole("button", { name: "Épingler" }).click();
  await expect(sections.first()).toHaveText("Épinglés");
  await expect(dialog.locator(".recent-row").first().locator(".recent-name")).toHaveText(["Arbre"]);
  await expect(dialog.locator(".recent-row").nth(2).locator(".recent-name")).toHaveText(["Bride"]);

  // All recent files, whatever their kind (pinned still on top).
  await dialog.getByRole("radio", { name: "Tous" }).click();
  await expect(dialog.locator(".recent-grid .recent-name")).toHaveText(["Bride", "Presse", "Plan bride", "Usinage bride"]);
  await page.keyboard.press("Escape");

  // Mode and pin kept.
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await openDialog();
  await expect(dialog.getByRole("radio", { name: "Tous" })).toHaveAttribute("aria-checked", "true");
  await expect(dialog.locator(".recent-card.pinned .recent-name")).toHaveText(["Arbre"]);
  if (process.env.RECENT_SHOTS) {
    await dialog.getByRole("radio", { name: "Par type" }).click();
    await dialog.screenshot({ path: `${process.env.RECENT_SHOTS}/recent.png` });
  }
  expect(errors).toEqual([]);
});
