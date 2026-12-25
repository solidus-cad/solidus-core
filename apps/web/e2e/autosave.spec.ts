import { expect, test, type Page } from "@playwright/test";

/**
 * Automatic save (docfiles/autosave.ts): a modified document that has a file gets an automatic copy at the chosen
 * interval (here 3 s), shown in the status bar; the file itself is untouched. Reopened after an unexpected close not
 * covered by the crash recovery (additional window), the file offers the automatic version.
 */

/** Save and open pickers: files of the origin's private storage (OPFS), "projet" folder. `__nextOpen`: file to open. */
async function stubProjectFolder(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    w.showDirectoryPicker = dir;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => (await dir()).getFileHandle(o.suggestedName, { create: true });
    w.showOpenFilePicker = async () => [await (await dir()).getFileHandle(w.__nextOpen as string)];
  });
}

const fileSize = (page: Page, name: string) =>
  page.evaluate(async (n) => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet");
    return (await (await d.getFileHandle(n)).getFile()).size;
  }, name);

test("autosave: status, untouched file, autosaved version offered at reopening", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await stubProjectFolder(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem("e2e.started")) return;
    sessionStorage.setItem("e2e.started", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    // 3 s instead of 5 min.
    localStorage.setItem("cad.autosaveMinutes", "0.05");
  });
  // Additional window: no crash recovery, the autosave alone brings the work back.
  await page.goto("/?window=e2e");
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("projet", { recursive: true }).catch(() => {});
  });
  const status = page.locator(".statusbar");
  const auto = status.locator(".autosave-state");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  // A box saved to Pièce1.vpart: nothing modified, no autosave status.
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");
  await page.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré");
  await expect(auto).toHaveCount(0);
  const saved = await fileSize(page, "Pièce1.vpart");

  // Every text the autosave status shows, from now on (some last less than a polling period).
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as Record<string, unknown>).__autoSeen = seen;
    const note = () => {
      const s = document.querySelector(".statusbar .autosave-state")?.textContent ?? "";
      if (s && seen[seen.length - 1] !== s) seen.push(s);
    };
    new MutationObserver(note).observe(document.querySelector(".statusbar")!, { subtree: true, childList: true, characterData: true });
  });
  const seen = () => page.evaluate(() => (window as unknown as Record<string, string[]>).__autoSeen.map((s) => s.replace(/\d\d:\d\d/, "HH:MM")));

  // Modified (a cylinder): "Modifié", then the automatic copy within the interval.
  await page.getByRole("button", { name: "Cylindre" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".doc-tab .dirty")).toHaveCount(1);
  await expect(auto).toHaveText(/^Enregistré auto à \d\d:\d\d$/, { timeout: 15_000 });
  await expect(auto).toHaveAttribute("title", /stockage de l'application/);
  const states = await seen();
  expect(states[0]).toBe("Modifié");
  expect(states).toContain("Enregistrement auto…");
  expect(states[states.length - 1]).toBe("Enregistré auto à HH:MM");
  // The file is untouched: only Ctrl+S writes it.
  expect(await fileSize(page, "Pièce1.vpart")).toBe(saved);
  const features = await page.locator(".tree-row").count();

  // Unexpected close: the page goes away with unsaved work, then the file is opened again.
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await expect(page.locator(".doc-tab-name")).toHaveText(["Pièce1"]);
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__nextOpen = "Pièce1.vpart"));
  await page.keyboard.press("Control+o");
  const offer = page.getByRole("dialog", { name: "Version enregistrée automatiquement" });
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await expect(offer).toContainText("Pièce1.vpart");
  await offer.getByRole("button", { name: "Ouvrir la version auto" }).click();
  await expect(status).toContainText("Version enregistrée automatiquement", { timeout: 15_000 });
  await expect.poll(() => page.locator(".tree-row").count(), { timeout: 15_000 }).toBe(features);
  // Brought back as unsaved work on its file: Ctrl+S writes it without asking where, and the copy goes.
  await expect(page.locator('.doc-tab[aria-selected="true"] .dirty')).toHaveCount(1);
  await page.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré");
  await expect(auto).toHaveCount(0);
  expect(await fileSize(page, "Pièce1.vpart")).not.toBe(saved);

  // Nothing left to offer: the file opens as is.
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__nextOpen = "Pièce1.vpart"));
  await page.keyboard.press("Control+o");
  await expect.poll(() => page.locator(".tree-row").count(), { timeout: 15_000 }).toBe(features);
  await expect(offer).toHaveCount(0);
  expect(errors).toEqual([]);
});
