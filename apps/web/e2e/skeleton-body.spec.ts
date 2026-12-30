import { expect, test, type Page } from "@playwright/test";

type Box = { lo: number[]; hi: number[] };

/** World bounds of the occurrences of the active assembly, by name. */
async function boxes(page: Page): Promise<Record<string, Box>> {
  return page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const out: Record<string, Box> = {};
    for (const l of W.asmLeaves()) {
      const m = W.meshOf(l.partId);
      if (!m) continue;
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      const M = l.matrix;
      for (let i = 0; i < m.positions.length; i += 3) {
        const [x, y, z] = [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!];
        for (let k = 0; k < 3; k++) {
          const v = M[k]! * x + M[4 + k]! * y + M[8 + k]! * z + M[12 + k]!;
          lo[k] = Math.min(lo[k]!, v);
          hi[k] = Math.max(hi[k]!, v);
        }
      }
      out[l.name] = { lo, hi };
    }
    return out;
  });
}

/** Sets a standard view without animation and returns the page coordinates of a world point. */
async function screenOf(page: Page, view: "top" | "bottom", p: number[]): Promise<{ x: number; y: number }> {
  return page.evaluate(
    async ({ view, p }) => {
      const S = await import("/src/store.ts");
      const v = S.getViewer()!;
      v.setView(view, false);
      const s = v.worldToScreen({ x: p[0]!, y: p[1]!, z: p[2]! });
      const r = document.querySelector(".canvas-host")!.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    { view, p },
  );
}

const center = (b: Box, k: number, side: "lo" | "hi") => [0, 1, 2].map((i) => (i === k ? b[side][i]! : (b.lo[i]! + b.hi[i]!) / 2));

test("assembly: skeleton body shown translucent, part coincident on one of its faces, skeleton out of the BOM", async ({ page }) => {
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
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  await page.getByRole("button", { name: "Insérer" }).click();
  await page.getByRole("button", { name: "+ Nouveau squelette" }).click();
  const skel = page.locator(".tree-row:not(.mate-row)", { hasText: "Squelette1" });
  await expect(skel).toContainText("⌗");

  // A body in the skeleton: a box, edited in context.
  await skel.dblclick();
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  await expect(status).toContainText("2 occurrence(s)");

  // The part floats, away from the skeleton.
  await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const c = W.ws.asm!.components.find((x) => !x.skeleton)!;
    W.updateComponent(c.id, { fixed: false, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 200, 0, 37, 1] });
  });
  await expect.poll(async () => Object.keys(await boxes(page)).length, { timeout: 15_000 }).toBe(2);
  const before = await boxes(page);
  const skelBox = before["Squelette1"]!;
  const partName = Object.keys(before).find((n) => n !== "Squelette1")!;

  // The skeleton body is drawn as a translucent reference body, target of the constraints.
  const flags = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const layer = (S.getViewer() as unknown as { assembly: { snapTargets(): { key: string; reference: boolean; mesh: { material: { opacity: number } } }[] } }).assembly;
    return layer.snapTargets().map((t) => ({ reference: t.reference, opacity: t.mesh.material.opacity }));
  });
  expect(flags).toHaveLength(2);
  expect(flags.filter((f) => f.reference)).toHaveLength(1);
  expect(flags.find((f) => f.reference)!.opacity).toBeLessThan(0.5);

  // A plain click on the translucent skeleton does not select it (it never hides the parts).
  const top = await screenOf(page, "top", center(skelBox, 2, "hi"));
  await page.mouse.click(top.x, top.y);
  await page.waitForTimeout(300);
  expect(await page.evaluate(async () => (await import("/src/workspace.ts")).ws.selection.length)).toBe(0);

  // Coincident: top face of the skeleton box (picked in the view), then bottom face of the part.
  await page.getByRole("button", { name: "Coïncidence" }).click();
  await page.mouse.click(top.x, top.y);
  await expect(page.getByText("Premier élément : Squelette1")).toBeVisible();
  const bottom = await screenOf(page, "bottom", center(before[partName]!, 2, "lo"));
  await page.mouse.click(bottom.x, bottom.y);
  await expect(page.getByTitle("Coïncidence · Squelette1 ↔ Pièce1 <1>")).toBeVisible();

  await expect.poll(async () => (await boxes(page))[partName]!.lo[2], { timeout: 10_000 }).toBeCloseTo(skelBox.hi[2]!, 4);
  const after = await boxes(page);
  // The skeleton stays in place; the part keeps its X, Y.
  expect(after["Squelette1"]).toEqual(skelBox);
  expect(after[partName]!.lo[0]).toBeCloseTo(before[partName]!.lo[0]!, 4);

  await page.evaluate(async () => (await import("/src/store.ts")).getViewer()!.setView("iso", false));
  await page.waitForTimeout(300);
  await page.screenshot({ path: process.env.SHOT_SKELETON ?? "test-results/skeleton-body-ghost.png" });

  // Display of the skeleton bodies from its context menu: wire, then hidden (sketches only).
  const targets = () =>
    page.evaluate(async () => {
      const S = await import("/src/store.ts");
      const layer = (S.getViewer() as unknown as { assembly: { snapTargets(): { reference: boolean; mesh: { material: { opacity: number } } }[] } }).assembly;
      return layer.snapTargets().map((t) => ({ reference: t.reference, opacity: t.mesh.material.opacity }));
    });
  await skel.click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Squelette : corps filaires" }).click();
  await expect.poll(async () => (await targets()).find((t) => t.reference)?.opacity).toBe(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: process.env.SHOT_SKELETON_WIRE ?? "test-results/skeleton-body-wire.png" });
  await skel.click({ button: "right" });
  await expect(page.locator(".menu-popup.context").getByRole("button", { name: "✓ Squelette : corps filaires" })).toBeVisible();
  await page.locator(".menu-popup.context").getByRole("button", { name: "Squelette : corps masqués" }).click();
  await expect.poll(async () => (await targets()).length).toBe(1);
  // The constraint keeps the part in place.
  expect((await boxes(page))[partName]!.lo[2]).toBeCloseTo(skelBox.hi[2]!, 4);

  // Bill of materials: the part alone.
  const bom = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    return W.bomOf(W.ws.asm).map((r) => r.reference);
  });
  expect(bom).toEqual(["Pièce1"]);
  expect(errors).toEqual([]);
});
