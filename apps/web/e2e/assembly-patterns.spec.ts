import { expect, test } from "@playwright/test";

test("assembly: linear, circular and mirror patterns of occurrences", async ({ page }) => {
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

  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer", exact: true }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await expect(status).toContainText("1 occurrence(s)");
  const row = (name: string) => page.locator(".tree-row:not(.mate-row)", { hasText: name });
  const panel = page.locator(".pattern-panel");
  const ok = () => panel.getByRole("button", { name: "✓ Valider" }).click();

  // Linear: 3 occurrences along X (seed included), 50 mm apart.
  await row("Pièce1 <1>").click();
  await page.getByRole("button", { name: "Linéaire", exact: true }).click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Pièce1 <1>");
  await expect(status).toContainText("3 occurrence(s)");
  await ok();
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".tree-section", { hasText: "Répétitions" })).toContainText("Répétition linéaire 1");
  await expect(row("Pièce1 <1> (2)")).toHaveCount(1);
  await expect(row("Pièce1 <1> (3)")).toHaveCount(1);

  // A single history entry for the whole pattern.
  await page.keyboard.press("Control+z");
  await expect(status).toContainText("1 occurrence(s)");
  await page.keyboard.press("Control+y");
  await expect(status).toContainText("3 occurrence(s)");

  // Editing: the count changes the copies live.
  await page.locator(".tree-row", { hasText: "Répétition linéaire 1" }).dblclick();
  await panel.locator(".field", { hasText: "Nombre" }).first().locator("input").fill("4");
  await expect(status).toContainText("4 occurrence(s)");
  await ok();

  // Deleting a copy skips it; the context menu brings it back.
  await row("Pièce1 <1> (3)").click();
  await page.keyboard.press("Delete");
  await expect(status).toContainText("3 occurrence(s)");
  await page.locator(".tree-row", { hasText: "Répétition linéaire 1" }).click({ button: "right" });
  await page.getByRole("button", { name: "Rétablir les copies supprimées" }).click();
  await expect(status).toContainText("4 occurrence(s)");
  // Copies listed in index order under their pattern.
  const linear = page.locator(".asm-group", { has: page.locator(".tree-row", { hasText: "Répétition linéaire 1" }) });
  await expect(linear.locator(".group-children .tree-row .name")).toHaveText(["Pièce1 <1> (2)", "Pièce1 <1> (3)", "Pièce1 <1> (4)"]);

  // Circular: 4 around Z (3 copies).
  await row("Pièce1 <1>").first().click();
  await page.getByRole("button", { name: "Circulaire", exact: true }).click();
  await panel.locator(".field", { hasText: "Nombre" }).first().locator("input").fill("4");
  await ok();
  await expect(status).toContainText("7 occurrence(s)");

  // Mirror, same part.
  await row("Pièce1 <1>").first().click();
  await page.getByRole("button", { name: "Symétrie", exact: true }).click();
  await ok();
  await expect(status).toContainText("8 occurrence(s)");
  await expect(page.locator(".tree-row", { hasText: "Symétrie 1" })).toHaveCount(1);

  // Mirror, opposite hand: a mirrored part is created (same volume as the original).
  await row("Pièce1 <1>").first().click();
  await page.getByRole("button", { name: "Symétrie", exact: true }).click();
  await panel.locator(".field", { hasText: "Copie" }).locator("select").selectOption("opposite");
  await ok();
  await expect(status).toContainText("9 occurrence(s)");
  await expect(page.locator(".doc-tab", { hasText: "Pièce1 (sym.)" })).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("patterns.png") });
  await page.locator(".doc-tab", { hasText: "Pièce1 (sym.)" }).click();
  await expect(status).toContainText("Volume 240 cm³", { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test("assembly: patterns on the points and along the curve of a skeleton sketch", async ({ page }) => {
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

  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  await page.getByRole("button", { name: "Insérer", exact: true }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await page.getByRole("button", { name: "Insérer", exact: true }).click();
  await page.getByRole("button", { name: "+ Nouveau squelette" }).click();
  const skel = page.locator(".tree-row", { hasText: "Squelette1" });

  // Skeleton sketch: an open polyline (two lines) and two isolated points.
  await skel.dblclick();
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const o = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = o.x + o.width / 2;
  const oy = o.y + o.height / 2;
  await page.keyboard.press("l");
  await page.mouse.click(ox + 40, oy - 120);
  await page.mouse.click(ox + 200, oy - 120);
  await page.mouse.click(ox + 200, oy - 260);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve")).toHaveCount(2);
  await page.getByRole("button", { name: "Point", exact: true }).click();
  await page.mouse.click(ox - 150, oy + 100);
  await page.mouse.click(ox - 250, oy + 100);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  await expect(status).toContainText("2 occurrence(s)");

  const row = (name: string) => page.locator(".tree-row:not(.mate-row)", { hasText: name });
  const panel = page.locator(".pattern-panel");

  // On points: a copy on each isolated point.
  await row("Pièce1 <1>").click();
  await page.getByRole("button", { name: "Sur points", exact: true }).click();
  await expect(panel.locator(".field", { hasText: "Esquisse squelette" }).locator("option:checked")).toHaveText(/Esquisse1 \(2\)/);
  await expect(status).toContainText("4 occurrence(s)");
  await panel.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".tree-row", { hasText: "Répétition sur points 1" })).toContainText("2");

  // Along the curve: 3 occurrences spread over the polyline, turned with its tangent.
  await row("Pièce1 <1>").first().click();
  await page.getByRole("button", { name: "Sur courbe", exact: true }).click();
  await panel.locator(".field", { hasText: "Nombre" }).first().locator("input").fill("3");
  await panel.locator(".field", { hasText: "Orientation" }).locator("select").selectOption("tangent");
  await expect(status).toContainText("6 occurrence(s)");
  await panel.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("skeleton-patterns.png") });

  // The copies follow the sketch: one more point → one more copy.
  await skel.dblclick();
  await page.locator(".tree-row", { hasText: "Esquisse1" }).dblclick();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  await page.getByRole("button", { name: "Point", exact: true }).click();
  await page.mouse.click(ox - 350, oy + 100);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  await expect(status).toContainText("7 occurrence(s)", { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test("assembly: pattern along the edges of a part, from a picked start point", async ({ page }) => {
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
  await page.getByRole("button", { name: "Cylindre" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await page.waitForTimeout(1500);
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Insérer", exact: true }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("2 occurrence(s)");
  await page.waitForTimeout(800);
  const row = (name: string) => page.locator(".tree-row:not(.mate-row)", { hasText: name });
  const panel = page.locator(".pattern-panel");

  // No skeleton curve: the path is picked on the edges of a part, right away.
  await row("Pièce1 <1>").click();
  await page.getByRole("button", { name: "Sur courbe", exact: true }).click();
  await expect(panel.locator(".field", { hasText: "Trajectoire" }).locator("select")).toHaveValue("edges");
  await expect(panel).toContainText("À désigner dans la vue…");
  // An edge under the pointer turns the cursor into a crosshair.
  const canvas = page.locator(".viewport canvas").first();
  const hit = await canvas.evaluate((c) => {
    const r = c.getBoundingClientRect();
    for (let y = r.top + 40; y < r.bottom - 40; y += 6) {
      for (let x = r.left + 40; x < r.right - 40; x += 6) {
        c.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
        if ((c as HTMLCanvasElement).style.cursor === "crosshair") return { x, y };
      }
    }
    return null;
  });
  expect(hit).not.toBeNull();
  await page.mouse.click(hit!.x, hit!.y);
  await expect(panel).toContainText("1 arête(s)");
  // Default count 4: 3 copies along the edge.
  await expect(status).toContainText("5 occurrence(s)");
  await expect(panel.locator(".panel-error")).toHaveCount(0);

  // Start point: a point of the edge.
  await panel.locator(".field", { hasText: "Point de départ" }).locator(".refs-box").click();
  await page.mouse.click(hit!.x, hit!.y);
  await expect(panel).toContainText("Point désigné");
  await panel.getByLabel("Inverser le sens").click();
  await expect(panel.locator(".panel-error")).toHaveCount(0);
  await expect(status).toContainText("5 occurrence(s)");
  await page.screenshot({ path: test.info().outputPath("edge-path-editing.png") });
  await panel.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("edge-path-pattern.png") });

  // Saved with the pattern: editing it again shows the picked edges and start point.
  await page.locator(".tree-row", { hasText: "Répétition sur courbe 1" }).dblclick();
  await expect(panel).toContainText("1 arête(s)");
  await expect(panel).toContainText("Point désigné");
  await panel.getByRole("button", { name: "✕ Annuler" }).click();
  expect(errors).toEqual([]);
});

test("assembly: mirror of a sub-assembly about the mid-plane of its bounding box", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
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
  // Sub-assembly: two parts side by side (its origin at one end, far from its middle).
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Insérer", exact: true }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("2 occurrence(s)");
  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: "Nouveau document" }).click();
  await page.getByRole("button", { name: "Nouvel assemblage" }).click();
  await page.getByRole("button", { name: "Insérer", exact: true }).click();
  await page.locator(".insert-row", { hasText: "Assemblage1" }).click();
  await expect(status).toContainText("1 occurrence(s)");
  const panel = page.locator(".pattern-panel");
  // Mirror about YZ shifted by −10 mm (x = −10): the copy must lie on the other side, 20 mm away; mirrored about
  // the origin of the sub-assembly, it overlapped the original.
  await page.locator(".tree-row:not(.mate-row)", { hasText: "Assemblage1 <1>" }).first().click();
  await page.getByRole("button", { name: "Symétrie", exact: true }).click();
  await panel.locator(".field", { hasText: "Décalage du plan" }).locator("input").fill("-10");
  await panel.locator(".field", { hasText: "Copie" }).locator("select").selectOption("opposite");
  await panel.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("pas de version symétrique");
  await expect(status).toContainText("2 occurrence(s)");
  await page.getByRole("button", { name: "Interférences" }).click();
  await expect(page.locator(".tree-section", { hasText: "Interférences" }).getByText("Aucune interférence")).toBeVisible();
  expect(errors).toEqual([]);
});
