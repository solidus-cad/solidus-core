import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

/** Short vertical film: new part, spline sketched by clicks, extrusion, orbit, caption, wireframe (about 4 s). */
const RECIPE = {
  format: "cadycam.film",
  version: 1,
  title: "Spline knob",
  size: "1080x1920",
  fps: 30,
  theme: "light",
  brand: false,
  steps: [
    { tool: "new_document", args: { kind: "part", name: "Knob" } },
    { camera: { target: [0, 0, 0], az: 0, el: 90, r: 45 }, ms: 0 },
    { sketchClicks: { plane: "XY", points: [[30, 0], [0, 25], [-30, 0], [0, -25]], closed: true, spline: true }, ms: 200, as: "sk" },
    { tool: "add_feature", args: { type: "extrude", params: { sketch: "$sk.id", mode: "blind", depth: 12 } }, as: "ex" },
    { caption: "Spline knob", ms: 1500 },
    { orbit: { from: 0, to: 90, el: 30, r: 50 }, ms: 1200 },
    { display: "wireframe", ms: 600 },
  ],
};

type SavedWindow = { showSaveFilePicker: unknown; __saved?: number[]; __savedName?: string };

test("studio: records a spline film to MP4", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    // Intercepted save: bytes kept in window.__saved.
    const w = window as unknown as SavedWindow;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => ({
      createWritable: async () => ({
        write: async (b: Blob) => {
          w.__saved = [...new Uint8Array(await b.arrayBuffer())];
          w.__savedName = o.suggestedName;
        },
        close: async () => {},
      }),
    });
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });

  // Tools tab › Studio: the panel opens with a valid example recipe.
  await page.locator(".ribbon-tabs").getByRole("tab", { name: "Outils", exact: true }).click();
  await page.locator(".ribbon-body").getByRole("button", { name: "Studio" }).click();
  const panel = page.locator(".studio-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".studio-ok")).toContainText("Recette valide");

  // Live validation: errors carry the step number.
  const area = panel.getByRole("textbox", { name: "Recette" });
  await area.fill(JSON.stringify({ ...RECIPE, steps: [{ wait: 100 }, { camera: { az: "front" } }] }));
  await expect(panel.locator(".studio-errors")).toContainText("Étape 2");
  await expect(panel.getByRole("button", { name: /Enregistrer la vidéo/ })).toBeDisabled();

  await area.fill(JSON.stringify(RECIPE, null, 2));
  await expect(panel.locator(".studio-ok")).toBeVisible();
  await panel.getByRole("combobox").selectOption("1080x1920");
  await panel.getByRole("button", { name: /Enregistrer la vidéo/ }).click();
  await expect(page.locator(".studio-overlay")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as SavedWindow).__savedName ?? ""), { timeout: 200_000 }).toMatch(/^Spline knob\.(mp4|webm)$/);
  await expect(page.locator(".studio-overlay")).toHaveCount(0);

  // The sketch is a real spline and the extrusion succeeded.
  const doc = await page.evaluate(async (store) => {
    const { state } = (await import(store)) as typeof import("@app/store.ts");
    const sk = state.doc.features.find((f) => f.type === "sketch");
    return { types: sk?.sketch?.geometry.map((g) => g.type), statuses: { ...state.statuses }, features: state.doc.features.map((f) => f.type) };
  }, "/src/store.ts");
  expect(doc.types).toContain("bspline");
  expect(doc.features).toContain("extrude");
  expect(Object.values(doc.statuses).filter(Boolean)).toEqual([]);

  const name = await page.evaluate(() => (window as unknown as SavedWindow).__savedName!);
  const size = await page.evaluate(() => (window as unknown as SavedWindow).__saved!.length);
  console.log(`film: ${name}, ${size} bytes`);
  // Copy of the film for a look (STUDIO_FILM_OUT=path).
  if (process.env.STUDIO_FILM_OUT) writeFileSync(process.env.STUDIO_FILM_OUT, new Uint8Array(await page.evaluate(() => (window as unknown as SavedWindow).__saved!)));
  expect(name.endsWith(".mp4")).toBe(true);
  expect(size).toBeGreaterThan(20_000);
  expect(size).toBeLessThan(20_000_000);

  // Container and a decoded frame that is not blank: <video> element of the browser, otherwise the WebCodecs decoder
  // on the key frame nearest 2.5 s (Chromium builds without proprietary codecs cannot play H.264 in <video>).
  const check = await page.evaluate(async (mp4Module) => {
    const bytes = new Uint8Array((window as unknown as SavedWindow).__saved!);
    const ftyp = String.fromCharCode(...bytes.slice(4, 8));
    const { readBoxes, findBox } = (await import(mp4Module)) as typeof import("../src/mp4.ts");
    const boxes = readBoxes(bytes);
    const dv = new DataView(bytes.buffer);
    const at = (path: string) => findBox(boxes, path)!.start;
    const mvhd = at("moov/mvhd");
    const duration = dv.getUint32(mvhd + 24) / dv.getUint32(mvhd + 20);
    const measure = (src: CanvasImageSource, w: number, h: number) => {
      const c = document.createElement("canvas");
      c.width = 270;
      c.height = Math.round((270 * h) / w);
      const g = c.getContext("2d")!;
      g.drawImage(src, 0, 0, c.width, c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      let sq = 0;
      const n = px.length / 4;
      for (let i = 0; i < px.length; i += 4) {
        const l = 0.299 * px[i]! + 0.587 * px[i + 1]! + 0.114 * px[i + 2]!;
        sum += l;
        sq += l * l;
      }
      const mean = sum / n;
      return { mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
    };
    const url = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
    const video = document.createElement("video");
    video.muted = true;
    video.src = url;
    const playable = await new Promise<boolean>((res) => {
      video.onloadeddata = () => res(true);
      video.onerror = () => res(false);
      setTimeout(() => res(false), 10_000);
    });
    let stats: { mean: number; spread: number } | null = null;
    let via = "none";
    if (playable) {
      video.currentTime = 2.5;
      await new Promise((r) => (video.onseeked = r));
      stats = measure(video, video.videoWidth, video.videoHeight);
      via = `video ${video.videoWidth}x${video.videoHeight}`;
    } else {
      const stbl = "moov/trak/mdia/minf/stbl";
      const stsz = at(`${stbl}/stsz`);
      const count = dv.getUint32(stsz + 16);
      const sizes = Array.from({ length: count }, (_, i) => dv.getUint32(stsz + 20 + 4 * i));
      const first = dv.getUint32(at(`${stbl}/stco`) + 16);
      const stss = at(`${stbl}/stss`);
      const keys = Array.from({ length: dv.getUint32(stss + 12) }, (_, i) => dv.getUint32(stss + 16 + 4 * i) - 1);
      const key = keys.filter((k) => k <= 75).at(-1)!;
      const offset = first + sizes.slice(0, key).reduce((a, b) => a + b, 0);
      const stsd = findBox(boxes, `${stbl}/stsd`)!;
      let a = stsd.start;
      while (a < stsd.start + stsd.size && String.fromCharCode(...bytes.slice(a, a + 4)) !== "avcC") a++;
      const avcC = bytes.slice(a + 4, a - 4 + dv.getUint32(a - 4));
      const codec = `avc1.${[...avcC.slice(1, 4)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
      const frame = await new Promise<VideoFrame>((res, rej) => {
        const d = new VideoDecoder({ output: res, error: rej });
        d.configure({ codec, description: avcC });
        d.decode(new EncodedVideoChunk({ type: "key", timestamp: 0, data: bytes.slice(offset, offset + sizes[key]!) }));
        void d.flush().catch(rej);
      });
      stats = measure(frame, frame.displayWidth, frame.displayHeight);
      via = `VideoDecoder ${codec} ${frame.displayWidth}x${frame.displayHeight} sample ${key}`;
      frame.close();
    }
    URL.revokeObjectURL(url);
    return { ftyp, duration, stats, via };
  }, `/@fs${fileURLToPath(new URL("../src/mp4.ts", import.meta.url))}`);
  console.log(`check: ${JSON.stringify(check)}`);
  expect(check.ftyp).toBe("ftyp");
  expect(check.duration).toBeGreaterThan(3);
  expect(check.duration).toBeLessThan(6);
  expect(check.stats).not.toBeNull();
  // Background gradient plus a part: not a uniform image.
  expect(check.stats!.spread).toBeGreaterThan(4);

  // Real-time preview, cancelled: the overlay closes and the panel is usable again.
  await area.fill(JSON.stringify({ ...RECIPE, brand: true, steps: [{ orbit: { from: 0, to: 360, el: 30 }, ms: 8000 }] }));
  await panel.getByRole("button", { name: /Aperçu/ }).click();
  const overlay = page.locator(".studio-overlay");
  await expect(overlay.locator("canvas")).toBeVisible();
  await page.waitForTimeout(1500);
  await overlay.getByRole("button", { name: "Annuler" }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator(".statusbar")).toContainText("Film annulé");
  await expect(panel.getByRole("button", { name: /Aperçu/ })).toBeEnabled();
  expect(errors).toEqual([]);
});
