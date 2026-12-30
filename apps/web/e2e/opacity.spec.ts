import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

/**
 * Adjustable opacity (lot 13): two occurrences selected, 40 % in the Appearance tab, written in assembly.json, still 40 %
 * once the assembly is closed and opened again; a change by the slider is undone by Ctrl+Z; the transparent occurrences
 * stay pickable in the view.
 */
test("assembly: opacity of two occurrences, saved, reopened, undone", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/?exemple=cardan");
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double", { timeout: 60_000 });
  await expect(page.locator(".tree-row:not(.mate-row)").first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  const picked = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    return W.ws.asm!.components.filter((c) => !c.skeleton && !c.assemblyId).slice(0, 2).map((c) => ({ id: c.id, name: c.name }));
  });
  expect(picked).toHaveLength(2);
  const row = (name: string) => page.locator(".tree-row:not(.mate-row)", { hasText: name }).first();
  await row(picked[0]!.name).click();
  await row(picked[1]!.name).click({ modifiers: ["Control"] });
  await expect.poll(() => page.evaluate(async () => (await import("/src/workspace.ts")).ws.selection.length)).toBe(2);

  // 40 % typed in the number field, for both occurrences.
  await page.getByRole("tab", { name: "Apparence" }).click();
  const value = page.getByTestId("opacity-value");
  await expect(value).toHaveValue("100");
  await value.fill("40");
  await value.press("Tab");
  const opacities = () =>
    page.evaluate(async (ids) => {
      const W = await import("/src/workspace.ts");
      return ids.map((id) => W.ws.asm!.components.find((c) => c.id === id)?.opacity ?? null);
    }, picked.map((p) => p.id));
  await expect.poll(opacities).toEqual([0.4, 0.4]);

  // Still pickable in the view: the first one is found under its own center.
  const hit = await page.evaluate(async (key) => {
    const S = await import("/src/store.ts");
    const v = S.getViewer()!;
    const box = v.element.getBoundingClientRect();
    for (let y = 0; y < box.height; y += 8)
      for (let x = 0; x < box.width; x += 8) if (v.pickAssemblyAt(x, y)?.key === key) return true;
    return false;
  }, picked[0]!.id);
  expect(hit).toBe(true);

  // Written in assembly.json.
  const bytes = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    return [...D.encodeDoc(W.ws.activeId, [])];
  });
  const a = JSON.parse(strFromU8(unzipSync(new Uint8Array(bytes))["assembly.json"]!)) as { components: { id: string; opacity?: number }[] };
  expect(picked.map((p) => a.components.find((c) => c.id === p.id)?.opacity)).toEqual([0.4, 0.4]);
  // The other occurrences have no field: older files unchanged.
  expect(a.components.filter((c) => !picked.some((p) => p.id === c.id)).every((c) => !("opacity" in c))).toBe(true);

  // Closed (not saved), opened again from these bytes: still 40 %.
  const asmId = await page.evaluate(async () => (await import("/src/workspace.ts")).ws.activeId);
  const closing = page.evaluate(async (id) => (await import("/src/workspace.ts")).closeDocument(id), asmId);
  const discard = page.getByRole("button", { name: "Ne pas enregistrer" });
  if (await discard.isVisible({ timeout: 3000 }).catch(() => false)) await discard.click();
  await closing;
  const reopened = await page.evaluate(async (data) => {
    const D = await import("/src/docfiles/documents.ts");
    const W = await import("/src/workspace.ts");
    const id = await D.restoreBytes(new Uint8Array(data), "assembly", undefined);
    if (id) W.activate(id);
    return id;
  }, bytes);
  expect(reopened).toBeTruthy();
  await expect.poll(opacities).toEqual([0.4, 0.4]);

  // Slider (60 %) on the first one, then Ctrl+Z: 40 % again.
  await row(picked[0]!.name).click();
  await page.getByRole("tab", { name: "Apparence" }).click();
  await expect(page.getByTestId("opacity-value")).toHaveValue("40");
  await page.getByTestId("opacity-range").evaluate((el: HTMLInputElement) => {
    el.value = "60";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect.poll(opacities).toEqual([0.6, 0.4]);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(opacities).toEqual([0.4, 0.4]);
  expect(errors).toEqual([]);
});
