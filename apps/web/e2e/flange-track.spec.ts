import { expect, test } from "@playwright/test";

/**
 * Edge flange: once an edge is picked, the length of the straight part and the side of the bend follow the pointer
 * (at the angle of the panel); another edge is still picked by a click; a click elsewhere fixes length and side.
 */

const params = (page: import("@playwright/test").Page) =>
  page.evaluate(async () => {
    const { editingFeature } = await import("/src/store.ts");
    const f = editingFeature();
    return f ? { length: f.params.length, direction: f.params.direction ?? "same", edges: (f.refs ?? []).filter((r) => r.kind === "edge").length } : null;
  });

test("edge flange: length and side follow the pointer, edges stay pickable, a click fixes them", async ({ page }) => {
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

  await page.getByRole("tab", { name: "Tôlerie", exact: true }).click();
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const box = (await page.locator(".viewport").boundingBox())!;
  const o = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.keyboard.press("r");
  await page.mouse.click(o.x, o.y);
  await page.mouse.move(o.x + 60, o.y - 40);
  await page.mouse.click(o.x + 120, o.y - 80);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "Tôle de base" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");

  await page.getByRole("button", { name: "Bord tombé" }).click();
  const panel = page.locator(".property-panel");
  await expect(panel).toContainText("0 arête(s) désignée(s)");
  // First edge: picked as before (no tracking without an edge).
  const x = box.x + box.width / 2;
  let found = false;
  for (let y = box.y + 60; y < box.y + box.height - 60 && !found; y += 3) {
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    found = (await panel.textContent())!.includes("1 arête(s)");
  }
  expect(found).toBe(true);
  const follow = panel.getByLabel("Suivre la souris");
  await expect(follow).toBeChecked();
  await expect(status).toContainText("Prêt");

  // Iso view; points on the axis of each side of the bend, on the screen.
  const target = (side: "same" | "opposite", t: number) =>
    page.evaluate(
      async ({ side, t }) => {
        const { getViewer, editingFeature } = await import("/src/store.ts");
        const { flangeAxes } = await import("/src/extrudeTrack.ts");
        const v = getViewer()!;
        v.setView("iso", false);
        const f = editingFeature()!;
        const axes = flangeAxes(v.meshShown()!, f.id, 90, 2)!;
        const a = axes[side];
        const s = v.worldToScreen({ x: a.c[0] + a.n[0] * t, y: a.c[1] + a.n[1] * t, z: a.c[2] + a.n[2] * t });
        return { x: s.x, y: s.y };
      },
      { side, t },
    );
  const vp = (await page.locator(".viewport").boundingBox())!;
  let at = await target("same", 25);
  await page.mouse.move(vp.x + at.x, vp.y + at.y, { steps: 3 });
  await expect.poll(async () => await params(page)).toEqual({ length: "25", direction: "same", edges: 1 });
  await expect(status).toContainText("Prêt");
  // Other side of the sheet, without clicking: the bend changes side.
  at = await target("opposite", 15);
  await page.mouse.move(vp.x + at.x, vp.y + at.y, { steps: 3 });
  await expect.poll(async () => (await params(page))?.direction).toBe("opposite");
  await expect.poll(async () => (await params(page))?.length).toBe("15");
  await expect(status).toContainText("Prêt");

  // Another edge of the sheet (top face, away from the flange) is still picked by a click.
  const edge = await page.evaluate(async () => {
    const { getViewer, editingFeature } = await import("/src/store.ts");
    const v = getViewer()!;
    const m = v.meshShown()!;
    const id = editingFeature()!.id;
    let best: { p: number[]; d: number } | null = null;
    for (let e = 0; e < m.edgeGroups.length / 3; e++) {
      const name = m.names!.edges[m.edgeGroups[e * 3 + 2]!]!;
      if (name.includes(`${id}/`) || !name.includes("top")) continue;
      const k0 = m.edgeGroups[e * 3]!;
      const k1 = k0 + m.edgeGroups[e * 3 + 1]! - 1;
      const p = [0, 1, 2].map((i) => (m.edges[k0 * 3 + i]! + m.edges[k1 * 3 + i]!) / 2);
      const s = v.worldToScreen({ x: p[0]!, y: p[1]!, z: p[2]! });
      // Farthest from the flange: the edge opposite it.
      let near = Infinity;
      for (let f = 0; f < m.faceGroups.length / 3; f++) {
        if (!m.names!.faces[m.faceGroups[f * 3 + 2]!]!.startsWith(`${id}/`)) continue;
        const k = m.indices[m.faceGroups[f * 3]!]! * 3;
        near = Math.min(near, Math.hypot(m.positions[k]! - p[0]!, m.positions[k + 1]! - p[1]!, m.positions[k + 2]! - p[2]!));
      }
      if (!best || near > best.d) best = { p: [s.x, s.y], d: near };
    }
    return { x: best!.p[0]!, y: best!.p[1]! };
  });
  await page.mouse.move(vp.x + edge.x, vp.y + edge.y, { steps: 3 });
  await page.mouse.click(vp.x + edge.x, vp.y + edge.y);
  await expect(panel).toContainText("2 arête(s)");
  await expect(follow).toBeChecked();
  await expect(status).toContainText("Prêt");

  // A click away from the model: length and side fixed.
  at = await target("same", 30);
  await page.mouse.move(vp.x + at.x, vp.y + at.y, { steps: 3 });
  await expect.poll(async () => await params(page)).toEqual({ length: "30", direction: "same", edges: 2 });
  await page.mouse.click(vp.x + at.x, vp.y + at.y);
  await expect(follow).not.toBeChecked();
  at = await target("opposite", 10);
  await page.mouse.move(vp.x + at.x, vp.y + at.y, { steps: 3 });
  await page.waitForTimeout(300);
  expect(await params(page)).toEqual({ length: "30", direction: "same", edges: 2 });
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Prêt");
  await expect(page.locator(".tree-row.error")).toHaveCount(0);
  expect(errors).toEqual([]);
});
