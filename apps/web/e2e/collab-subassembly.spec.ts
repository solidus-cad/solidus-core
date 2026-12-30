import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const viewerUrl = `/@fs${path.resolve(process.cwd(), "../../packages/viewer/src/index.ts")}`;

/**
 * Top-down design (L3): a flange turned into a sub-assembly in place, the shaft constrained on it stays put and its
 * constraints follow the part inside the sub-assembly, undone in one step; a skeleton box reserved as "Place of Motor",
 * detailed as a derived part, then as a sub-assembly whose local skeleton derives the skeleton.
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

/** Translation of an occurrence of the active assembly (rounded). */
async function position(page: Page, name: string): Promise<number[]> {
  return page.evaluate(async (name) => {
    const W = await import("/src/workspace.ts");
    const m = W.ws.asm!.components.find((c) => c.name === name)!.matrix;
    return [m[12]!, m[13]!, m[14]!].map((v) => Math.round(v * 1000) / 1000 + 0);
  }, name);
}

test("part to sub-assembly: same occurrence, constraints remapped, shaft in place, BOM unchanged, undone in one step", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  await start(page, errors);

  // Flange (disc Ø60 × 10 with a Ø10 bore) and shaft (Ø10 × 40), in an assembly, the flange fixed.
  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [
        { id: "disc", type: "cylinder", name: "Disque", params: { op: "add", radius: "30", height: "10", x: "0", y: "0", z: "0", axis: "z" } },
        { id: "bore", type: "cylinder", name: "Alésage", params: { op: "cut", radius: "5", height: "30", x: "0", y: "0", z: "-10", axis: "z" } },
      ];
      d.rollback = 2;
    });
    const bride = W.ws.activeId;
    W.newPart();
    S.commit((d) => {
      d.name = "Arbre";
      d.features = [{ id: "rod", type: "cylinder", name: "Tige", params: { op: "add", radius: "5", height: "40", x: "0", y: "0", z: "0", axis: "z" } }];
      d.rollback = 1;
    });
    const arbre = W.ws.activeId;
    W.newAssembly();
    W.insertPart(bride);
    W.insertPart(arbre);
    return { bride, arbre };
  });
  const status = page.locator(".statusbar");
  await expect(status).toContainText("2 occurrence(s)");

  // Concentric (bore ↔ shaft) and coincident (top of the flange ↔ bottom of the shaft), on named faces.
  await expect
    .poll(() => page.evaluate(async (ids) => {
      const W = await import("/src/workspace.ts");
      return !!W.partMesh(ids.bride) && !!W.partMesh(ids.arbre);
    }, ids), { timeout: 30_000 })
    .toBe(true);
  const made = await page.evaluate(async ({ ids, viewerUrl }) => {
    const W = await import("/src/workspace.ts");
    const V = (await import(/* @vite-ignore */ viewerUrl)) as typeof import("../../../packages/viewer/src/index.ts");
    const faces = (partId: string) => {
      const m = W.partMesh(partId)!;
      return Array.from({ length: m.faceGroups.length / 3 }, (_, k) => ({ k, ref: V.mateRefOf(m, k), cyl: V.cylinderOfFace(m, k), name: V.nameOf(m, "face", k) }));
    };
    const occ = (partId: string) => W.ws.asm!.components.find((c) => c.partId === partId)!.id;
    const B = occ(ids.bride);
    const A = occ(ids.arbre);
    const fb = faces(ids.bride);
    const fa = faces(ids.arbre);
    const bore = fb.find((f) => f.cyl && Math.abs(f.cyl.r - 5) < 0.1)!;
    const top = fb.find((f) => f.ref?.kind === "plane" && f.ref.d[2] > 0.99 && Math.abs(f.ref.p[2] - 10) < 1e-6)!;
    const rod = fa.find((f) => f.cyl)!;
    const bottom = fa.find((f) => f.ref?.kind === "plane" && f.ref.d[2] < -0.99)!;
    const ref = (component: string, f: (typeof fb)[number]) => ({ component, kind: f.ref!.kind, p: f.ref!.p, d: f.ref!.d, ...(f.name ? { topo: { element: "face" as const, name: f.name } } : {}) });
    const c1 = W.createMate({ type: "concentric", a: ref(B, bore), b: ref(A, rod) });
    const c2 = W.createMate({ type: "coincident", a: ref(B, top), b: ref(A, bottom) });
    return { B, A, ok: c1.ok && c2.ok, named: !!bore.name && !!top.name };
  }, { ids, viewerUrl });
  expect(made.ok).toBe(true);
  expect(made.named).toBe(true);
  const shaft = await position(page, "Arbre <1>");
  expect(shaft).toEqual([0, 0, 10]);
  const bomBefore = await page.evaluate(async () => (await import("/src/workspace.ts")).bom().map((r) => `${r.reference}×${r.quantity}`));

  // Context menu of the flange in the tree → Convert to sub-assembly.
  const flange = page.locator(".tree-row:not(.mate-row)", { hasText: "Bride <1>" }).first();
  await flange.click({ button: "right" });
  await page.getByRole("button", { name: "Transformer en sous-assemblage…" }).click();
  const dialog = page.getByRole("dialog", { name: "Transformer en sous-assemblage" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Une pièce par corps")).toBeVisible();
  await dialog.getByRole("button", { name: "Transformer", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // Report: two constraint sides brought to the part inside the sub-assembly, none lost.
  const report = page.getByTestId("convert-report");
  await expect(report).toBeVisible();
  await expect(report.getByTestId("convert-ok")).toHaveCount(2);
  await expect(report.getByTestId("convert-lost")).toHaveCount(0);
  await expect(report).toContainText("Bride <1> / Bride <1>");
  await page.screenshot({ path: process.env.SHOT_CONVERT ?? "test-results/convert-report.png" });

  const after = await page.evaluate(async (B) => {
    const W = await import("/src/workspace.ts");
    const a = W.ws.asm!;
    const c = a.components.find((x) => x.id === B)!;
    const sub = W.assemblyDoc(c.assemblyId!)!;
    return {
      id: c.id,
      partId: c.partId,
      sub: { name: sub.name, children: sub.components.map((x) => ({ partId: x.partId, fixed: !!x.fixed })) },
      child: sub.components[0]!.id,
      refs: a.mates.map((m) => m.a.component),
      unresolved: a.mates.filter((m) => m.unresolved).length,
      failing: W.ws.failing.length,
      bom: W.bom().map((r) => `${r.reference}×${r.quantity}`),
      tab: W.ws.entries.find((e) => e.id === c.assemblyId)?.background,
    };
  }, made.B);
  expect(after.id).toBe(made.B);
  expect(after.partId).toBe("");
  expect(after.sub).toEqual({ name: "Bride", children: [{ partId: ids.bride, fixed: true }] });
  expect(after.refs).toEqual([`${made.B}/${after.child}`, `${made.B}/${after.child}`]);
  expect(after.unresolved).toBe(0);
  expect(after.failing).toBe(0);
  expect(after.bom).toEqual(bomBefore);
  expect(after.tab).toBe(true);
  expect(await position(page, "Arbre <1>")).toEqual(shaft);
  await expect(flange).toContainText("⧉");

  // The remapped constraints still hold the shaft: moved away, the solve brings it back.
  await page.evaluate(async (A) => {
    const W = await import("/src/workspace.ts");
    W.commitAsmSolved((a) => {
      const c = a.components.find((x) => x.id === A)!;
      c.matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 70, -40, 90, 1];
    }, new Set([A]));
  }, made.A);
  expect(await position(page, "Arbre <1>")).toEqual(shaft);

  // Ctrl+Z twice: the move, then the whole conversion.
  await page.getByTestId("convert-report").getByRole("button", { name: "Fermer le rapport" }).click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect
    .poll(() => page.evaluate(async (B) => {
      const W = await import("/src/workspace.ts");
      const c = W.ws.asm!.components.find((x) => x.id === B)!;
      return { partId: c.partId, sub: c.assemblyId ?? null, refs: W.ws.asm!.mates.map((m) => m.a.component) };
    }, made.B))
    .toEqual({ partId: ids.bride, sub: null, refs: [made.B, made.B] });
  await expect(flange).not.toContainText("⧉");
  expect(await position(page, "Arbre <1>")).toEqual(shaft);

  // AI tools: convert_to_subassembly, then its merge direction back to the part.
  const ai = await page.evaluate(async (B) => {
    const H = await import("/src/host.ts");
    const W = await import("/src/workspace.ts");
    const tool = H.contributions("aiTools").find((x) => x.id === "convert_to_subassembly")!;
    const conv = JSON.parse((await tool.run({ component: "Bride" })).content[0]!.text as string);
    const sub = W.ws.asm!.components.find((c) => c.id === B)!.assemblyId;
    const merged = JSON.parse((await tool.run({ component: "Bride <1>", direction: "merge" })).content[0]!.text as string);
    const c = W.ws.asm!.components.find((x) => x.id === B)!;
    return { remapped: conv.remapped.length, sub: !!sub, back: merged.remapped.length, partId: c.partId, refs: W.ws.asm!.mates.map((m) => m.a.component) };
  }, made.B);
  expect(ai).toEqual({ remapped: 2, sub: true, back: 2, partId: ids.bride, refs: [made.B, made.B] });
  expect(await position(page, "Arbre <1>")).toEqual(shaft);
  expect(errors).toEqual([]);
});

test("reserved envelope: Place of Motor detailed as a derived part, then as a sub-assembly with a derived local skeleton", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");

  // Skeleton part: a box (60 × 40 × 20), a plane at its top published as "Plan moteur", a published parameter.
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      d.name = "Squelette";
      d.parameters = [{ name: "E", expr: "80" }];
      d.features = [
        { id: "env", type: "box", name: "Volume moteur", params: { op: "add", x: "0", y: "0", z: "0", width: "60", depth: "40", height: "20" } },
        { id: "pm", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "base", name: "XY" }], distance: "20" } },
      ];
      d.rollback = 2;
      d.interfaces = [
        { id: "ipm", name: "Plan moteur", kind: "plane", ref: { sketch: "pm", entity: "plane" } },
        { id: "ie", name: "Entraxe", kind: "param", ref: { param: "E" } },
      ];
    });
  });
  await expect(status).toContainText("Volume 48 cm³");

  // Interfaces section: + Reserve a place → "Moteur", owner "Ana".
  await page.getByRole("button", { name: "+ Réserver une place" }).click();
  const dlg = page.getByRole("dialog", { name: "Place réservée" });
  await expect(dlg).toBeVisible();
  await dlg.getByLabel("Place de (nom de la future pièce ou du sous-ensemble)").fill("Moteur");
  await dlg.getByLabel("Responsable").fill("Ana");
  await dlg.getByRole("button", { name: "OK" }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByTestId("iface-row").filter({ hasText: "Place de Moteur" })).toBeVisible();
  const iface = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    return S.state.doc.interfaces!.find((i) => i.kind === "body");
  });
  expect(iface).toMatchObject({ name: "Place de Moteur", kind: "body", ref: { body: "env" }, envelope: { name: "Moteur", owner: "Ana" } });

  // Assembly: the skeleton occurrence, moved off the origin; its envelope listed "to detail".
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
  await expect(row).toContainText("Moteur");
  await expect(row).toContainText("Ana");
  await expect(row).toContainText("à détailler");

  // Create the part: new part "Moteur" deriving the skeleton (plane + parameter), at the skeleton's place.
  await row.click({ button: "right" });
  await page.getByRole("button", { name: "Créer la pièce" }).click();
  await expect(row).toContainText("→ Moteur <1>");
  const part = await page.evaluate(async (skelId) => {
    const W = await import("/src/workspace.ts");
    const E = await import("/src/assembly/envelopes.ts");
    const a = W.ws.asm!;
    const c = a.components.find((x) => x.name === "Moteur <1>")!;
    const doc = W.partDoc(c.partId)!;
    const f = doc.features[0]!;
    return {
      envelope: c.envelope,
      matrix: c.matrix.slice(12, 15),
      feature: f.type,
      derived: f.derive!.snapshot!.items.map((i) => `${i.name}:${i.error ?? "ok"}`),
      display: E.skeletonEnvelopes(skelId)[0]!.display,
    };
  }, skelId);
  expect(part).toEqual({ envelope: { skeleton: skelId, iface: iface!.id }, matrix: [100, 50, 0], feature: "derive", derived: ["Plan moteur:ok", "Entraxe:ok"], display: "wire" });
  await page.screenshot({ path: process.env.SHOT_ENVELOPE ?? "test-results/envelope-part.png" });

  // Undone: the envelope is to detail again; create the sub-assembly instead.
  await page.keyboard.press("Control+z");
  await expect(row).toContainText("à détailler");
  await row.click({ button: "right" });
  await page.getByRole("button", { name: "Créer le sous-assemblage" }).click();
  await expect(row).toContainText("→ Moteur <1>");
  const sub = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const c = W.ws.asm!.components.find((x) => x.name === "Moteur <1>")!;
    const s = W.assemblyDoc(c.assemblyId!)!;
    const k = s.components[0]!;
    const doc = W.partDoc(k.partId)!;
    return {
      matrix: c.matrix.slice(12, 15),
      subName: s.name,
      skeleton: { name: k.name, skeleton: !!k.skeleton, fixed: !!k.fixed, feature: doc.features[0]!.type },
      published: (doc.interfaces ?? []).map((i) => `${i.name}:${i.kind}`),
      path: `${c.id}/${k.id}`,
    };
  });
  expect(sub).toMatchObject({ matrix: [100, 50, 0], subName: "Moteur", skeleton: { name: "Squelette Moteur", skeleton: true, fixed: true, feature: "derive" }, published: ["Plan moteur:plane", "Entraxe:param"] });
  // Cascade: the local skeleton publishes the parent's plane (z = 20 in its frame) and parameter again.
  await expect
    .poll(() => page.evaluate(async (path) => {
      const W = await import("/src/workspace.ts");
      return W.occurrenceInterfaces(path).map((r) => (r.res.ok ? (r.res.kind === "param" ? `${r.iface.name}=${r.res.value}` : r.res.kind === "plane" ? `${r.iface.name}@${Math.round(r.res.p[2])}` : r.iface.name) : `${r.iface.name}!`));
    }, sub.path), { timeout: 30_000 })
    .toEqual(["Plan moteur@20", "Entraxe=80"]);
  expect(errors).toEqual([]);
});

test("multi-body part to sub-assembly, one part per body: each constraint follows the part of its body", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  await start(page, errors);

  // Two disjoint boxes, the second one a new body; a plate coincident on the top of each.
  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    S.commit((d) => {
      d.name = "Socle";
      d.features = [
        { id: "b1", type: "box", name: "Gauche", params: { op: "add", x: "0", y: "0", z: "0", width: "20", depth: "20", height: "10" } },
        { id: "b2", type: "box", name: "Droite", params: { op: "new", x: "50", y: "0", z: "0", width: "20", depth: "20", height: "30" } },
      ];
      d.rollback = 2;
    });
    const socle = W.ws.activeId;
    W.newPart();
    S.commit((d) => {
      d.name = "Plaque";
      d.features = [{ id: "p", type: "box", name: "Plaque", params: { op: "add", x: "0", y: "0", z: "0", width: "10", depth: "10", height: "2" } }];
      d.rollback = 1;
    });
    const plaque = W.ws.activeId;
    W.newAssembly();
    W.insertPart(socle);
    W.insertPart(plaque);
    W.insertPart(plaque);
    return { socle, plaque };
  });
  await expect
    .poll(() => page.evaluate(async (ids) => {
      const W = await import("/src/workspace.ts");
      return (W.partMesh(ids.socle)?.bodies?.length ?? 0) === 2 && !!W.partMesh(ids.plaque);
    }, ids), { timeout: 30_000 })
    .toBe(true);
  const made = await page.evaluate(async ({ ids, viewerUrl }) => {
    const W = await import("/src/workspace.ts");
    const V = (await import(/* @vite-ignore */ viewerUrl)) as typeof import("../../../packages/viewer/src/index.ts");
    const faces = (partId: string) => {
      const m = W.partMesh(partId)!;
      return Array.from({ length: m.faceGroups.length / 3 }, (_, k) => ({ ref: V.mateRefOf(m, k), name: V.nameOf(m, "face", k) }));
    };
    const [S, P1, P2] = W.ws.asm!.components.map((c) => c.id);
    const tops = faces(ids.socle).filter((f) => f.ref?.kind === "plane" && f.ref.d[2] > 0.99);
    const left = tops.find((f) => Math.abs(f.ref!.p[2] - 10) < 1e-6)!;
    const right = tops.find((f) => Math.abs(f.ref!.p[2] - 30) < 1e-6)!;
    const bottom = faces(ids.plaque).find((f) => f.ref?.kind === "plane" && f.ref.d[2] < -0.99)!;
    const ref = (component: string, f: { ref: ReturnType<typeof V.mateRefOf>; name?: string }) => ({ component, kind: f.ref!.kind, p: f.ref!.p, d: f.ref!.d, topo: { element: "face" as const, name: f.name! } });
    const ok = W.createMate({ type: "coincident", a: ref(S!, left), b: ref(P1!, bottom) }).ok && W.createMate({ type: "coincident", a: ref(S!, right), b: ref(P2!, bottom) }).ok;
    return { S: S!, ok };
  }, { ids, viewerUrl });
  expect(made.ok).toBe(true);

  await page.locator(".tree-row:not(.mate-row)", { hasText: "Socle <1>" }).first().click({ button: "right" });
  await page.getByRole("button", { name: "Transformer en sous-assemblage…" }).click();
  const dialog = page.getByRole("dialog", { name: "Transformer en sous-assemblage" });
  await dialog.getByText("Une pièce par corps (2 corps)").click();
  await dialog.getByRole("button", { name: "Transformer", exact: true }).click();
  await expect(page.getByTestId("convert-report").getByTestId("convert-ok")).toHaveCount(2);

  const r = await page.evaluate(async (S) => {
    const W = await import("/src/workspace.ts");
    const a = W.ws.asm!;
    const sub = W.assemblyDoc(a.components.find((c) => c.id === S)!.assemblyId!)!;
    const nameOf = (path: string) => W.partDoc(sub.components.find((c) => c.id === path.split("/")[1])!.partId)!.name;
    return {
      parts: sub.components.map((c) => W.partDoc(c.partId)!.name),
      targets: a.mates.map((m) => nameOf(m.a.component)),
      unresolved: a.mates.filter((m) => m.unresolved).length,
      bom: W.bom().map((x) => `${x.reference}×${x.quantity}`).sort(),
    };
  }, made.S);
  expect(r).toEqual({ parts: ["Socle - Gauche", "Socle - Droite"], targets: ["Socle - Gauche", "Socle - Droite"], unresolved: 0, bom: ["Plaque×2", "Socle - Droite×1", "Socle - Gauche×1"] });
  // Each new part keeps its own body only.
  await expect
    .poll(() => page.evaluate(async (S) => {
      const W = await import("/src/workspace.ts");
      const sub = W.assemblyDoc(W.ws.asm!.components.find((c) => c.id === S)!.assemblyId!)!;
      return sub.components.map((c) => W.partMesh(c.partId)?.bodies?.map((b) => b.id).join(",") ?? "?");
    }, made.S), { timeout: 30_000 })
    .toEqual(["b1", "b2"]);
  expect(errors).toEqual([]);
});
