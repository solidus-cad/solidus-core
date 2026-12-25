import { expect, test } from "@playwright/test";
import path from "node:path";

/**
 * In-context design: a sketch of a part edited in place takes its plane on a neighbour part. The reference shows in
 * the feature tree and the assembly tree, is listed in « Références externes », follows the neighbour when it moves,
 * stops following it once frozen (« Figer »), follows again when resumed, then is broken for good.
 */
test("assembly: external references listed, frozen, resumed and broken", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/?exemple=cardan");
  await expect(page.locator(".doc-tab.active")).toContainText("Cardan double", { timeout: 60_000 });
  const row = page.locator(".tree-row:not(.mate-row)", { hasText: "Croisillon <1>" });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  await row.click({ button: "right" });
  await page.locator(".menu-popup.context").getByRole("button", { name: "Modifier en place", exact: true }).click();
  await expect(page.locator(".context-banner")).toContainText("Modification en place");
  await page.waitForTimeout(1500);

  // Sketch whose plane is a planar face of the frame (« Bâti »), as picked on its ghost.
  const viewer = `/@fs${path.resolve(process.cwd(), "../../packages/viewer/src/index.ts")}`;
  const face0 = await page.evaluate(async (viewerUrl) => {
    const W = await import("/src/workspace.ts");
    const S = await import("/src/store.ts");
    const E = await import("/src/assembly/external.ts");
    const V = (await import(/* @vite-ignore */ viewerUrl)) as typeof import("../../../packages/viewer/src/index.ts");
    const ctx = W.ws.inPlace!;
    const a = W.assemblyDoc(ctx.asmId)!;
    const src = W.asmLeaves(a).find((l) => l.name.startsWith("Bâti"))!;
    let mesh = W.meshOf(src.partId);
    for (let k = 0; !mesh && k < 50; k++) {
      await new Promise((r) => setTimeout(r, 200));
      mesh = W.meshOf(src.partId);
    }
    let idx = 0;
    while (!V.planarFace(mesh!, idx)) idx++;
    const ref = V.faceRef(mesh!, idx);
    S.commit((d) => {
      d.features.push({
        id: "lnk",
        type: "sketch",
        name: "Esquisse liée",
        params: {},
        sketch: { plane: { base: "XY", offset: "0", external: { asm: ctx.asmId, path: src.key, target: ctx.path, ref } }, geometry: [], constraints: [], dimensions: [] },
      });
      if (typeof d.rollback === "number") d.rollback = d.features.length;
    });
    E.syncExternalRefs(S.state.doc.id);
    return S.state.doc.features.find((f) => f.id === "lnk")!.sketch!.plane.face!;
  }, viewer);
  expect(face0).toBeTruthy();

  // Feature tree: link icon, list opened from it.
  const badge = page.getByTestId("link-badge");
  await expect(badge).toHaveText("🔗");
  await badge.click();
  const dialog = page.getByTestId("external-refs");
  await expect(dialog).toBeVisible();
  const entry = dialog.getByTestId("external-ref");
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText("Plan d'esquisse");
  await expect(entry).toContainText("Bâti");
  await expect(entry).toContainText("À jour");
  await entry.getByRole("button", { name: "Figer" }).click();
  await expect(entry).toHaveAttribute("data-state", "suspended");
  await dialog.getByRole("button", { name: "OK" }).click();
  await expect(badge).toHaveText("❄");

  // Back in the assembly: icon on the occurrence.
  await page.getByRole("button", { name: "↩ Retour à l'assemblage" }).click();
  const asmBadge = page.locator(".tree-row", { hasText: "Croisillon <1>" }).getByTestId("asm-link-badge");
  await expect(asmBadge).toHaveText("❄");

  const faceNow = () =>
    page.evaluate(async () => {
      const W = await import("/src/workspace.ts");
      const leaf = W.asmLeaves().find((l) => l.name.startsWith("Croisillon <1>"))!;
      return W.partDoc(leaf.partId)!.features.find((f) => f.id === "lnk")?.sketch?.plane.face ?? null;
    });
  // The neighbour moves: a frozen link does not follow.
  await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const src = W.ws.asm!.components.find((c) => c.name.startsWith("Bâti"))!;
    W.commitAsm((a) => {
      const c = a.components.find((x) => x.id === src.id)!;
      c.matrix = [...c.matrix];
      c.matrix[12] = c.matrix[12]! + 10;
    });
  });
  await page.waitForTimeout(500);
  expect(await faceNow()).toEqual(face0);

  // Resumed from the assembly tree: realigned at once.
  await asmBadge.click();
  await expect(entry).toHaveAttribute("data-state", "suspended");
  await entry.getByRole("button", { name: "Réactiver" }).click();
  await expect(entry).toHaveAttribute("data-state", "ok");
  await expect.poll(async () => JSON.stringify(await faceNow())).not.toBe(JSON.stringify(face0));
  await expect(asmBadge).toHaveText("🔗");

  // Broken for good: nothing listed, no icon; the plane stays where it was.
  const before = await faceNow();
  await entry.getByRole("button", { name: "Rompre le lien" }).click();
  await expect(dialog).toContainText("Aucune référence externe");
  await dialog.getByRole("button", { name: "OK" }).click();
  await expect(asmBadge).toHaveCount(0);
  expect(await faceNow()).toEqual(before);
  expect(errors).toEqual([]);
});
