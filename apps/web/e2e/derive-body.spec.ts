import { expect, test, type Page } from "@playwright/test";

/**
 * "Derive" feature in body mode: a box of a skeleton published as the body "Enveloppe moteur" becomes the starting body
 * of a part (exact BRep, faces named after the skeleton), a hole and a fillet are placed on it; the skeleton box changes,
 * the update follows and the hole and the fillet hold. A second part removes the same body from a block (op cut). An
 * envelope reserved on the body is detailed as a new part starting from its volume.
 */

async function start(page: Page, errors: string[]): Promise<void> {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
}

/** Volume (mm³), bounds and feature states of the active part's last recompute. */
async function result(page: Page): Promise<{ volume: number; lo: number[]; hi: number[]; ok: boolean[] } | null> {
  return page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const r = S.lastPartResult();
    const m = r?.mesh;
    if (!r || !m || m.positions.length < 3) return null;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, m.positions[i + k]!);
        hi[k] = Math.max(hi[k]!, m.positions[i + k]!);
      }
    return { volume: r.mass?.volume ?? 0, lo, hi, ok: r.statuses.map((s) => s.ok) };
  });
}

/** Changes the skeleton (its own tab), then comes back to the active part. */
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

/** Derive panel: the skeleton as source, the body interface checked with operation `op`. */
async function deriveBody(page: Page, op: "new" | "cut"): Promise<void> {
  await page.getByRole("button", { name: "Dériver", exact: true }).click();
  const panel = page.getByTestId("derive-panel");
  await expect(panel).toBeVisible();
  await panel.getByLabel("Pièce source", { exact: true }).selectOption({ label: "Squelette" });
  const row = panel.getByTestId("derive-iface").filter({ hasText: "Enveloppe moteur" });
  await row.locator("input").check();
  const select = row.getByTestId("derive-op");
  await expect(select).toHaveValue("new");
  if (op !== "new") await select.selectOption(op);
  await expect(panel.locator(".panel-error")).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(panel).toHaveCount(0);
}

test("derive body: starting body with a hole and a fillet that follow the skeleton, removal in a second part", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");

  // Skeleton: a box 60 × 40 × 20 published as the body "Enveloppe moteur".
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      d.name = "Squelette";
      d.parameters = [
        { name: "W", expr: "60" },
        { name: "H", expr: "20" },
      ];
      d.features = [{ id: "env", type: "box", name: "Volume moteur", params: { op: "add", x: "0", y: "0", z: "0", width: "W", depth: "40", height: "H" } }];
      d.rollback = 1;
      d.interfaces = [{ id: "ienv", name: "Enveloppe moteur", kind: "body", ref: { body: "env" } }];
    });
  });
  await expect(status).toContainText("Volume 48 cm³");
  await page.evaluate(async () => (await import("/src/workspace.ts")).newPart());

  // Part: Derive the body (new body), then a through hole (sketch on XY, upward) and a fillet on a derived edge.
  await deriveBody(page, "new");
  await expect(status).toContainText("Volume 48 cm³", { timeout: 15_000 });
  const deriveRow = page.locator(".tree-row:not(.derive-item)", { hasText: "Dériver1" });
  await expect(deriveRow).not.toHaveClass(/error/);
  const edge = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const r = S.lastPartResult()!;
    // An edge of the derived body, designated by its name only (the fillet below has a wrong point on purpose).
    return { faces: r.mesh.names!.faces, edge: r.mesh.names!.edges.find((n) => n.includes("drv(ienv,"))! };
  });
  expect(edge.faces.length).toBe(6);
  expect(edge.faces.every((n) => n.includes("/drv(ienv,env/"))).toBe(true);
  await page.evaluate(async (edgeName) => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      const sk = { plane: { base: "XY" as const, offset: "0" }, geometry: [{ id: "c", type: "point" as const, x: 30, y: 20 }], constraints: [], dimensions: [] };
      d.features.push(
        { id: "pts", type: "sketch", name: "Esquisse1", params: {}, sketch: sk },
        { id: "h", type: "hole", name: "Perçage1", params: { sketch: "pts", type: "simple", size: "M6", mode: "throughAll", depth: "1", reverse: "yes" } },
        { id: "fl", type: "fillet", name: "Congé1", params: { radius: "3" }, refs: [{ kind: "edge", name: edgeName, p: [999, 999, 999], size: 1 }] },
      );
      d.rollback = d.features.length;
    });
  }, edge.edge);
  await expect.poll(async () => (await result(page))?.ok.length, { timeout: 15_000 }).toBe(4);
  let r = (await result(page))!;
  expect(r.ok).toEqual([true, true, true, true]);
  const holed = r.volume;
  expect(holed).toBeLessThan(48000 - 400);
  expect(holed).toBeGreaterThan(48000 - 2000);
  expect(r.hi[2]).toBeCloseTo(20, 4);

  // The skeleton box changes (80 wide, 30 high): update available, then the part follows; the hole and the fillet hold.
  await editSkeleton(page, 'd.parameters = [{ name: "W", expr: "80" }, { name: "H", expr: "30" }];');
  await expect(page.getByTestId("derive-badge")).toBeVisible({ timeout: 15_000 });
  r = (await result(page))!;
  expect(r.hi[2]).toBeCloseTo(20, 4);
  await page.screenshot({ path: process.env.SHOT_DERIVE_BODY ?? "test-results/derive-body-badge.png" });
  await page.getByTestId("derive-update").click();
  await expect(page.getByTestId("derive-badge")).toHaveCount(0);
  await expect.poll(async () => (await result(page))?.hi[2], { timeout: 15_000 }).toBeCloseTo(30, 4);
  r = (await result(page))!;
  expect(r.ok).toEqual([true, true, true, true]);
  expect(r.hi[0]! - r.lo[0]!).toBeCloseTo(80, 4);
  expect(r.volume).toBeLessThan(80 * 40 * 30 - 400);
  expect(r.volume).toBeGreaterThan(80 * 40 * 30 - 2500);
  await expect(page.locator(".tree-row.error")).toHaveCount(0);

  // Second part: a block 120 × 80 × 10 from (-20, -20, 10), the same body removed from it (op cut).
  await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const S = await import("/src/store.ts");
    W.newPart();
    S.commit((d) => {
      d.features = [{ id: "blk", type: "box", name: "Bloc", params: { op: "add", x: "-20", y: "-20", z: "10", width: "120", depth: "80", height: "10" } }];
      d.rollback = 1;
    });
  });
  await expect(status).toContainText("Volume 96 cm³", { timeout: 15_000 });
  await deriveBody(page, "cut");
  // 96 000 - 80 × 40 × 10 (the body crosses the whole block thickness).
  await expect(status).toContainText("Volume 64 cm³", { timeout: 15_000 });
  const ops = await page.evaluate(async () => (await import("/src/store.ts")).state.doc.features[1]!.derive!.ops);
  expect(ops).toEqual({ ienv: "cut" });
  expect(errors).toEqual([]);
});

test("derive body: an envelope detailed as a new part starting from its volume; AI tool with op", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      d.name = "Squelette";
      d.parameters = [{ name: "E", expr: "80" }];
      d.features = [{ id: "env", type: "box", name: "Volume moteur", params: { op: "add", x: "0", y: "0", z: "0", width: "60", depth: "40", height: "20" } }];
      d.rollback = 1;
      d.interfaces = [
        { id: "ie", name: "Entraxe", kind: "param", ref: { param: "E" } },
        { id: "ienv", name: "Place de Moteur", kind: "body", ref: { body: "env" }, envelope: { name: "Moteur" } },
      ];
    });
  });
  await expect(status).toContainText("Volume 48 cm³");
  const skelId = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const part = W.ws.activeId;
    W.newAssembly();
    W.insertPart(part);
    const id = W.ws.asm!.components[0]!.id;
    W.updateComponent(id, { skeleton: true, fixed: true, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 50, 0, 1] });
    return id;
  });
  const row = page.getByTestId("asm-envelope-row");
  await expect(row).toHaveCount(1);
  await row.click({ button: "right" });
  await page.getByRole("button", { name: "Nouvelle pièce depuis le volume" }).click();
  await expect(row).toContainText("→ Moteur <1>");
  const part = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const S = await import("/src/store.ts");
    const c = W.ws.asm!.components.find((x) => x.name === "Moteur <1>")!;
    const doc = W.partDoc(c.partId)!;
    const f = doc.features[0]!;
    const res = await S.recomputeDoc(doc);
    return {
      matrix: c.matrix.slice(12, 15),
      ops: f.derive!.ops,
      items: f.derive!.snapshot!.items.map((i) => `${i.name}:${i.error ?? (i.brep ? "brep" : "ok")}`),
      volume: Math.round(res.mass?.volume ?? 0),
      ok: res.statuses.map((s) => s.ok),
    };
  });
  expect(part).toEqual({ matrix: [100, 50, 0], ops: { ienv: "new" }, items: ["Place de Moteur:brep", "Entraxe:ok"], volume: 48000, ok: [true] });
  await page.screenshot({ path: process.env.SHOT_ENVELOPE_VOLUME ?? "test-results/envelope-volume.png" });
  void skelId;

  // AI tool: a part derives the body removed from a block (op cut).
  const out = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const S = await import("/src/store.ts");
    const H = await import("/src/host.ts");
    W.newPart();
    S.commit((d) => {
      d.features = [{ id: "blk", type: "box", name: "Bloc", params: { op: "add", x: "-20", y: "-20", z: "10", width: "120", depth: "80", height: "10" } }];
      d.rollback = 1;
    });
    const tool = H.contributions("aiTools").find((t) => t.id === "derive_interfaces")!;
    const r = await tool.run({ source: "Squelette", interfaces: ["Place de Moteur"], op: "cut" });
    const bad = await tool.run({ source: "Squelette", interfaces: ["Place de Moteur"], op: "melt" });
    return { r: JSON.parse(r.content[0]!.text), bad: bad.isError ? bad.content[0]!.text : "" };
  });
  expect(out.r.items).toEqual([{ interface: "Place de Moteur", kind: "body", op: "cut" }]);
  expect(out.bad).toMatch(/^op must be one of new, add, cut, intersect/);
  await expect(status).toContainText("Volume 72 cm³", { timeout: 15_000 });
  expect(errors).toEqual([]);
});
