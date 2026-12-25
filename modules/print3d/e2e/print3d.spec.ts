import { inflateRawSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";

/** Entries of a ZIP written without data descriptors (fflate `zipSync`): name → text. */
function unzip(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let o = 0;
  while (data.readUInt32LE(o) === 0x04034b50) {
    const method = data.readUInt16LE(o + 8);
    const size = data.readUInt32LE(o + 18);
    const nameLen = data.readUInt16LE(o + 26);
    const extra = data.readUInt16LE(o + 28);
    const name = data.subarray(o + 30, o + 30 + nameLen).toString();
    const body = data.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size);
    out[name] = (method === 8 ? inflateRawSync(body) : body).toString();
    o += 30 + nameLen + extra + size;
  }
  return out;
}

const panelOf = (page: Page) => page.locator(".measure-panel.print3d-panel");

/** Share of the pixels of the 3D view that are clearly green (on the plate) or red (overhang), whatever the shading. */
async function colorShare(page: Page, hue: "green" | "red"): Promise<number> {
  const png = (await page.locator(".viewport canvas").first().screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, hue }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i]!, gg = d[i + 1]!, b = d[i + 2]!;
        if (hue === "green" ? gg > r + 50 && gg > b + 20 : r > gg + 60 && r > b + 60) n++;
      }
      return n / (d.length / 4);
    },
    { png, hue },
  );
}

test("3D printing: L part, orientation proposed, overhangs colored, 3MF of the plate read back", async ({ page }) => {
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

  // L profile drawn in pixels: a 240 × 60 foot and a 60 × 180 leg, extruded 10 mm (thinner than the foot: lying flat
  // is the lowest); the scale of the view (mm per pixel, k) is read back from the volume.
  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const p = await page.evaluate(() => document.querySelector(".sk-point.origin")!.getBoundingClientRect().toJSON() as DOMRect);
  const ox = p.x + p.width / 2, oy = p.y + p.height / 2;
  await page.keyboard.press("l");
  for (const [x, y] of [[0, 0], [240, 0], [240, 60], [60, 60], [60, 180], [0, 180], [0, 0]] as const) await page.mouse.click(ox + x, oy - y);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".sk-curve")).toHaveCount(6);
  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await page.locator(".property-panel").getByLabel("Longueur", { exact: false }).last().fill("10");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume");
  const vol = Number(/Volume ([\d,]+) cm³/.exec((await status.textContent())!)![1]!.replace(",", "."));
  const k = Math.sqrt((vol * 1000) / (21600 * 10));
  const num = async (id: string) => Number((await panelOf(page).getByTestId(id).textContent())!.split(" ")[0]);

  // Tools › 3D printing: the orientation proposed lies the L flat (no support, 10 mm high).
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  await page.getByRole("button", { name: "Impression 3D", exact: true }).click();
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  const rows = panel.locator(".print3d-candidates tbody tr");
  await expect(rows.first()).toHaveAttribute("data-down", /^0\.000,0\.000,(-1|1)\.000$/);
  await expect(panel.getByTestId("support-volume")).toHaveText("0.0 cm³");
  await expect(panel.getByTestId("print-height")).toHaveText("10.0 mm");
  // Seen from below: the profile face on the plate (green), no overhang (red).
  await page.locator(".viewport").hover();
  await page.keyboard.press("Shift+6");
  await expect.poll(() => colorShare(page, "green")).toBeGreaterThan(0.005);
  expect(await colorShare(page, "red")).toBeLessThan(0.0005);

  // Standing on the end of the leg: the top of the foot is a 180 px × 10 mm ceiling, 120 px above the plate.
  await panel.locator('.print3d-candidates tr[data-down="0.000,1.000,0.000"]').click();
  await expect.poll(() => num("print-height")).toBeCloseTo(180 * k, 0);
  expect(Math.abs((await num("overhang-area")) / (18 * k) - 1)).toBeLessThan(0.02);
  expect(Math.abs((await num("support-volume")) / (216 * k * k) - 1)).toBeLessThan(0.03);
  await expect.poll(() => colorShare(page, "red")).toBeGreaterThan(0.002);

  // Critical angle: a ceiling stays an overhang at any angle.
  await panel.getByRole("spinbutton", { name: "Angle critique (depuis la verticale)" }).fill("60");
  await panel.getByRole("spinbutton", { name: "Angle critique (depuis la verticale)" }).press("Enter");
  expect(Math.abs((await num("overhang-area")) / (18 * k) - 1)).toBeLessThan(0.02);

  // Walls: the thinnest is the 10 mm extrusion, under 25 mm.
  await panel.getByRole("spinbutton", { name: "Paroi minimale" }).fill("25");
  await panel.getByRole("spinbutton", { name: "Paroi minimale" }).press("Enter");
  await expect.poll(() => num("thinnest")).toBeCloseTo(10, 1);

  // Two copies on the plate, then the 3MF: millimeters, color, one object, two placed items standing on Z = 0.
  await panel.getByRole("spinbutton", { name: "Exemplaires" }).fill("2");
  await panel.getByRole("spinbutton", { name: "Exemplaires" }).press("Enter");
  await page.evaluate(() => delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker);
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Exporter le 3MF" }).click();
  const file = await download;
  const zip = unzip(Buffer.concat(await (await file.createReadStream()).toArray()));
  const model = zip["3D/3dmodel.model"]!;
  expect(model).toContain('unit="millimeter"');
  expect(model).toMatch(/<basematerials id="2"><base name="1" displaycolor="#[0-9A-F]{6}"\/><\/basematerials>/);
  expect(model.match(/<object /g)).toHaveLength(1);
  const items = [...model.matchAll(/<item objectid="1" transform="([^"]+)"\/>/g)].map((m) => m[1]!.split(" ").map(Number));
  expect(items).toHaveLength(2);
  const verts = [...model.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  for (const t of items) {
    // Row-vector transform of 3MF: z' = x·m02 + y·m12 + z·m22 + m32.
    const z = verts.map(([x, y, w]) => x! * t[2]! + y! * t[5]! + w! * t[8]! + t[11]!);
    expect(Math.min(...z)).toBeCloseTo(0, 3);
    expect(Math.max(...z) / (180 * k)).toBeCloseTo(1, 1);
  }
  // Side by side along X, 5 mm apart.
  expect(Math.abs(items[1]![9]! - items[0]![9]!) - 240 * k).toBeCloseTo(5, 0);

  // Gyroid lattice with a 1.2 mm shell: a print mesh lighter than the part, exported instead of it.
  await panel.getByRole("button", { name: "Générer" }).click();
  await expect(panel.getByTestId("lattice-info")).toContainText("%", { timeout: 30_000 });
  const share = Number(/\((\d+) %/.exec((await panel.getByTestId("lattice-info").textContent())!)![1]);
  expect(share).toBeGreaterThan(10);
  expect(share).toBeLessThan(90);
  const download2 = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Exporter le 3MF" }).click();
  const lat = unzip(Buffer.concat(await (await (await download2).createReadStream()).toArray()))["3D/3dmodel.model"]!;
  expect(lat.match(/<triangle /g)!.length).toBeGreaterThan(model.match(/<triangle /g)!.length * 10);
  expect(errors).toEqual([]);
});
