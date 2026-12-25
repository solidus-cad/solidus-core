import { expect, test, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

/** Simulated project folder (OPFS "projet"); `__saveName` renames the next save. */
async function stubProjectFolder(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    w.showDirectoryPicker = dir;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => (await dir()).getFileHandle((w.__saveName as string) ?? o.suggestedName, { create: true });
    w.showOpenFilePicker = async () => [await (await dir()).getFileHandle(w.__nextOpen as string)];
  });
}

const listFiles = (page: Page) =>
  page.evaluate(async () => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    const names: string[] = [];
    for await (const k of (d as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(k);
    return names.sort();
  });

const readFile = async (page: Page, name: string) =>
  new Uint8Array(
    await page.evaluate(async (n) => {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet");
      return [...new Uint8Array(await (await (await d.getFileHandle(n)).getFile()).arrayBuffer())];
    }, name),
  );

const refsOf = (data: Uint8Array) => (JSON.parse(strFromU8(unzipSync(data)["references.json"]!)) as { references: { id: string; path: string }[] }).references;

test("templates: from a recent assembly, from dropped files, used, saved with its parts, deleted", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await stubProjectFolder(page);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("init")) {
      localStorage.clear();
      sessionStorage.setItem("init", "1");
    }
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("projet", { recursive: true }).catch(() => {});
    await new Promise((r) => {
      const q = indexedDB.deleteDatabase("cad-templates");
      q.onsuccess = q.onerror = q.onblocked = r;
    });
  });
  await page.reload();
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  // Assemblage1 with Pièce1, saved: the part is written next to the assembly.
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await expect(status).toContainText("1 occurrence(s)");
  await page.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré, avec 1 document(s) référencé(s)");
  expect(await listFiles(page)).toEqual(["Assemblage1.vasm", "Pièce1.vpart"]);
  const original = refsOf(await readFile(page, "Assemblage1.vasm"));

  // New session: nothing open. Home, right click on the recent assembly › Add as template.
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.keyboard.press("Control+n");
  const home = page.locator(".home-view");
  await expect(home).toBeVisible();
  const tabs = page.locator(".doc-tab");
  const before = await tabs.count();
  await home.locator(".recent-card", { hasText: "Assemblage1" }).click({ button: "right" });
  await page.locator(".menu-popup.context button", { hasText: "Ajouter comme modèle" }).click();
  const cards = home.locator(".template-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Assemblage1");
  await expect(cards.first()).toContainText("Assemblages");
  // The file was only read: no new tab, Home still shown.
  await expect(home).toBeVisible();
  await expect(tabs).toHaveCount(before);

  // Drop zone (file picker): the part file becomes a second template.
  const part = await readFile(page, "Pièce1.vpart");
  await home.locator(".template-drop-item input[type=file]").setInputFiles({ name: "Pièce1.vpart", mimeType: "application/octet-stream", buffer: Buffer.from(part) });
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1)).toContainText("Pièce1");
  await expect(tabs).toHaveCount(before);
  await page.screenshot({ path: process.env.SHOT_TPL ?? "test-results/templates-home.png" });

  // Kept on this computer.
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.keyboard.press("Control+n");
  await expect(cards).toHaveCount(2);

  // Use of the assembly template: a new assembly without a file, its part loaded with it.
  await cards.first().locator(".recent-open").click();
  await expect(home).toBeHidden();
  await expect(page.locator(".doc-tab.active")).toContainText("Assemblage1");
  await expect(status).toContainText("1 occurrence(s)");
  // First save: asks where (new name), the part is written alongside under a free name, with new identifiers.
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__saveName = "Copie.vasm"));
  await page.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré, avec 1 document(s) référencé(s)");
  expect(await listFiles(page)).toEqual(["Assemblage1.vasm", "Copie.vasm", "Pièce1 (2).vpart", "Pièce1.vpart"]);
  const copy = refsOf(await readFile(page, "Copie.vasm"));
  expect(copy).toEqual([expect.objectContaining({ path: "Pièce1 (2).vpart" })]);
  expect(copy[0]!.id).not.toBe(original[0]!.id);
  // The original files are untouched.
  expect(refsOf(await readFile(page, "Assemblage1.vasm"))).toEqual(original);

  // Part template: a new part tab.
  await page.keyboard.press("Control+n");
  await cards.nth(1).locator(".recent-open").click();
  await expect(page.locator(".doc-tab.active")).toContainText("Pièce1");
  await expect(status).toContainText("Volume");

  // Real drop of an assembly with its part: a single template (the part is used by the assembly).
  const drop = (names: string[]) =>
    page.evaluate(async (list) => {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet");
      const dt = new DataTransfer();
      for (const n of list) dt.items.add(new File([await (await d.getFileHandle(n)).getFile()], n));
      const zone = document.querySelector(".template-drop")!;
      zone.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      zone.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, names);
  await page.keyboard.press("Control+n");
  const tabsNow = await tabs.count();
  await drop(["Copie.vasm", "Pièce1 (2).vpart"]);
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(2)).toContainText("Assemblage1");
  await expect(tabs).toHaveCount(tabsNow);
  // Not imported as a document by the window's drop either.
  await expect(home).toBeVisible();

  // Deleting a template (×, confirmation).
  await page.keyboard.press("Control+n");
  await cards.nth(1).hover();
  await cards.nth(1).locator(".recent-remove").click();
  await page.getByRole("button", { name: "Supprimer", exact: true }).click();
  await expect(cards).toHaveCount(2);
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.keyboard.press("Control+n");
  await expect(cards).toHaveCount(2);

  expect(errors).toEqual([]);
});
