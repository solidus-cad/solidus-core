import { expect, test, type Page } from "@playwright/test";

/**
 * "Derive" feature (reference mode): a part brings in a plane and a parameter published by a skeleton part, sketches on
 * the derived plane with the derived parameter, follows the skeleton through "Update", keeps a frozen copy, and reports
 * an interface deleted from the skeleton.
 */

/** Bounds of the active part's mesh. */
async function bounds(page: Page): Promise<{ lo: number[]; hi: number[] } | null> {
  return page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const m = S.lastPartResult()?.mesh;
    if (!m || m.positions.length < 3) return null;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, m.positions[i + k]!);
        hi[k] = Math.max(hi[k]!, m.positions[i + k]!);
      }
    return { lo, hi };
  });
}

/** Changes the skeleton (its own tab), then comes back to the part. */
async function editSkeleton(page: Page, mutate: string): Promise<void> {
  await page.evaluate(async (code) => {
    const W = await import("/src/workspace.ts");
    const S = await import("/src/store.ts");
    const part = W.ws.activeId;
    const skel = W.ws.entries.find((e) => e.name === "Squelette")!.id;
    W.activate(skel);
    S.commit(new Function("d", code) as (d: unknown) => void);
    await new Promise((r) => setTimeout(r, 300));
    W.activate(part);
  }, mutate);
}

test("derive: plane and parameter of a skeleton, update, frozen copy, interface deleted", async ({ page }) => {
  test.setTimeout(120_000);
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

  // Skeleton: reference plane at z = H (40) published as "Plan de joint", parameter E (80) published as "Entraxe".
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    S.commit((d) => {
      d.name = "Squelette";
      d.parameters = [
        { name: "H", expr: "40" },
        { name: "E", expr: "80" },
      ];
      d.features = [{ id: "pj", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "base", name: "XY" }], distance: "H" } }];
      d.rollback = 1;
      d.interfaces = [
        { id: "ij", name: "Plan de joint", kind: "plane", ref: { sketch: "pj", entity: "plane" } },
        { id: "ie", name: "Entraxe", kind: "param", ref: { param: "E" } },
      ];
    });
    await new Promise((r) => setTimeout(r, 300));
    W.newPart();
  });
  await expect(page.locator(".tree-row", { hasText: "Plan1" })).toHaveCount(0);

  // Derive: the skeleton as source, both interfaces, follow the source.
  await page.getByRole("button", { name: "Dériver", exact: true }).click();
  const panel = page.getByTestId("derive-panel");
  await expect(panel).toBeVisible();
  await panel.getByLabel("Pièce source", { exact: true }).selectOption({ label: "Squelette" });
  const ifaces = panel.getByTestId("derive-iface");
  await expect(ifaces).toHaveCount(2);
  await ifaces.filter({ hasText: "Plan de joint" }).locator("input").check();
  await ifaces.filter({ hasText: "Entraxe" }).locator("input").check();
  await expect(panel.locator(".panel-error")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: process.env.SHOT_DERIVE_PANEL ?? "test-results/derive-panel.png" });
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(panel).toHaveCount(0);
  const deriveRow = page.locator(".tree-row:not(.derive-item)", { hasText: "Dériver1" });
  await expect(deriveRow).toBeVisible();
  await expect(deriveRow).not.toHaveClass(/error/);
  await expect(page.getByTestId("derive-item")).toHaveCount(2);

  // The derived parameter is listed (read-only) with the parameters.
  await page.locator(".tree-section-title", { hasText: "Paramètres" }).click();
  await expect(page.getByTestId("derived-param")).toContainText("Entraxe");

  // Sketch on the derived plane (selected in the tree), a rectangle Entraxe × 20, extruded 10 mm.
  await page.getByTestId("derive-item").filter({ hasText: "Plan de joint" }).click();
  await page.getByRole("button", { name: "Esquisse", exact: true }).first().click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const plane = await page.evaluate(async () => (await import("/src/store.ts")).editingSketch()?.plane.datum);
  expect(plane).toMatch(/:ij$/);
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.updateSketch((s) => {
      s.geometry = [
        { id: "b", type: "point", x: 10, y: 0 },
        { id: "c", type: "point", x: 10, y: 10 },
        { id: "d", type: "point", x: 0, y: 10 },
        { id: "l1", type: "line", p1: "O", p2: "b" },
        { id: "l2", type: "line", p1: "b", p2: "c" },
        { id: "l3", type: "line", p1: "c", p2: "d" },
        { id: "l4", type: "line", p1: "d", p2: "O" },
      ];
      s.constraints = [
        { id: "h1", type: "horizontal", a: "l1" },
        { id: "h2", type: "horizontal", a: "l3" },
        { id: "v1", type: "vertical", a: "l2" },
        { id: "v2", type: "vertical", a: "l4" },
      ];
      s.dimensions = [
        { id: "dw", type: "distance", a: "l1", value: "Entraxe", driving: true },
        { id: "dh", type: "distance", a: "l2", value: "20", driving: true },
      ];
    });
  });
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await page.evaluate(async () => (await import("/src/store.ts")).setFeatureParam("depth", "10"));
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 16 cm³", { timeout: 15_000 });
  let b = (await bounds(page))!;
  expect(b.lo[2]).toBeCloseTo(40, 4);
  expect(b.hi[0]! - b.lo[0]!).toBeCloseTo(80, 4);

  // The skeleton changes (z = 55, Entraxe 100): update available, then the part follows.
  await editSkeleton(page, 'd.parameters = [{ name: "H", expr: "55" }, { name: "E", expr: "100" }];');
  await expect(page.getByTestId("derive-badge")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("derive-badge")).toHaveAttribute("title", /Mise à jour disponible/);
  b = (await bounds(page))!;
  expect(b.lo[2]).toBeCloseTo(40, 4);
  await page.screenshot({ path: process.env.SHOT_DERIVE ?? "test-results/derive-badge.png" });
  await page.getByTestId("derive-update").click();
  await expect(page.getByTestId("derive-badge")).toHaveCount(0);
  await expect(status).toContainText("Volume 20 cm³", { timeout: 15_000 });
  b = (await bounds(page))!;
  expect(b.lo[2]).toBeCloseTo(55, 4);
  expect(b.hi[0]! - b.lo[0]!).toBeCloseTo(100, 4);

  // Frozen: the skeleton changes again (z = 70), the part keeps its copy.
  await deriveRow.dblclick();
  await expect(panel).toBeVisible();
  await panel.getByLabel("Figer la copie actuelle").check();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await editSkeleton(page, 'd.parameters = [{ name: "H", expr: "70" }, { name: "E", expr: "100" }];');
  await expect(page.getByTestId("derive-frozen")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("derive-badge")).toHaveCount(0);
  b = (await bounds(page))!;
  expect(b.lo[2]).toBeCloseTo(55, 4);

  // Follow again, then the "Plan de joint" interface is deleted from the skeleton: after the update, explicit error.
  await deriveRow.dblclick();
  await panel.getByLabel("Suivre la source (mise à jour proposée)").check();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await editSkeleton(page, 'd.interfaces = d.interfaces.filter((i) => i.name !== "Plan de joint");');
  await expect(page.getByTestId("derive-badge")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("derive-badge")).toHaveAttribute("title", /Interface « Plan de joint » introuvable/);
  await page.getByTestId("derive-update").click();
  await expect(deriveRow).toHaveClass(/error/, { timeout: 15_000 });
  await expect(deriveRow).toHaveAttribute("title", "Interface « Plan de joint » introuvable dans Squelette");
  expect(errors).toEqual([]);
});

test("derive: AI tool derive_interfaces creates the feature, then updates it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  const out = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const H = await import("/src/host.ts");
    S.commit((d) => {
      d.name = "Squelette";
      d.parameters = [{ name: "E", expr: "80" }];
      d.features = [{ id: "pj", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "base", name: "XY" }], distance: "40" } }];
      d.rollback = 1;
      d.interfaces = [
        { id: "ij", name: "Plan de joint", kind: "plane", ref: { sketch: "pj", entity: "plane" } },
        { id: "ie", name: "Entraxe", kind: "param", ref: { param: "E" } },
      ];
    });
    await new Promise((r) => setTimeout(r, 300));
    const skel = W.ws.activeId;
    W.newPart();
    const part = W.ws.activeId;
    const tool = (id: string) => H.contributions("aiTools").find((t) => t.id === id)!;
    const text = (r: { content: { text: string }[]; isError?: boolean }) => (r.isError ? `ERROR ${r.content[0]!.text}` : JSON.parse(r.content[0]!.text));
    const unknown = text(await tool("derive_interfaces").run({ source: "Nope" }));
    const created = text(await tool("derive_interfaces").run({ source: "Squelette", interfaces: ["Plan de joint", "Entraxe"] }));
    const scope = S.parameterScope().get("Entraxe");
    W.activate(skel);
    S.commit((d) => void (d.parameters = [{ name: "E", expr: "100" }]));
    await new Promise((r) => setTimeout(r, 300));
    W.activate(part);
    const updated = text(await tool("derive_interfaces").run({ update: created.name }));
    return { unknown, created, scope, updated, after: S.parameterScope().get("Entraxe") };
  });
  expect(out.unknown).toMatch(/^ERROR source part not open: "Nope" \(open parts: Squelette\)/);
  expect(out.created.name).toBe("Dériver1");
  expect(out.created.items).toEqual([
    { interface: "Plan de joint", kind: "plane", plane: { id: `${out.created.id}:ij`, origin: [0, 0, 40], normal: [0, 0, 1] } },
    { interface: "Entraxe", parameter: "Entraxe", value: 80 },
  ]);
  expect(out.scope).toBe(80);
  expect(out.updated.updated).toBe("Dériver1");
  expect(out.after).toBe(100);
  await expect(page.getByTestId("derive-item")).toHaveCount(2);
  expect(errors).toEqual([]);
});
