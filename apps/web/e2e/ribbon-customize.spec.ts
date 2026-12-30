import { expect, test } from "@playwright/test";

/** Customisable ribbon (RibbonEditable): hide, move, rename, kept after a reload, guided tour, reset. */
test("ribbon customisation of the Part workbench", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Edit mode without the wiggle (stable buttons for the clicks): the reduced-motion path is tested at the same time.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Cleared once only: the layout must survive the reload.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("rbe-test")) return;
    sessionStorage.setItem("rbe-test", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  const body = page.locator('.ribbon-body[data-rbe-bench="bench:part"]');
  const btn = (cmd: string) => body.locator(`.ribbon-btn[data-cmd="${cmd}"]`);
  const group = (id: string) => body.locator(`.ribbon-group[data-gid="${id}"]`);
  await expect(btn("part.extrude")).toBeVisible();
  const defaultLabels = await body.locator(".ribbon-group-label").allTextContents();
  expect(defaultLabels.slice(0, 3)).toEqual(["Esquisse", "Référence", "Depuis une esquisse"]);
  // Default look: a single block of buttons per group, no edit marks.
  await expect(body.locator(".ribbon-runs, .rbe-x, .rbe-dot")).toHaveCount(0);

  // Right-click on a tool → Customise.
  await btn("part.extrude").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Personnaliser le ruban…" }).click();
  await expect(body).toHaveClass(/rbe-editing/);
  const bar = page.locator(".rbe-bar");
  await expect(bar).toBeVisible();

  // × hides a tool: it goes to the tray.
  await btn("part.revolve").locator(".rbe-x").click();
  await expect(btn("part.revolve")).toHaveCount(0);
  await expect(bar.locator('.rbe-chip[data-rid-hidden="part.revolve"]')).toBeVisible();

  // Drag and drop: Fillet into the Reference group.
  await btn("part.fillet").dragTo(group("reference").locator(".ribbon-buttons"));
  await expect(group("reference").locator('.ribbon-btn[data-cmd="part.fillet"]')).toBeVisible();
  await expect(group("dress-up").locator('.ribbon-btn[data-cmd="part.fillet"]')).toHaveCount(0);

  // Double-click on a group name: custom text.
  await group("dress-up").locator(".ribbon-group-label").dblclick();
  const input = group("dress-up").locator("input.rbe-rename");
  await input.fill("Mes finitions");
  await input.press("Enter");
  await expect(group("dress-up").locator(".ribbon-group-label")).toHaveText("Mes finitions");

  await bar.getByRole("button", { name: "Terminé" }).click();
  await expect(body).not.toHaveClass(/rbe-editing/);
  await expect(bar).toHaveCount(0);

  // Kept after a reload.
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await expect(btn("part.extrude")).toBeVisible();
  await expect(btn("part.revolve")).toHaveCount(0);
  await expect(group("reference").locator('.ribbon-btn[data-cmd="part.fillet"]')).toBeVisible();
  await expect(group("dress-up").locator(".ribbon-group-label")).toHaveText("Mes finitions");

  // "Hide this button" from the context menu, on the tool of the first step of the guided tour.
  await btn("part.sketch").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Masquer ce bouton" }).click();
  await expect(btn("part.sketch")).toHaveCount(0);

  // The guided tour shows its hidden target for the step, then hides it again.
  const bubble = page.locator(".tour-bubble");
  await page.locator(".tree-tour").click();
  await bubble.getByRole("button", { name: "Commencer" }).click();
  await expect(bubble).toContainText("Choisir le dossier projet");
  await bubble.getByRole("button", { name: "Passer" }).click();
  await expect(bubble).toContainText("Ouvrir une esquisse");
  await expect(btn("part.sketch")).toBeVisible();
  await expect(page.locator(".tour-spot")).toBeVisible();
  await bubble.getByRole("button", { name: "Quitter la visite" }).click();
  await expect(bubble).toHaveCount(0);
  await expect(btn("part.sketch")).toHaveCount(0);

  // Reset of the workbench: default layout, also after a reload.
  await btn("part.extrude").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Personnaliser le ruban…" }).click();
  await bar.getByRole("button", { name: "Réinitialiser cet atelier" }).click();
  await bar.getByRole("button", { name: "Terminé" }).click();
  await expect(btn("part.sketch")).toBeVisible();
  await expect(btn("part.revolve")).toBeVisible();
  await expect(group("dress-up").locator('.ribbon-btn[data-cmd="part.fillet"]')).toBeVisible();
  expect(await body.locator(".ribbon-group-label").allTextContents()).toEqual(defaultLabels);
  await page.reload();
  await expect(status).toContainText("Prêt", { timeout: 30_000 });
  await expect(btn("part.revolve")).toBeVisible();
  expect(await body.locator(".ribbon-group-label").allTextContents()).toEqual(defaultLabels);
  expect(await page.evaluate(() => localStorage.getItem("cad.ribbon.layout.v1"))).toBeNull();

  expect(errors).toEqual([]);
});

/** Same start as above: French, layout cleared once only (kept after the reloads). */
async function start(page: import("@playwright/test").Page, tag: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((key) => {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  }, tag);
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  return errors;
}

/** Tools tab (MeasurePanel): built-in measurement tools and blocks of module tools with stable ids. */
test("ribbon customisation of the Tools tab", async ({ page }) => {
  const errors = await start(page, "rbe-tools");
  const openTools = () => page.getByRole("tab", { name: "Outils", exact: true }).click();
  await openTools();
  const body = page.locator('.ribbon-body[data-rbe-bench="measure"]');
  const btn = (id: string) => body.locator(`.ribbon-btn[data-rid="${id}"]`);
  const group = (id: string) => body.locator(`.ribbon-group[data-gid="${id}"]`);
  await expect(btn("measure.distance")).toBeVisible();
  // The liaison graph sits in the block of the "assembly" module group (stable id mod:assembly).
  await expect(group("mod:assembly").locator('.ribbon-btn[data-rid="measure.liaisons"]')).toBeVisible();

  await btn("measure.angle").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Personnaliser le ruban…" }).click();
  await expect(body).toHaveClass(/rbe-editing/);
  await btn("measure.circle").locator(".rbe-x").click();
  await expect(btn("measure.circle")).toHaveCount(0);
  // A disabled tool (liaison graph without an assembly) can still be moved in edit mode.
  await btn("measure.liaisons").dragTo(group("measure").locator(".ribbon-buttons").first());
  await expect(group("measure").locator('.ribbon-btn[data-rid="measure.liaisons"]')).toBeVisible();
  await page.locator(".rbe-bar").getByRole("button", { name: "Terminé" }).click();

  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await openTools();
  await expect(btn("measure.distance")).toBeVisible();
  await expect(btn("measure.circle")).toHaveCount(0);
  await expect(group("measure").locator('.ribbon-btn[data-rid="measure.liaisons"]')).toBeVisible();
  // The tool still works from its new place (measurement tool chosen).
  await btn("measure.distance").click();
  await expect(btn("measure.distance")).toHaveClass(/pressed/);

  // Reset of this workbench only.
  await btn("measure.angle").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Personnaliser le ruban…" }).click();
  await page.locator(".rbe-bar").getByRole("button", { name: "Réinitialiser cet atelier" }).click();
  await page.locator(".rbe-bar").getByRole("button", { name: "Terminé" }).click();
  await expect(btn("measure.circle")).toBeVisible();
  await expect(group("mod:assembly").locator('.ribbon-btn[data-rid="measure.liaisons"]')).toBeVisible();
  expect(errors).toEqual([]);
});

/** Module tab rendered by the shared editable ribbon (Motion): hide, rename a group, saved in the stored layout. */
test("ribbon customisation of the Motion tab", async ({ page }) => {
  const errors = await start(page, "rbe-motion");
  const status = page.locator(".statusbar");
  const openMotion = async () => {
    const tab = page.locator('.ribbon [role="tab"][data-tab="motion"]');
    if (!(await tab.isVisible())) await page.locator('.ribbon-tabs [data-step="2"]').click();
    if (!(await tab.getAttribute("class"))?.includes("active")) await tab.click();
  };
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await expect(status).toContainText("1 occurrence(s)");
  await openMotion();

  const body = page.locator('.ribbon-body[data-rbe-bench="motion"]');
  const btn = (id: string) => body.locator(`.ribbon-btn[data-rid="${id}"]`);
  const group = (id: string) => body.locator(`.ribbon-group[data-gid="${id}"]`);
  await expect(btn("motion.loop")).toBeVisible();
  await btn("motion.loop").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Masquer ce bouton" }).click();
  await expect(btn("motion.loop")).toHaveCount(0);

  await group("playback").locator(".ribbon-group-label").click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Renommer le groupe" }).click();
  const input = group("playback").locator("input.rbe-rename");
  await input.fill("Lecture rapide");
  await input.press("Enter");
  await page.locator(".rbe-bar").getByRole("button", { name: "Terminé" }).click();
  await expect(group("playback").locator(".ribbon-group-label")).toHaveText("Lecture rapide");

  const stored = JSON.parse((await page.evaluate(() => localStorage.getItem("cad.ribbon.layout.v1"))) ?? "{}");
  expect(stored.benches.motion.hidden).toEqual(["motion.loop"]);
  expect(stored.benches.motion.groups.find((g: { id: string }) => g.id === "playback").label).toBe("Lecture rapide");
  // The other workbenches keep their default layout.
  expect(Object.keys(stored.benches)).toEqual(["motion"]);
  await expect(btn("motion.rewind")).toBeVisible();
  expect(errors).toEqual([]);
});
