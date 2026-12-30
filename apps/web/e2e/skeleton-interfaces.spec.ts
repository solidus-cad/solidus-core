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

/** Center of the top face of the part being edited (bounds of its mesh). */
async function partTop(page: Page): Promise<number[]> {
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
    return [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, hi[2]!];
  });
}

const center = (b: Box, k: number, side: "lo" | "hi") => [0, 1, 2].map((i) => (i === k ? b[side][i]! : (b.lo[i]! + b.hi[i]!) / 2));

test("skeleton interfaces: published face, mate from the tree, followed on change, renamed, then lost", async ({ page }) => {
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
  await expect(skel).toContainText("⌗");

  // The skeleton: a box, whose top face is published as "Plan de joint" (selected in the view, then renamed).
  await skel.dblclick();
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  const top = await screenOf(page, "top", await partTop(page));
  await page.mouse.click(top.x, top.y);
  await expect.poll(async () => page.evaluate(async () => (await import("/src/store.ts")).state.selection.length)).toBe(1);
  const section = page.getByTestId("iface-section");
  await section.getByRole("button", { name: /Interfaces/ }).click();
  await section.getByRole("button", { name: "+ Publier la sélection" }).click();
  const ifaceRow = section.getByTestId("iface-row");
  await expect(ifaceRow).toHaveCount(1);
  await expect(ifaceRow).toContainText("Face");
  await ifaceRow.locator(".name").dblclick();
  await ifaceRow.locator("input.rename").fill("Plan de joint");
  await ifaceRow.locator("input.rename").press("Enter");
  await expect(ifaceRow).toContainText("Plan de joint");
  await expect(ifaceRow).not.toHaveClass(/error/);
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

  // The Interfaces folder of the skeleton occurrence lists the published face.
  const asmIface = page.getByTestId("asm-iface-row").filter({ hasText: "Plan de joint" });
  await expect(asmIface).toHaveCount(1);

  // Coincident: the interface chosen in the tree, then the bottom face of the part in the view.
  await page.getByRole("button", { name: "Coïncidence" }).click();
  await asmIface.click();
  await expect(page.getByText("Premier élément : Squelette1:Plan de joint")).toBeVisible();
  const bottom = await screenOf(page, "bottom", center(before[partName]!, 2, "lo"));
  await page.mouse.click(bottom.x, bottom.y);
  const mateTitle = "Coïncidence · Squelette1:Plan de joint ↔ Pièce1 <1>";
  await expect(page.getByTitle(mateTitle)).toBeVisible();
  const mate = await page.evaluate(async () => (await import("/src/workspace.ts")).ws.asm!.mates[0]!);
  expect(mate.a.iface ?? mate.b.iface).toBeTruthy();
  await expect.poll(async () => (await boxes(page))[partName]!.lo[2], { timeout: 10_000 }).toBeCloseTo(skelBox.hi[2]!, 4);

  // The height of the skeleton box changes: the part follows the interface.
  await skel.dblclick();
  await expect(page.getByRole("button", { name: "↩ Retour à l'assemblage" })).toBeVisible();
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const box = S.state.doc.features.find((f) => f.type === "box")!;
    S.setParamValue(box.id, "height", "70");
  });
  await expect(status).toContainText("Volume 420 cm³");
  // Renamed in the skeleton: the label of the mate follows.
  const row = page.getByTestId("iface-section").getByTestId("iface-row");
  await row.locator(".name").dblclick();
  await row.locator("input.rename").fill("Plan de joint B");
  await row.locator("input.rename").press("Enter");
  await expect(row).toContainText("Plan de joint B");
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  await expect.poll(async () => (await boxes(page))["Squelette1"]!.hi[2], { timeout: 15_000 }).toBeCloseTo(skelBox.lo[2]! + 70, 4);
  await expect.poll(async () => (await boxes(page))[partName]!.lo[2], { timeout: 15_000 }).toBeCloseTo(skelBox.lo[2]! + 70, 4);
  await expect(page.getByTitle("Coïncidence · Squelette1:Plan de joint B ↔ Pièce1 <1>")).toBeVisible();
  await page.screenshot({ path: process.env.SHOT_IFACE ?? "test-results/skeleton-interfaces.png" });

  // The face is gone (the box is rebuilt as a new feature): the interface is flagged, the mate is in explicit error.
  await skel.dblclick();
  await expect(page.getByRole("button", { name: "↩ Retour à l'assemblage" })).toBeVisible();
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.deleteFeature(S.state.doc.features.find((f) => f.type === "box")!.id);
  });
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");
  await expect(row).toHaveClass(/error/);
  await expect(row).toContainText("introuvable");
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  await expect(page.getByTestId("asm-iface-row").filter({ hasText: "Plan de joint B" })).toContainText("introuvable");
  const lostTitle = "Interface « Plan de joint B » introuvable dans Squelette1 : la contrainte est ignorée tant qu'elle n'est pas retrouvée ou redésignée.";
  await expect(page.getByTitle(lostTitle).first()).toBeVisible();
  await expect(page.locator(".mate-row.error").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("skeleton interfaces: AI tools, published parameter in the assembly, picking restricted to the interfaces", async ({ page }) => {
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

  // Published through the AI tools: the top face (index from the mesh), the XY plane and a parameter.
  const out = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const H = await import("/src/host.ts");
    S.addParameter();
    S.updateParameter(0, "E", "120");
    const tool = (id: string) => H.contributions("aiTools").find((t) => t.id === id)!;
    const m = S.getViewer()!.meshShown()!;
    // Face whose vertices are all at the top (highest z).
    let zmax = -Infinity;
    for (let i = 2; i < m.positions.length; i += 3) zmax = Math.max(zmax, m.positions[i]!);
    let top = -1;
    for (let f = 0; f < m.faceGroups.length / 3 && top < 0; f++) {
      const start = m.faceGroups[f * 3]!;
      const count = m.faceGroups[f * 3 + 1]!;
      if (Array.from(m.indices.subarray(start, start + count)).every((v) => Math.abs(m.positions[v * 3 + 2]! - zmax) < 1e-6)) top = f;
    }
    const a = JSON.parse(((await tool("publish_interface").run({ element: `face:${top}`, name: "Plan de joint" })).content[0] as { text: string }).text);
    const b = JSON.parse(((await tool("publish_interface").run({ element: "plane:XY", name: "Base" })).content[0] as { text: string }).text);
    const c = JSON.parse(((await tool("publish_interface").run({ element: "param:E", name: "Entraxe" })).content[0] as { text: string }).text);
    const dup = await tool("publish_interface").run({ element: "plane:XZ", name: "Base" });
    const list = JSON.parse(((await tool("list_interfaces").run({})).content[0] as { text: string }).text);
    return { a, b, c, dup: !!dup.isError, list };
  });
  expect(out.a).toMatchObject({ name: "Plan de joint", kind: "face", status: "ok", geometry: "plane" });
  expect(out.b).toMatchObject({ name: "Base", kind: "plane", status: "ok" });
  expect(out.c).toMatchObject({ name: "Entraxe", kind: "param", status: "ok", value: 120 });
  expect(out.dup).toBe(true);
  expect(out.list.interfaces.map((i: { name: string }) => i.name)).toEqual(["Plan de joint", "Base", "Entraxe"]);
  await expect(page.getByTestId("iface-section").getByTestId("iface-row")).toHaveCount(3);
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  await expect(status).toContainText("2 occurrence(s)");

  // The published parameter is read in the assembly, with its value.
  await expect(page.getByTestId("asm-iface-row").filter({ hasText: "Entraxe" })).toContainText("120");
  const listed = await page.evaluate(async () => {
    const H = await import("/src/host.ts");
    const r = await H.contributions("aiTools").find((t) => t.id === "list_interfaces")!.run({ component: "Squelette1" });
    return JSON.parse((r.content[0] as { text: string }).text);
  });
  expect(listed.occurrences).toHaveLength(1);
  expect(listed.occurrences[0].interfaces.map((i: { element: string }) => i.element)).toEqual(["iface:Plan de joint", "iface:Base", "iface:Entraxe"]);

  // Picking restricted to the published interfaces: only the published top face of the skeleton is accepted.
  await skel.click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Seules les interfaces publiées sont désignables" }).click();
  await page.getByRole("button", { name: "Coïncidence" }).click();
  const accepted = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const s = W.ws.asm!.components.find((c) => c.skeleton)!;
    const doc = W.partDoc(s.partId)!;
    const topo = doc.interfaces!.find((i) => i.name === "Plan de joint")!.ref.topo!;
    return {
      only: !!s.ifacesOnly,
      published: W.mateAcceptsRef(s.id, "plane", topo),
      other: W.mateAcceptsRef(s.id, "plane", { element: "face", name: "x/bottom" }),
      unnamed: W.mateAcceptsRef(s.id, "plane", null),
      // Occurrence filter only (no element yet): still accepted.
      occurrence: W.mateAcceptsRef(s.id, "plane"),
    };
  });
  expect(accepted).toEqual({ only: true, published: true, other: false, unnamed: false, occurrence: true });
  expect(errors).toEqual([]);
});
