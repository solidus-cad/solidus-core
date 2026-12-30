import { expect, test } from "@playwright/test";

test("tabs: several parts open, history kept, closing", async ({ page }) => {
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

  // New part from the "+" tab button.
  const tabs = page.locator(".doc-tab");
  await page.getByRole("button", { name: "Nouveau document" }).click();
  await page.getByRole("button", { name: "Nouvelle pièce" }).click();
  await expect(tabs).toHaveCount(2);
  await expect(page.locator(".doc-tab.active")).toContainText("Pièce2");
  await expect(status).not.toContainText("240 cm³");

  // Give the history of the inactive part time to compress, then return to it: undo still works.
  await page.waitForTimeout(2500);
  await tabs.filter({ hasText: "Pièce1" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await page.keyboard.press("Control+z");
  await expect(status).not.toContainText("240 cm³");
  await page.keyboard.press("Control+y");
  await expect(status).toContainText("Volume 240 cm³");

  // Middle click: closes the tab.
  await tabs.filter({ hasText: "Pièce2" }).click({ button: "middle" });
  await expect(tabs).toHaveCount(1);
  await expect(page.locator(".doc-tab.active")).toContainText("Pièce1");

  expect(errors).toEqual([]);
});

test("tabs: closing a modified document offers to save it", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const tabs = page.locator(".doc-tab");

  // A new, unmodified part closes without a question.
  await page.getByRole("button", { name: "Nouveau document" }).click();
  await page.getByRole("button", { name: "Nouvelle pièce" }).click();
  await expect(tabs.filter({ hasText: "Pièce2" }).locator(".dirty")).toHaveCount(0);
  await page.getByRole("button", { name: "Fermer Pièce2" }).click();
  await expect(tabs).toHaveCount(1);

  // Modified: closing asks to save.
  await page.getByRole("button", { name: "Nouveau document" }).click();
  await page.getByRole("button", { name: "Nouvelle pièce" }).click();
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  const pc2 = tabs.filter({ hasText: "Pièce2" });
  await expect(pc2.locator(".dirty")).toHaveCount(1);

  const dialog = page.getByRole("dialog", { name: "Enregistrer les modifications ?" });
  await page.getByRole("button", { name: "Fermer Pièce2" }).click();
  await expect(dialog).toContainText("« Pièce2 » a été modifié");
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tabs).toHaveCount(2);

  await pc2.click({ button: "middle" });
  await dialog.getByRole("button", { name: "Ne pas enregistrer" }).click();
  await expect(tabs).toHaveCount(1);
});


test("tabs: a part used by an open assembly closes its tab and stays in the assembly; fixed strip height", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/?exemple=cardan");
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double", { timeout: 60_000 });
  await expect(page.locator(".tree-row:not(.mate-row)").first()).toBeVisible({ timeout: 30_000 });
  const strip = page.locator(".doc-tabs");
  const height = async () => Math.round((await strip.boundingBox())!.height);
  const h0 = await height();

  // One of its parts opened in a tab.
  const part = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const c = W.ws.asm!.components.find((x) => x.partId && !x.skeleton)!;
    const name = W.ws.entries.find((e) => e.id === c.partId)!.name;
    W.activate(c.partId!);
    return { id: c.partId!, name };
  });
  const tab = page.locator(".doc-tab", { hasText: part.name });
  await expect(tab).toHaveCount(1);
  await expect(page.locator(".doc-tab.active")).toContainText(part.name);

  // A taller badge in a tab does not make the strip grow.
  await tab.evaluate((el) => {
    const big = document.createElement("span");
    big.style.cssText = "display:inline-block;height:40px;width:10px";
    el.insertBefore(big, el.lastElementChild);
  });
  expect(await height()).toBe(h0);

  // Its close button: the tab goes, back to the assembly, the part is still loaded and still in it.
  await page.getByRole("button", { name: `Fermer ${part.name}` }).click();
  await expect(tab).toHaveCount(0);
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double");
  const state = await page.evaluate(async (id) => {
    const W = await import("/src/workspace.ts");
    return { loaded: W.ws.entries.some((e) => e.id === id), used: W.ws.asm!.components.some((c) => c.partId === id) };
  }, part.id);
  expect(state).toEqual({ loaded: true, used: true });
  expect(await height()).toBe(h0);
  expect(errors).toEqual([]);
});
