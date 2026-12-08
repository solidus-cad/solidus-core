import { expect, test, type Locator } from "@playwright/test";

const opacity = (l: Locator) => l.evaluate((el) => getComputedStyle(el).opacity);

test("planes: eye always shown and context menu, in parts and assemblies (built planes included)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).first().click();
  await page.getByRole("button", { name: "✓ Valider" }).click();

  // Part: built plane, eye then context menu.
  const plane = page.locator(".tree-row", { hasText: "Plan1" });
  const eye = plane.locator("button.eye");
  await expect(eye).toHaveText("●");
  await eye.click();
  await expect(eye).toHaveText("◌");
  await plane.click({ button: "right" });
  await page.getByText("Afficher", { exact: true }).click();
  await expect(eye).toHaveText("●");
  // Part: base plane, in the open references.
  await page.locator(".tree-section-title", { hasText: "Références" }).first().click();
  const top = page.locator(".tree-row", { hasText: "Dessus (XY)" });
  await expect(top.locator("button.eye")).toHaveText("◌");
  await top.click({ button: "right" });
  await page.getByText("Afficher", { exact: true }).click();
  await expect(top.locator("button.eye")).toHaveText("●");

  // Assembly: eyes of the base and built planes visible without hovering.
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).first().click();
  await page.locator(".tree").getByRole("button", { name: /Valider/ }).first().click();
  await page.locator(".asm-tree .tree-section-title", { hasText: "Références" }).click();
  await page.mouse.move(700, 850);
  const asmTop = page.locator(".asm-tree .tree-row", { hasText: "Dessus (XY)" }).locator("button.eye");
  const asmPlane = page.locator(".asm-tree .tree-row", { hasText: "Plan1" });
  expect(await opacity(asmTop)).toBe("1");
  expect(await opacity(asmPlane.locator("button.eye"))).toBe("1");
  await asmTop.click();
  await expect(asmTop).toHaveText("●");
  await expect(asmPlane.locator("button.eye")).toHaveText("●");
  await asmPlane.click({ button: "right" });
  await page.getByText("Masquer", { exact: true }).click();
  await expect(asmPlane.locator("button.eye")).toHaveText("◌");
  await asmPlane.locator("button.eye").click();
  await expect(asmPlane.locator("button.eye")).toHaveText("●");
  expect(errors).toEqual([]);
});
