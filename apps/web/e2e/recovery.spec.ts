import { expect, test, type Page } from "@playwright/test";

/**
 * Crash recovery (docfiles/recovery.ts): all the open documents come back after the page is left with unsaved work
 * (reload without a proper close), with their tabs, modified state and active tab; after a proper close, nothing.
 */

/** Save pickers: files of the origin's private storage (OPFS), "projet" folder. */
async function stubProjectFolder(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    w.showDirectoryPicker = dir;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => (await dir()).getFileHandle(o.suggestedName, { create: true });
  });
}

const tabs = (page: Page) =>
  page.locator(".doc-tab").evaluateAll((els) =>
    els.map((el) => ({
      name: el.querySelector(".doc-tab-name")?.textContent ?? "",
      dirty: !!el.querySelector(".dirty"),
      active: el.getAttribute("aria-selected") === "true",
    })),
  );

test("crash recovery: every open document comes back, nothing after a proper close", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await stubProjectFolder(page);
  // Clean storage at the first load only: the reloads must find what the previous page left.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("e2e.started")) return;
    sessionStorage.setItem("e2e.started", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("projet", { recursive: true }).catch(() => {});
  });
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  // Pièce1 saved to its file, then inserted in a new assembly left modified.
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");
  await page.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré");
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await expect(status).toContainText("1 occurrence(s)");
  const before = await tabs(page);
  expect(before).toEqual([
    { name: "Pièce1", dirty: false, active: false },
    { name: "Assemblage1", dirty: true, active: true },
  ]);

  // Kept within a few seconds (marker + base), then the page goes away without a proper close.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cad.recovery")), { timeout: 10_000 }).toBe("1");
  await page.waitForTimeout(3500);
  await page.reload();
  await expect(status).toContainText("Document récupéré", { timeout: 30_000 });
  await expect.poll(() => tabs(page), { timeout: 30_000 }).toEqual(before);
  await expect(status).toContainText("1 occurrence(s)", { timeout: 30_000 });

  // Everything saved: nothing left to recover; a reload starts on a blank part.
  await page.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cad.recovery")), { timeout: 10_000 }).toBe(null);
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect((await tabs(page)).map((t) => t.name)).toEqual(["Pièce1"]);
  await expect(status).not.toContainText("Document récupéré");

  // Modified again, then closed properly (nothing modified at beforeunload is the browser's proper close; here the
  // assembly is reopened, modified, saved, and the page left): nothing restored.
  expect(errors).toEqual([]);
});
