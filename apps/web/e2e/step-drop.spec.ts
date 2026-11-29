import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const SCREW = new URL("../../../third_party/occt/data/step/screw.step", import.meta.url);

/** Drops a file from the "file manager" on the 3D view, as the browser or the desktop webview delivers it. */
async function dropFile(page: Page, name: string, bytes: number[]): Promise<void> {
  const dt = await page.evaluateHandle(
    ({ name, bytes }) => {
      const t = new DataTransfer();
      t.items.add(new File([new Uint8Array(bytes)], name, { type: "application/step" }));
      return t;
    },
    { name, bytes },
  );
  const target = page.locator("main.workspace");
  await target.dispatchEvent("dragenter", { dataTransfer: dt });
  await target.dispatchEvent("dragover", { dataTransfer: dt });
  await expect(page.locator(".app.file-drop")).toHaveCount(1);
  await target.dispatchEvent("drop", { dataTransfer: dt });
  await expect(page.locator(".app.file-drop")).toHaveCount(0);
}

test("STEP dropped on the window: warning, then inserted into the active assembly", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  const bytes = [...readFileSync(SCREW)];

  // In an assembly: the warning offers the insertion.
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await dropFile(page, "screw.step", bytes);
  const dialog = page.locator(".step-import-dialog");
  await expect(dialog).toContainText("Importer un fichier STEP");
  await expect(dialog).toContainText("une seule pièce");
  await expect(dialog).toContainText("enregistrer l'assemblage l'écrit en .vpart");
  await dialog.getByRole("button", { name: "Insérer dans l'assemblage" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(status).toContainText("1 occurrence(s)", { timeout: 30_000 });
  await expect(page.locator(".tree-row", { hasText: "screw" }).first()).toBeVisible();

  // "Don't show again" + Open only: the next drop opens the part without asking, the assembly is unchanged.
  await dropFile(page, "screw.step", bytes);
  await dialog.getByLabel("Ne plus afficher").check();
  await dialog.getByRole("button", { name: "Ouvrir seulement" }).click();
  await expect(page.locator(".doc-tab.active, [role=tab][aria-selected=true]", { hasText: "screw" }).first()).toBeVisible();
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await expect(status).toContainText("1 occurrence(s)");
  await dropFile(page, "screw.step", bytes);
  await expect(dialog).toHaveCount(0);
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await expect(status).toContainText("1 occurrence(s)");

  // Unsupported file: a message, nothing opened.
  await dropFile(page, "notes.txt", [104, 105]);
  await expect(status).toContainText("Format non pris en charge : notes.txt");
  expect(errors).toEqual([]);
});
