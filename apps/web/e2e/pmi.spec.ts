import { expect, test } from "@playwright/test";

/** PMI: 3D dimensions created from the Tools tab, kept in the document, with tolerance, undo and display toggle. */
test("PMI: 3D dimensions kept on the part", async ({ page }) => {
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
  await expect(status).toContainText("Volume");

  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Cote 3D" }).click();
  const panel = page.locator(".measure-panel");
  await expect(panel).toContainText("Aucune cote 3D");
  const canvas = page.locator(".canvas-host canvas");
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // Distance: two points, then a click places the (horizontal / vertical) dimension; the picking starts again.
  await page.mouse.move(cx - 40, cy - 10);
  await page.mouse.click(cx - 40, cy - 10);
  await page.mouse.move(cx + 40, cy + 10);
  await page.mouse.click(cx + 40, cy + 10);
  await page.mouse.move(cx, cy - 150);
  await page.mouse.click(cx, cy - 150);
  await expect(panel.locator(".pmi-list li")).toHaveCount(1);
  await expect(page.locator(".pmi-label")).toHaveCount(1);

  // Diameter of the cylindrical face.
  await panel.getByRole("radio", { name: "Diamètre / rayon" }).click();
  await page.mouse.move(cx, cy + 30);
  await page.mouse.click(cx, cy + 30);
  await expect(panel.locator(".pmi-list li")).toHaveCount(2);
  const dia = page.locator(".pmi-label", { hasText: "⌀" });
  await expect(dia).toHaveCount(1);
  await expect(dia).toHaveText("⌀ 30");

  // The diameter follows the model: radius of the cylinder 15 → 20.
  await page.locator(".tree-row", { hasText: "Cylindre1" }).dblclick();
  await page.locator(".property-panel").getByLabel("Rayon").fill("20");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(dia).toHaveText("⌀ 40");
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Cote 3D" }).click();

  // Tolerance written after the value.
  await panel.getByLabel("Tolérance 2").fill("H7");
  await panel.getByLabel("Tolérance 2").press("Enter");
  await expect(dia).toContainText("H7");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/pmi.png" });

  // Kept when the tool is closed; hidden by the toggle.
  await panel.getByRole("button", { name: "Fermer la mesure" }).click();
  await expect(page.locator(".pmi-label")).toHaveCount(2);
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Afficher les cotes" }).click();
  await expect(page.locator(".pmi-label")).toHaveCount(0);
  await page.getByRole("button", { name: "Afficher les cotes" }).click();
  await expect(page.locator(".pmi-label")).toHaveCount(2);

  // Undo removes the tolerance, then the change of radius, then the diameter.
  await page.locator(".canvas-host canvas").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await expect(dia).toHaveText("⌀ 40");
  await page.keyboard.press("Control+z");
  await expect(dia).toHaveText("⌀ 30");
  await page.keyboard.press("Control+z");
  await expect(page.locator(".pmi-label")).toHaveCount(1);
  expect(errors).toEqual([]);
});

/** PMI in an assembly: anchored to the occurrences, the dimension follows a part that moves. */
test("PMI: dimension between two occurrences follows them", async ({ page }) => {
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
  await page.getByRole("tab", { name: "Assemblage", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Insérer" }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("2 occurrence(s)");
  // Distance between the origins of the two boxes, then the second one moves 50 mm further along X.
  const before = await page.evaluate(async () => {
    const ws = await import("/src/workspace.ts");
    const pmi = await import("/src/pmi.ts");
    const [a, b] = ws.asmLeaves();
    const ma = ws.leafMatrix(a!.key)!;
    const mb = ws.leafMatrix(b!.key)!;
    pmi.addPmi({ id: "d1", kind: "distance", at: [{ occ: a!.key, p: [0, 0, 0] }, { occ: b!.key, p: [0, 0, 0] }], offset: [0, 0, 20] });
    return { key: b!.key, mb, d: Math.hypot(mb[12]! - ma[12]!, mb[13]! - ma[13]!, mb[14]! - ma[14]!) };
  });
  const label = page.locator(".pmi-label");
  await expect(label).toHaveCount(1);
  const value = async () => Number((await label.textContent())!.replace(/\s/g, "").replace(",", "."));
  expect(Math.abs((await value()) - before.d)).toBeLessThan(0.01);
  await page.evaluate(async (b) => {
    const ws = await import("/src/workspace.ts");
    const m = [...b.mb];
    m[12] = m[12]! + 50;
    ws.moveComponent(b.key, m, true);
  }, before);
  await expect.poll(value).not.toBeCloseTo(before.d, 1);
  const after = await page.evaluate(async () => {
    const ws = await import("/src/workspace.ts");
    const [a, b] = ws.asmLeaves();
    const ma = ws.leafMatrix(a!.key)!;
    const mb = ws.leafMatrix(b!.key)!;
    return Math.hypot(mb[12]! - ma[12]!, mb[13]! - ma[13]!, mb[14]! - ma[14]!);
  });
  expect(Math.abs((await value()) - after)).toBeLessThan(0.01);
  // Saved in the assembly document.
  expect(await page.evaluate(async () => (await import("/src/workspace.ts")).ws.asm?.pmi?.length)).toBe(1);
  expect(errors).toEqual([]);
});

test("PMI: angle between two faces", async ({ page }) => {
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
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Cote 3D" }).click();
  await page.locator(".measure-panel").getByRole("radio", { name: "Angle" }).click();
  const box = (await page.locator(".canvas-host canvas").boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // Top face, then a side face.
  await page.mouse.move(cx, cy - 60);
  await page.mouse.click(cx, cy - 60);
  await page.mouse.move(cx - 60, cy + 60);
  await page.mouse.click(cx - 60, cy + 60);
  await expect(page.locator(".pmi-label")).toHaveText("90°");
});

/** PMI distance horizontal / vertical: the cursor above / below or left / right of the points chooses, a click places it. */
test("PMI: horizontal / vertical distance chosen with the cursor", async ({ page }) => {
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
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Cote 3D" }).click();
  const panel = page.locator(".measure-panel");
  const hv = panel.getByLabel("Horizontale / verticale");
  await expect(hv).toBeChecked();
  const box = (await page.locator(".canvas-host canvas").boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // Front view: X horizontal, Z vertical on the screen.
  await page.evaluate(async () => (await import("/src/store.ts")).getViewer()!.setView("front", false));
  await page.waitForTimeout(200);
  const pending = () => page.evaluate(async () => (await import("/src/pmi.ts")).pmiPending()?.dir?.map((x) => Math.round(x)).join(",") ?? null);

  // Two points of the front face, apart in X and Z.
  await page.mouse.click(cx - 50, cy - 30);
  await page.mouse.click(cx + 40, cy + 40);
  await expect(panel).toContainText("Déplacez la souris");
  await page.mouse.move(cx, cy - 250);
  await expect.poll(pending).not.toBeNull();
  const horizontal = await pending();
  expect(horizontal).toBe("1,0,0");
  await page.mouse.move(cx + 280, cy + 5);
  await expect.poll(pending).not.toBe(horizontal);
  const vertical = await pending();
  expect(vertical).toMatch(/^0,0,-?1$/);
  // Back above: horizontal again, then the click validates.
  await page.mouse.move(cx, cy - 250);
  await expect.poll(pending).toBe(horizontal);
  await page.mouse.move(cx + 280, cy + 5);
  await expect.poll(pending).toBe(vertical);
  await page.mouse.click(cx + 280, cy + 5);
  await expect(panel.locator(".pmi-list li")).toHaveCount(1);
  await expect.poll(pending).toBeNull();
  // Value = projection of the two points on the measured axis.
  const saved = await page.evaluate(async () => {
    const n = (await import("/src/store.ts")).state.doc.pmi![0]!;
    const [a, b] = n.at;
    return { dir: n.dir!.map((x) => Math.round(x)).join(","), value: Math.abs([0, 1, 2].reduce((s, i) => s + (b!.p[i]! - a!.p[i]!) * n.dir![i]!, 0)) };
  });
  expect(saved.dir).toBe(vertical);
  const label = page.locator(".pmi-label");
  await expect(label).toHaveCount(1);
  expect(Math.abs(Number((await label.textContent())!.replace(/\s/g, "").replace(",", ".")) - saved.value)).toBeLessThan(0.01);
  await page.screenshot({ path: "test-results/pmi-hv.png" });

  // Escape during the placement cancels it.
  await page.mouse.click(cx - 50, cy - 30);
  await page.mouse.click(cx + 40, cy + 40);
  await page.mouse.move(cx, cy - 250);
  await expect.poll(pending).not.toBeNull();
  await page.keyboard.press("Escape");
  await expect.poll(pending).toBeNull();
  await expect(panel.locator(".pmi-list li")).toHaveCount(1);

  // Unchecked: point to point, added at the second click.
  await panel.getByLabel("Horizontale / verticale").uncheck();
  await page.mouse.click(cx - 50, cy - 30);
  await page.mouse.click(cx + 40, cy + 40);
  await expect(panel.locator(".pmi-list li")).toHaveCount(2);
  expect(await page.evaluate(async () => (await import("/src/store.ts")).state.doc.pmi![1]!.dir)).toBeUndefined();
  expect(errors).toEqual([]);
});
