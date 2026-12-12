import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

/**
 * Documents panel: no more "+ Part / + Assembly" links (the "+" of the tabs creates documents), a hint on dragging,
 * the documents grouped by kind, and « Insert into the assembly… »: a part or a STEP file picked on disk.
 * File › Open also takes a STEP file directly.
 */

const SCREW = new URL("../../../third_party/occt/data/step/screw.step", import.meta.url);

test("documents panel: grouped list, drag hint, insertion of a STEP file from disk, STEP in File › Open", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Simulated project folder (OPFS "projet"): `__nextOpen` is the file the open picker returns.
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    const w = window as unknown as Record<string, unknown>;
    const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    w.showDirectoryPicker = dir;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => (await dir()).getFileHandle(o.suggestedName, { create: true });
    w.showOpenFilePicker = async () => [await (await dir()).getFileHandle(w.__nextOpen as string)];
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await page.evaluate(async (bytes) => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    const f = await (await d.getFileHandle("screw.step", { create: true })).createWritable();
    await f.write(new Uint8Array(bytes));
    await f.close();
    (window as unknown as Record<string, unknown>).__nextOpen = "screw.step";
  }, [...readFileSync(SCREW)]);

  // A part only: the hint says to open an assembly, no creation links any more.
  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  const pane = page.locator(".docs-pane");
  await expect(pane).toContainText("Ouvrez un assemblage");
  await expect(pane.getByRole("button", { name: /^\+/ })).toHaveCount(0);
  await expect(pane.getByRole("button", { name: "Insérer dans l'assemblage…" })).toHaveCount(0);
  await expect(pane.locator(".docs-group-title")).toHaveText(["Pièces 1"]);

  // An assembly: the insertion button, the groups.
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await expect(pane.locator(".docs-group-title")).toHaveText(["Assemblages 1", "Pièces 1"]);
  await expect(pane).toContainText("glissez une pièce");
  await pane.getByRole("button", { name: "Insérer dans l'assemblage…" }).click();
  // Straight in, without the STEP warning of File › Import.
  await expect(page.locator(".step-import-dialog")).toHaveCount(0);
  await expect(status).toContainText("1 occurrence(s)", { timeout: 30_000 });
  await expect(pane.locator(".docs-group-title")).toHaveText(["Assemblages 1", "Pièces 2"]);
  // An open part placed by its button.
  await pane.locator(".doc-list li", { hasText: "Pièce1" }).getByRole("button", { name: "Placer dans l'assemblage actif" }).click();
  await expect(status).toContainText("2 occurrence(s)");
  await page.screenshot({ path: process.env.SHOT_DOCS ?? "test-results/docs-panel.png" });

  // File › Open takes the STEP file directly: a new part tab.
  await page.keyboard.press("Control+o");
  await expect(page.locator(".step-import-dialog")).toHaveCount(0);
  await expect(pane.locator(".docs-group-title")).toHaveText(["Assemblages 1", "Pièces 3"], { timeout: 30_000 });
  await expect(pane.locator(".doc-list li.active")).toContainText("screw");
  expect(errors).toEqual([]);
});
