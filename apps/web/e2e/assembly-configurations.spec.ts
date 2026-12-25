import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

/**
 * Assembly configurations: a new configuration copies the state (the first one keeps the original as « Défaut »),
 * an occurrence suppressed in it leaves the display and the BOM, a constraint suppressed in it stays active in the
 * other one; quick switch from the ribbon, BOM per configuration, saved in the .vasm file.
 */
test("assembly: configurations with suppressed parts, quick switch and BOM per configuration", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/?exemple=cardan");
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double", { timeout: 60_000 });
  const cross2 = page.locator(".tree-row:not(.mate-row)", { hasText: "Croisillon <2>" });
  await expect(cross2).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  const leaves = () => page.evaluate(async () => (await import("/src/workspace.ts")).asmLeaves().length);
  const all = await leaves();

  // New configuration: « Défaut » + « Configuration 2 », the latter active.
  // Folded by default: the button unfolds the choice and the name.
  await expect(page.locator('[data-testid="asm-config"] select')).toHaveCount(0);
  await page.locator(".asm-config-toggle").click();
  const select = page.locator('[data-testid="asm-config"] select');
  await select.selectOption("+");
  await expect(select.locator("option")).toHaveText(["Défaut", "Configuration 2", "+ Nouvelle configuration"]);
  await expect(page.locator(".asm-config-name")).toHaveValue("Configuration 2");
  await page.locator(".asm-config-name").fill("Sans croisillon");
  await page.locator(".asm-config-name").press("Enter");
  await expect(select.locator("option").nth(1)).toHaveText("Sans croisillon");

  // Suppressed in this configuration: out of the display; one constraint suppressed too.
  await cross2.click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Suspendre", exact: true }).click();
  await expect(cross2).toHaveClass(/suppressed/);
  expect(await leaves()).toBe(all - 1);
  const mateId = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const m = W.ws.asm!.mates[0]!;
    W.updateMate(m.id, { suppressed: true });
    return m.id;
  });

  // BOM of this configuration: one cross piece.
  const crossQty = () => page.locator(".bom-table tbody tr", { hasText: "Croisillon" }).locator("td").nth(4);
  await page.getByRole("button", { name: "Nomenclature" }).click();
  await expect(crossQty()).toHaveText("1");
  await page.getByRole("button", { name: "OK" }).click();

  // Back to « Défaut »: everything as before.
  await select.selectOption({ label: "Défaut" });
  await expect(cross2).not.toHaveClass(/suppressed/);
  expect(await leaves()).toBe(all);
  const state = (id: string) => page.evaluate(async (mid) => (await import("/src/workspace.ts")).ws.asm!.mates.find((m) => m.id === mid)!.suppressed ?? false, id);
  expect(await state(mateId)).toBe(false);

  // BOM per configuration, without switching: 2 in « Défaut », 1 in « Sans croisillon ».
  await page.getByRole("button", { name: "Nomenclature" }).click();
  await expect(crossQty()).toHaveText("2");
  await page.locator(".bom-config").selectOption({ label: "Sans croisillon" });
  await expect(crossQty()).toHaveText("1");
  await page.getByRole("button", { name: "OK" }).click();
  expect(await page.evaluate(async () => (await import("/src/workspace.ts")).ws.asm!.activeConfiguration)).toBeTruthy();

  // Switch again: the recorded state comes back (constraint suppressed, part suppressed).
  await select.selectOption({ label: "Sans croisillon" });
  await expect(cross2).toHaveClass(/suppressed/);
  expect(await state(mateId)).toBe(true);

  // Saved in the .vasm file.
  const bytes = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    return [...D.encodeDoc(W.ws.activeId, [])];
  });
  const a = JSON.parse(strFromU8(unzipSync(new Uint8Array(bytes))["assembly.json"]!));
  const saved = { names: a.configurations.map((c: { name: string }) => c.name), active: a.activeConfiguration === a.configurations[1].id, suppressed: a.configurations[1].suppressed.length };
  expect(saved).toEqual({ names: ["Défaut", "Sans croisillon"], active: true, suppressed: 1 });

  // Undo goes back through the switch.
  await page.keyboard.press("Control+z");
  await expect(cross2).not.toHaveClass(/suppressed/);
  expect(errors).toEqual([]);
});
