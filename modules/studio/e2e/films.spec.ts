import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

/**
 * Shoots the example films of `examples/` with the studio itself (Tools › Film › Studio, Record) and writes the MP4s.
 * Opt-in (several minutes per film): STUDIO_FILMS=all or a comma-separated list of example names (flange,sheet-metal…);
 * STUDIO_FILM_DIR = output folder (default test-results/films). STUDIO_PANEL_SHOT=<file.png>: screenshot of the panel
 * (French interface) after part of the example recipe was previewed, for the user manual.
 */
const examples = fileURLToPath(new URL("../examples/", import.meta.url));
const wanted = process.env.STUDIO_FILMS ?? "";
const names = readdirSync(examples)
  .filter((f) => f.endsWith(".cyfilm"))
  .map((f) => f.replace(/\.cyfilm$/, ""))
  .filter((n) => wanted === "all" || wanted.split(",").includes(n));
const outDir = process.env.STUDIO_FILM_DIR ?? fileURLToPath(new URL("../test-results/films/", import.meta.url));

type SavedWindow = { showSaveFilePicker: unknown; __saved?: Uint8Array<ArrayBuffer>; __savedName?: string };

test.describe("studio: example films", () => {
  test.skip(names.length === 0, "STUDIO_FILMS not set");
  for (const name of names) {
    test(`shoots ${name}`, async ({ page }) => {
      test.setTimeout(1_200_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() => {
        localStorage.clear();
        localStorage.setItem("cad.lang", "en");
        const w = window as unknown as SavedWindow;
        w.showSaveFilePicker = async (o: { suggestedName: string }) => ({
          createWritable: async () => ({
            write: async (b: Blob) => {
              w.__saved = new Uint8Array(await b.arrayBuffer());
              w.__savedName = o.suggestedName;
            },
            close: async () => {},
          }),
        });
      });
      await page.goto("/");
      await expect(page.locator(".statusbar")).toContainText("Ready", { timeout: 60_000 });
      await page.locator(".ribbon-tabs").getByRole("tab", { name: "Tools", exact: true }).click();
      await page.locator(".ribbon-body").getByRole("button", { name: "Studio" }).click();
      const panel = page.locator(".studio-panel");
      await expect(panel).toBeVisible();
      await panel.getByRole("textbox", { name: "Recipe" }).fill(readFileSync(`${examples}${name}.cyfilm`, "utf8"));
      await expect(panel.locator(".studio-ok")).toBeVisible();
      await panel.getByRole("button", { name: /Record video/ }).click();
      // Saved file name, or the status bar message when the film stopped on a step.
      const outcome = () =>
        page.evaluate(() => {
          const saved = (window as unknown as SavedWindow).__savedName;
          if (saved) return saved;
          const status = document.querySelector(".statusbar")?.textContent ?? "";
          return /The film stopped/.test(status) ? `FAILED ${status}` : "";
        });
      await expect.poll(outcome, { timeout: 1_100_000, intervals: [2000] }).not.toBe("");
      const result = await outcome();
      expect(result, result).toMatch(/\.mp4$/);
      const b64 = await page.evaluate(
        () =>
          new Promise<string>((res) => {
            const r = new FileReader();
            r.onload = () => res(String(r.result).split(",")[1]!);
            r.readAsDataURL(new Blob([(window as unknown as SavedWindow).__saved!]));
          }),
      );
      const bytes = Buffer.from(b64, "base64");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(`${outDir}/${name}.mp4`, bytes);
      console.log(`${name}: ${bytes.length} bytes`);
      expect(errors).toEqual([]);
    });
  }
});

test("studio: panel screenshot for the manual", async ({ page }) => {
  const shot = process.env.STUDIO_PANEL_SHOT;
  test.skip(!shot, "STUDIO_PANEL_SHOT not set");
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await page.locator(".ribbon-tabs").getByRole("tab", { name: "Outils", exact: true }).click();
  await page.locator(".ribbon-body").getByRole("button", { name: "Studio" }).click();
  const panel = page.locator(".studio-panel");
  await expect(panel.locator(".studio-ok")).toContainText("Recette valide");
  // The help screw's greeting would cover the panel: closed when it shows.
  const greeting = page.getByText("Je suis Pip", { exact: false });
  if (await greeting.isVisible().catch(() => false)) await greeting.locator("xpath=ancestor::*[.//button][1]").getByRole("button").first().click();
  await panel.getByRole("button", { name: /Aperçu/ }).click();
  const overlay = page.locator(".studio-overlay");
  await expect(overlay.locator("canvas")).toBeVisible();
  // Into the film: the flange turns around.
  await page.waitForTimeout(Number(process.env.STUDIO_PANEL_SHOT_MS ?? 17000));
  await overlay.getByRole("button", { name: "Annuler" }).click();
  await expect(overlay).toHaveCount(0);
  // The part built by the preview stays in the view, beside the panel.
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot! });
});
