import { expect, test, type Page } from "@playwright/test";

/** Length of a new extrusion following the pointer, snapped to a vertex of the part, fixed by a click. */

async function rectangleSketch(page: Page, dx: number) {
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const box = (await page.locator(".viewport").boundingBox())!;
  const o = { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 };
  await page.keyboard.press("r");
  await page.mouse.click(o.x, o.y);
  await page.mouse.move(o.x + 30, o.y - 20);
  await page.mouse.click(o.x + 60, o.y - 40);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
}

const depth = (page: Page) =>
  page.evaluate(async () => {
    const { editingFeature } = await import("/src/store.ts");
    const f = editingFeature();
    return f ? { depth: f.params.depth, reverse: f.params.reverse ?? "no" } : null;
  });

test("extrusion: the length follows the pointer, snaps to a vertex, a click fixes it", async ({ page }) => {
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

  // First block, 30 mm high (length typed: the pointer no longer changes it).
  await rectangleSketch(page, 0);
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  const panel = page.locator(".property-panel");
  const follow = panel.getByLabel("Suivre la souris");
  await expect(follow).toBeChecked();
  await panel.getByLabel("Longueur", { exact: false }).last().fill("30");
  await expect(follow).not.toBeChecked();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");

  // Second extrusion beside it: free position of the pointer, then a vertex of the first block.
  await rectangleSketch(page, -300);
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await expect(follow).toBeChecked();
  const vp = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.move(vp.x + 60, vp.y + 140, { steps: 4 });
  await expect.poll(async () => (await depth(page))?.depth).not.toBe("20");

  // Top vertex of the first block (z = 30) on the screen, in the iso view.
  const corner = await page.evaluate(async () => {
    const { getViewer } = await import("/src/store.ts");
    const v = getViewer()!;
    v.setView("iso", false);
    const m = (v as unknown as { payload: { positions: Float32Array; names?: { faces: string[] } } }).payload;
    // Corner of the first block at z = 30: largest x, then smallest y (front right, visible in the iso view).
    let best: [number, number, number] | null = null;
    for (let i = 0; i < m.positions.length; i += 3) {
      const p: [number, number, number] = [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!];
      if (Math.abs(p[2] - 30) < 1e-3 && (!best || p[0] > best[0] || (p[0] === best[0] && p[1] < best[1]))) best = p;
    }
    const s = v.worldToScreen({ x: best![0], y: best![1], z: best![2] });
    return { x: s.x, y: s.y };
  });
  await page.mouse.move(vp.x + corner.x + 3, vp.y + corner.y + 2, { steps: 3 });
  await expect.poll(async () => await depth(page)).toEqual({ depth: "30", reverse: "no" });
  await page.mouse.click(vp.x + corner.x + 3, vp.y + corner.y + 2);
  // « Up to a vertex »: no more length to follow (the checkbox goes away).
  await expect(follow).toHaveCount(0);
  // The pointer no longer changes the length.
  await page.mouse.move(vp.x + 60, vp.y + 140, { steps: 3 });
  await page.waitForTimeout(300);
  expect((await depth(page))?.depth).toBe("30");
  // The click on the vertex made the limit « up to a vertex »: associative.
  await expect(page.locator(".property-panel select").filter({ hasText: "Jusqu'à un sommet" }).first()).toHaveValue("upToVertex");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(page.locator(".tree-row", { hasText: "Extrusion2" })).toBeVisible();

  // The first block grows to 40 mm: the end of the second extrusion follows its vertex.
  const topOfSecond = () =>
    page.evaluate(async () => {
      const { getViewer, state } = await import("/src/store.ts");
      const id = state.doc.features.find((f) => f.name === "Extrusion2")!.id;
      const m = (getViewer() as unknown as { payload: { positions: Float32Array; faceGroups: Int32Array; indices: Uint32Array; names?: { faces: string[] } } }).payload;
      let top = -Infinity;
      for (let f = 0; f < m.faceGroups.length / 3; f++) {
        if (!(m.names?.faces[m.faceGroups[f * 3 + 2]!] ?? "").startsWith(`${id}/end`)) continue;
        const start = m.faceGroups[f * 3]!;
        const count = m.faceGroups[f * 3 + 1]!;
        for (let k = start; k < start + count; k++) top = Math.max(top, m.positions[m.indices[k]! * 3 + 2]!);
      }
      return top;
    });
  await expect.poll(topOfSecond).toBeCloseTo(30, 3);
  await page.evaluate(async () => {
    const { setParamValue, state } = await import("/src/store.ts");
    setParamValue(state.doc.features.find((f) => f.name === "Extrusion1")!.id, "depth", "40");
  });
  await expect.poll(topOfSecond).toBeCloseTo(40, 3);
  expect(errors).toEqual([]);
});
