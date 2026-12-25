import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/** Module files served by Vite (same instances as the application's). */
const SESSION = `/@fs${fileURLToPath(new URL("../src/ui/session.ts", import.meta.url))}`;
const ENGINE = `/@fs${fileURLToPath(new URL("../src/engine/index.ts", import.meta.url))}`;

async function start(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  return errors;
}

/** Assembly of two stacked plates 80 × 80 × 10, each with 4 × Ø9 through holes (both fixed). */
async function twoPlates(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = await import(/* @vite-ignore */ String("/src/workspace.ts"));
    const plate = (name: string) => {
      const d = { format: "cad.part", formatVersion: 1, id: crypto.randomUUID(), name, units: "mm", parameters: [], appearance: { color: "#8fa8c8" }, rollback: 5, features: [
        { id: "b", type: "box", name: "Boîte", params: { width: "80", depth: "80", height: "10", x: "0", y: "0", z: "0", op: "add" } },
        ...[[15, 15], [65, 15], [15, 65], [65, 65]].map(([x, y], i) => ({
          id: `h${i}`,
          type: "cylinder",
          name: `Trou${i}`,
          params: { radius: "4.5", height: "12", x: String(x), y: String(y), z: "-1", axis: "z", op: "cut" },
        })),
      ] };
      return w.addPartDocument(d as never);
    };
    const a = plate("Plaque A");
    const b = plate("Plaque B");
    w.newAssembly();
    w.insertPart(a);
    w.insertPart(b);
    w.commitAsm((x: { components: { matrix: number[]; fixed?: boolean }[] }) => {
      x.components[1]!.matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 10, 1];
      x.components[1]!.fixed = true;
    });
  });
  await expect(page.locator(".statusbar")).toContainText("2 occurrence(s)");
}

/** Picks a hole of the upper plate (as a click in the 3D view would), once its mesh is computed. */
async function pickUpperHole(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          async ([session, engine]) => {
            const w = await import(/* @vite-ignore */ String("/src/workspace.ts"));
            const s = await import(/* @vite-ignore */ session!);
            const e = await import(/* @vite-ignore */ engine!);
            const leaf = w.asmLeaves()[1];
            const mesh = leaf && w.meshOf(leaf.partId);
            const holes = mesh ? e.holeFaces(mesh) : [];
            if (!holes.length) return false;
            s.pickHole(leaf.key, holes[0].face);
            return true;
          },
          [SESSION, ENGINE],
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
}

test("bolting: two plates 4 × Ø9 → 4 screws M8×35, 8 washers, 4 nuts, constrained, torque and BOM", async ({ page }) => {
  const errors = await start(page);
  await twoPlates(page);

  // Tools step › Bolting.
  await page.locator(".ribbon-tabs").getByRole("tab", { name: "Outils", exact: true }).click();
  await page.locator(".ribbon-body").getByRole("button", { name: "Boulonnage" }).click();
  const panel = page.locator(".bolt-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Cliquer un trou");

  await pickUpperHole(page);
  await expect(panel).toContainText("Passage : vis, rondelles et écrou");
  await expect(panel).toContainText("M8");
  await expect(panel).toContainText("Trous : 4");
  await expect(panel).toContainText("Épaisseur serrée : 20 mm");
  // 20 + 2 × 1,6 + 6,8 + 2 × 1,25 = 32,5 → 35.
  await expect(panel.locator(".bolt-length")).toContainText("Longueur : 35 mm (requise 32,5 mm");
  await expect(panel.locator(".bolt-items")).toContainText("4 × Vis CHC ISO 4762 M8×35 - 8.8");
  await expect(panel.locator(".bolt-items")).toContainText("8 × Rondelle plate ISO 7089 8 - 200 HV");
  await expect(panel.locator(".bolt-items")).toContainText("4 × Écrou H ISO 4032 M8 - 8");
  await expect(panel.locator(".bolt-torque")).toContainText(/Couple de serrage : 2[45],\d N·m/);

  await panel.getByRole("button", { name: "✓ Insérer" }).click();
  await expect(page.locator(".statusbar")).toContainText("18 occurrence(s)");
  await expect(panel.locator(".bolt-list")).toContainText("4 × Vis CHC ISO 4762 M8×35 - 8.8");

  const r = await page.evaluate(async () => {
    const w = await import(/* @vite-ignore */ String("/src/workspace.ts"));
    const a = w.ws.asm!;
    const at = (k: string) => a.components.filter((c: { fastener?: { kind: string } }) => c.fastener?.kind === k);
    const screws = at("screw") as { matrix: number[]; fastener: { torque: number; length: number } }[];
    return {
      mates: a.mates.length,
      failing: w.ws.failing.length,
      screws: screws.length,
      lengths: screws.map((c) => c.fastener.length),
      torque: screws[0]!.fastener.torque,
      // Bearing face of each head 1.6 mm above (washer) one face of the stack (z = 0 or z = 20).
      heads: screws.map((c) => Math.round(c.matrix[14]! * 100) / 100),
      group: a.groups.map((g: { name: string }) => g.name),
      bom: w.bomTable().slice(1).map((row: string[]) => `${row[4]} ${row[2]}`),
    };
  });
  expect(r.screws).toBe(4);
  expect(r.lengths).toEqual([35, 35, 35, 35]);
  expect(r.mates).toBe(32);
  expect(r.failing).toBe(0);
  expect(r.torque).toBeGreaterThan(24);
  expect(r.torque).toBeLessThan(25.5);
  expect(new Set(r.heads).size).toBe(1);
  expect([21.6, -1.6]).toContain(r.heads[0]);
  expect(r.group).toContain("Visserie");
  expect(r.bom).toEqual(expect.arrayContaining(["4 Vis CHC ISO 4762 M8×35 - 8.8", "8 Rondelle plate ISO 7089 8 - 200 HV", "4 Écrou H ISO 4032 M8 - 8"]));
  expect(errors).toEqual([]);
});
