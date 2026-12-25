import { expect, test, type Page } from "@playwright/test";

/** DXF 2000 in centimetres: rectangle 5 × 4 cm drawn with a duplicate, an overlap, a tiny segment and a gap. */
function sampleDxf(): string {
  const line = (x1: number, y1: number, x2: number, y2: number) => ["0", "LINE", "8", "CUT", "10", x1, "20", y1, "11", x2, "21", y2];
  const g = [
    ...["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1015", "9", "$INSUNITS", "70", 5, "0", "ENDSEC"],
    ...["0", "SECTION", "2", "ENTITIES"],
    ...line(0, 0, 3, 0),
    ...line(2, 0, 5, 0), // overlap
    ...line(5, 0, 5, 4),
    ...line(5, 4, 5, 0), // duplicate
    ...line(5, 4, 0.0005, 4), // gap of 0.005 mm
    ...line(0, 4, 0, 0.002),
    ...line(0, 0.002, 0, 0), // tiny segment (0.02 mm)
    ...["0", "TEXT", "8", "NOTES", "10", 0, "20", 0, "1", "label"],
    ...["0", "ENDSEC", "0", "EOF"],
  ];
  return g.join("\r\n") + "\r\n";
}

async function origin(page: Page) {
  const box = (await page.locator(".viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("sketch: DXF import with cleanup gives a closed profile that extrudes; DWG asks for a DXF", async ({ page }) => {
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

  await page.getByRole("button", { name: "Esquisse", exact: true }).click();
  await expect(page.locator('.sketch-overlay[data-settled="yes"]')).toBeVisible();
  const panel = page.locator(".property-panel");

  // DWG: closed format, the user is asked to convert it.
  let chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Importer DXF / DWG", exact: true }).click();
  await (await chooser).setFiles({ name: "piece.dwg", mimeType: "application/acad", buffer: Buffer.from("AC1032\0\0\0\0\0\0binary") });
  await expect(panel).toContainText("enregistrez le dessin en DXF");

  chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Importer DXF / DWG", exact: true }).click();
  await (await chooser).setFiles({ name: "plaque.dxf", mimeType: "application/dxf", buffer: Buffer.from(sampleDxf()) });
  const dxf = page.getByTestId("sketch-dxf");
  await expect(dxf).toBeVisible();
  await expect(page.getByTestId("dxf-unit")).toHaveValue("10"); // $INSUNITS = cm
  const report = page.getByTestId("dxf-report");
  await expect(report).toContainText("4 lignes, 0 arcs, 0 cercles, 0 splines");
  await expect(report).toContainText("Doublons 1, superpositions 1, petits segments 1");
  await expect(report).toContainText("extrémités libres 0");
  await expect(dxf).toContainText("TEXT ×1");
  // Without cleanup the contour stays open.
  await page.getByTestId("dxf-duplicates").uncheck();
  await page.getByTestId("dxf-weld").uncheck();
  await page.getByTestId("dxf-tiny").uncheck();
  await expect(report).toContainText("6 lignes");
  await expect(report).toContainText("extrémités libres 4");
  await page.getByTestId("dxf-duplicates").check();
  await page.getByTestId("dxf-weld").check();
  await page.getByTestId("dxf-tiny").check();
  await page.getByTestId("dxf-horizontalVertical").check();
  await expect(report).toContainText("H/V 4");
  // Insertion point clicked in the view.
  const o = await origin(page);
  await page.mouse.click(o.x + 30, o.y - 20);
  await expect(page.getByTestId("dxf-at")).not.toContainText("Origine");
  await page.getByRole("button", { name: "Importer", exact: true }).click();
  await expect(dxf).toHaveCount(0);
  await expect(panel).toContainText("DXF importé : 4 courbes");
  await expect(panel).toContainText("1 contour(s) fermé(s)");
  await expect(page.locator(".sk-curve:not(.external)")).toHaveCount(4);

  await page.getByRole("button", { name: "✓ Terminer l'esquisse" }).first().click();
  await expect(page.locator(".sketch-overlay")).toHaveCount(0);
  await page.getByRole("button", { name: "Extrusion", exact: true }).click();
  await panel.getByLabel("Longueur", { exact: false }).last().fill("20");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText(/Volume (40|39,99) cm³/); // the gap is welded at its middle
  expect(errors).toEqual([]);
});
