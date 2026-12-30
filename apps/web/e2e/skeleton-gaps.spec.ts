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

/** Page coordinates of a world point, after a standard view without animation. */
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

/** Bounds of the mesh of the part being edited. */
async function partBox(page: Page): Promise<Box> {
  return page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const m = S.getViewer()!.meshShown()!;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, m.positions[i + k]!);
        hi[k] = Math.max(hi[k]!, m.positions[i + k]!);
      }
    }
    return { lo, hi };
  });
}

/** Part (box), assembly with it and a skeleton (box too); the part floats under the skeleton. */
async function setup(page: Page) {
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
  const skel = page.locator(".tree-row:not(.mate-row)", { hasText: "Squelette1" }).first();
  await skel.dblclick();
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  return { errors, status, skel };
}

/** True while the hovered interface is drawn alone (plane, sketch, axis, point layer of the viewer). */
const ifaceDrawn = (page: Page) =>
  page.evaluate(async () => ((await import("/src/store.ts")).getViewer() as unknown as { analysisLayers: Map<string, unknown> }).analysisLayers.has("iface-hover"));

const back = (page: Page) => page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();

test("skeleton gaps: vertex published, Alt aims at the skeleton, interface dragged onto a part and onto the mate panel", async ({ page }) => {
  const { errors, status, skel } = await setup(page);

  // Vertex published from the Interfaces section: a corner of the box picked in the view.
  const section = page.getByTestId("iface-section");
  await section.getByRole("button", { name: /Interfaces/ }).click();
  const b = await partBox(page);
  await section.getByRole("button", { name: "+ Sommet…" }).click();
  const corner = await screenOf(page, "top", [b.hi[0]!, b.hi[1]!, b.hi[2]!]);
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.click(corner.x, corner.y);
  const rows = section.getByTestId("iface-row");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Sommet");
  await expect(rows).not.toHaveClass(/error/);
  const vertex = await page.evaluate(async () => (await import("/src/store.ts")).state.doc.interfaces![0]!);
  expect(vertex.kind).toBe("vertex");
  expect(vertex.ref.topo?.element).toBe("vertex");
  // Hover of the row: the point drawn alone over the part.
  await rows.hover();
  await expect.poll(() => ifaceDrawn(page)).toBe(true);
  await page.mouse.move(5, 5);
  await expect.poll(() => ifaceDrawn(page)).toBe(false);
  // The top face published too (AI tool of the core), for the constraints below.
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const H = await import("/src/host.ts");
    const m = S.getViewer()!.meshShown()!;
    let zmax = -Infinity;
    for (let i = 2; i < m.positions.length; i += 3) zmax = Math.max(zmax, m.positions[i]!);
    let top = -1;
    for (let f = 0; f < m.faceGroups.length / 3 && top < 0; f++) {
      const start = m.faceGroups[f * 3]!;
      const count = m.faceGroups[f * 3 + 1]!;
      if (Array.from(m.indices.subarray(start, start + count)).every((v) => Math.abs(m.positions[v * 3 + 2]! - zmax) < 1e-6)) top = f;
    }
    await H.contributions("aiTools").find((t) => t.id === "publish_interface")!.run({ element: `face:${top}`, name: "Plan de joint" });
  });
  await expect(rows).toHaveCount(2);
  await back(page);
  await expect(status).toContainText("2 occurrence(s)");

  // The part under the skeleton (seen from the top, the skeleton is in front of it).
  await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const c = W.ws.asm!.components.find((x) => !x.skeleton)!;
    W.updateComponent(c.id, { fixed: false, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -300, 1] });
  });
  await expect.poll(async () => Object.keys(await boxes(page)).length, { timeout: 15_000 }).toBe(2);
  const bx = await boxes(page);
  const s = bx["Squelette1"]!;
  const ids = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const comps = W.ws.asm!.components;
    return { skel: comps.find((c) => c.skeleton)!.id, part: comps.find((c) => !c.skeleton)!.id };
  });
  const first = () => page.evaluate(async () => (await import("/src/workspace.ts")).ws.mateDraft?.a?.component ?? null);

  // Picking a constraint element: the part behind the translucent skeleton first; Alt held, the skeleton.
  await page.getByRole("button", { name: "Coïncidence" }).click();
  await expect(page.getByTestId("mate-alt-hint")).toBeVisible();
  const mid = await screenOf(page, "top", [(s.lo[0]! + s.hi[0]!) / 2 + 3, (s.lo[1]! + s.hi[1]!) / 2 + 2, s.hi[2]!]);
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.click(mid.x, mid.y);
  await expect.poll(first).toBe(ids.part);
  await page.evaluate(async () => (await import("/src/workspace.ts")).cancelMate());
  await page.getByRole("button", { name: "Coïncidence" }).click();
  await page.mouse.move(mid.x + 1, mid.y);
  await page.keyboard.down("Alt");
  await page.mouse.click(mid.x, mid.y);
  await page.keyboard.up("Alt");
  await expect.poll(first).toBe(ids.skel);
  await page.evaluate(async () => (await import("/src/workspace.ts")).cancelMate());
  await expect(page.getByTestId("mate-alt-hint")).toHaveCount(0);

  // Drag and drop: the interface onto the part in the tree opens a coincident mate whose first element is the interface.
  const asmIface = page.getByTestId("asm-iface-row").filter({ hasText: "Plan de joint" });
  await expect(asmIface).toHaveCount(1);
  const partRow = page.locator(".tree-row:not(.mate-row)", { hasText: "Pièce1" }).first();
  await asmIface.dragTo(partRow);
  const draft = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const d = W.ws.mateDraft;
    return d ? { type: d.type, component: d.a?.component, iface: !!d.a?.iface } : null;
  });
  expect(draft).toEqual({ type: "coincident", component: ids.skel, iface: true });
  await expect(page.getByText("Premier élément : Squelette1:Plan de joint")).toBeVisible();
  await expect(status).toContainText("Choisir dans la vue l'élément de Pièce1");
  // The bottom face of the part in the view completes it.
  const partName = Object.keys(bx).find((n) => n !== "Squelette1")!;
  const pb = bx[partName]!;
  const bottom = await screenOf(page, "bottom", [(pb.lo[0]! + pb.hi[0]!) / 2, (pb.lo[1]! + pb.hi[1]!) / 2, pb.lo[2]!]);
  await page.mouse.click(bottom.x, bottom.y);
  await expect(page.getByTitle(/^Coïncidence · Squelette1:Plan de joint ↔ Pièce1/).first()).toBeVisible();
  await expect.poll(async () => (await boxes(page))[partName]!.lo[2], { timeout: 10_000 }).toBeCloseTo(s.hi[2]!, 4);

  // Onto the mate panel: element of the constraint being created.
  await page.getByRole("button", { name: "Distance" }).click();
  await asmIface.dragTo(page.getByTestId("mate-panel"));
  await expect.poll(first).toBe(ids.skel);
  await page.evaluate(async () => (await import("/src/workspace.ts")).cancelMate());
  // An interface is not dropped on its own occurrence.
  expect(await page.evaluate(async (id) => (await import("/src/workspace.ts")).ifaceDropAccepts(id), ids.skel)).toBe(false);

  // Hover of an interface row in the assembly: the vertex drawn alone (no whole-occurrence highlight).
  await page.getByTestId("asm-iface-row").filter({ hasText: "Sommet" }).hover();
  await page.mouse.move(5, 5);
  await skel.hover();
  expect(errors).toEqual([]);
});

test("skeleton gaps: ghosts of the skeleton in place, skeleton lists filtered by the interfaces and refreshed on recompute", async ({ page }) => {
  const { errors, status } = await setup(page);
  await back(page);
  await expect(status).toContainText("2 occurrence(s)");
  const ids = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const comps = W.ws.asm!.components;
    return { skel: comps.find((c) => c.skeleton)!.id, skelPart: comps.find((c) => c.skeleton)!.partId, part: comps.find((c) => !c.skeleton)!.id };
  });

  // Edit in place of the part: the skeleton among the ghosts, drawn as in the assembly (translucent, wire, hidden).
  const ghosts = () => page.evaluate(async () => (await import("/src/workspace.ts")).inPlaceGhosts().map((g) => ({ key: g.key, display: g.display ?? null })));
  await page.evaluate(async (id) => (await import("/src/workspace.ts")).editInPlace(id), ids.part);
  await expect(page.getByRole("button", { name: "↩ Retour à l'assemblage" })).toBeVisible();
  await expect.poll(ghosts, { timeout: 15_000 }).toEqual([{ key: ids.skel, display: "ghost" }]);
  await back(page);
  await page.evaluate(async (id) => (await import("/src/workspace.ts")).updateComponent(id, { skeletonDisplay: "wire" }), ids.skel);
  await page.evaluate(async (id) => (await import("/src/workspace.ts")).editInPlace(id), ids.part);
  await expect.poll(ghosts, { timeout: 15_000 }).toEqual([{ key: ids.skel, display: "wire" }]);
  await back(page);
  await page.evaluate(async (id) => (await import("/src/workspace.ts")).updateComponent(id, { skeletonDisplay: "hidden" }), ids.skel);
  await page.evaluate(async (id) => (await import("/src/workspace.ts")).editInPlace(id), ids.part);
  await expect(page.getByRole("button", { name: "↩ Retour à l'assemblage" })).toBeVisible();
  await expect.poll(ghosts).toEqual([]);
  await back(page);
  await page.evaluate(async (id) => (await import("/src/workspace.ts")).updateComponent(id, { skeletonDisplay: undefined }), ids.skel);

  // Skeleton element list of the mate panel: the three base planes of the skeleton.
  await page.getByRole("button", { name: "Coïncidence" }).click();
  const skelSelect = page.locator("label.field", { hasText: "…ou un élément du squelette" }).locator("select");
  await expect(skelSelect.locator("option")).toHaveCount(4);

  // Recompute of the skeleton (a reference plane added, no document revision): the list follows (meshTick).
  const reactive = await page.evaluate(async (partId) => {
    const W = await import("/src/workspace.ts");
    const url = performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/deps\/solid-js\.js/.test(n))!;
    const { createRoot, createEffect } = (await import(url)) as typeof import("solid-js");
    const seen: number[] = [];
    createRoot(() => createEffect(() => seen.push(W.skeletonChoices().length)));
    const doc = W.partDoc(partId)!;
    doc.features.push({ id: "pl1", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "base", name: "XY" }], distance: "15" } } as never);
    if (doc.rollback !== undefined) doc.rollback = doc.features.length;
    W.refreshAssembly();
    for (let i = 0; i < 100 && seen.at(-1) !== 4; i++) await new Promise((r) => setTimeout(r, 100));
    return seen;
  }, ids.skelPart);
  expect(reactive[0]).toBe(3);
  expect(reactive.at(-1)).toBe(4);
  await expect(skelSelect.locator("option")).toHaveCount(5);

  // Skeleton restricted to its interfaces: only the published plane stays in the list.
  await page.evaluate(async ({ id, partId }) => {
    const W = await import("/src/workspace.ts");
    W.cancelMate();
    W.updatePartDoc(partId, (d) => {
      d.interfaces = [{ id: "if1", name: "Base", kind: "plane", ref: { sketch: "@XY", entity: "plane" } }];
    });
    W.updateComponent(id, { ifacesOnly: true });
  }, { id: ids.skel, partId: ids.skelPart });
  await page.getByRole("button", { name: "Coïncidence" }).click();
  await expect(skelSelect.locator("option")).toHaveCount(2);
  await expect(skelSelect.locator("option").nth(1)).toHaveText("Plan XY");
  expect(await page.evaluate(async () => (await import("/src/workspace.ts")).skeletonChoices().map((c) => c.entity.label))).toEqual(["Plan XY"]);

  // Hover of the published plane in the tree: the plane drawn alone, not the whole skeleton.
  const base = page.getByTestId("asm-iface-row").filter({ hasText: "Base" });
  await base.hover();
  await expect.poll(() => ifaceDrawn(page)).toBe(true);
  await page.mouse.move(5, 5);
  await expect.poll(() => ifaceDrawn(page)).toBe(false);
  expect(errors).toEqual([]);
});
