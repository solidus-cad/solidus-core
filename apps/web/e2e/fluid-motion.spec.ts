import { expect, test } from "@playwright/test";

/**
 * Heavy assembly (230 distinct parts, ~490,000 triangles, injected into the viewer): faces pooled by finish, reduced
 * resolution while the view turns, full resolution again once it stops; selection still works on pooled parts.
 */
test("fluid motion of a heavy assembly", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  const r = await page.evaluate(async () => {
    const { getViewer } = await import("/src/store.ts");
    const v = getViewer()!;
    const sphere = (r: number, seg: number) => {
      const rows = seg / 2;
      const pos: number[] = [];
      for (let i = 0; i <= rows; i++)
        for (let j = 0; j <= seg; j++) {
          const th = (i / rows) * Math.PI;
          const ph = (j / seg) * 2 * Math.PI;
          pos.push(r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th));
        }
      const idx: number[] = [];
      for (let i = 0; i < rows; i++)
        for (let j = 0; j < seg; j++) {
          const a = i * (seg + 1) + j;
          idx.push(a, a + seg + 1, a + 1, a + seg + 1, a + seg + 2, a + 1);
        }
      const p = new Float32Array(pos);
      return { positions: p, normals: p.map((x) => x / r), indices: new Uint32Array(idx), faceGroups: new Int32Array([0, idx.length, 0]), edges: new Float32Array([0, 0, -r, 0, 0, r]), edgeGroups: new Int32Array([0, 2, 0]) };
    };
    const items = Array.from({ length: 230 }, (_, i) => ({ key: `p${i}`, mesh: sphere(20, 44), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 15) * 60, Math.floor(i / 15) * 60, 0, 1], color: "#8aa0b8" }));
    v.setAssembly(items as never);
    await new Promise((res) => setTimeout(res, 800));
    const canvas = document.querySelector(".viewport canvas, canvas") as HTMLCanvasElement;
    const still = canvas.width;
    const stats = v.renderStats();
    const multiDraw = !!(v as unknown as { renderer: { extensions: { has(n: string): boolean } } }).renderer.extensions.has("WEBGL_multi_draw");
    let moving = still;
    const t0 = performance.now();
    await new Promise<void>((done) => {
      const step = () => {
        const t = (performance.now() - t0) / 1000;
        v.lookAlong({ x: Math.cos(t), y: Math.sin(t), z: 0.6 }, { x: 0, y: 0, z: 1 }, false);
        moving = Math.min(moving, canvas.width);
        if (t < 0.8) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    return { still, moving, stats, multiDraw };
  });
  expect(r.stats.triangles).toBeGreaterThan(400_000);
  if (r.multiDraw) expect(r.stats.pools).toBe(1);
  expect(r.moving).toBeLessThan(r.still);
  // Full resolution again shortly after the last move.
  await expect.poll(() => page.evaluate(() => (document.querySelector(".viewport canvas, canvas") as HTMLCanvasElement).width), { timeout: 5_000 }).toBe(r.still);

  // Disabled from the Settings menu: full resolution while moving.
  await page.getByRole("menuitem", { name: "Paramètres" }).or(page.locator(".menubar").getByText("Paramètres", { exact: true })).first().click();
  await page.getByText("Désactiver la fluidité des gros assemblages").click();
  const off = await page.evaluate(async () => {
    const { getViewer } = await import("/src/store.ts");
    const v = getViewer()!;
    const canvas = document.querySelector(".viewport canvas, canvas") as HTMLCanvasElement;
    let moving = Infinity;
    const t0 = performance.now();
    await new Promise<void>((done) => {
      const step = () => {
        const t = (performance.now() - t0) / 1000;
        v.lookAlong({ x: Math.cos(t), y: -Math.sin(t), z: 0.6 }, { x: 0, y: 0, z: 1 }, false);
        moving = Math.min(moving, canvas.width);
        if (t < 0.5) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    return { moving, still: canvas.width };
  });
  expect(off.moving).toBe(off.still);
  expect(errors).toEqual([]);
});
