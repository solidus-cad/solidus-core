import { expect, test } from "@playwright/test";

/**
 * Display bench of a heavy assembly (run with PERF=1): 400 distinct parts (~2,000 triangles each) and 1,500
 * occurrences of a small screw, then the view turns continuously for 4 s; prints frames per second, draw calls and
 * triangles of a still frame. Synthetic geometry, injected directly into the viewer. PERF_FLUID=0: without the reduced
 * quality of a moving camera; PERF_LOD=0: without the levels of detail (parts small on screen simplified).
 */
test.skip(!process.env.PERF, "bench: PERF=1");
test.setTimeout(180_000);

test("bench: rotation of a heavy assembly", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  const fluid = process.env.PERF_FLUID ?? "1";
  const lod = process.env.PERF_LOD ?? "1";
  const result = await page.evaluate(async ([fluid, lod]) => {
    const { getViewer } = await import("/src/store.ts");
    const v = getViewer()!;
    (v as unknown as { setFluidMotion?: (on: boolean) => void }).setFluidMotion?.(fluid === "1");
    v.setLevelOfDetail(lod === "1");
    /** UV sphere (seg × seg/2), slightly deformed by `k` so that the parts differ; edges: the equator and a meridian. */
    const sphere = (r: number, seg: number, k: number) => {
      const rows = seg / 2;
      const pos: number[] = [];
      const nor: number[] = [];
      for (let i = 0; i <= rows; i++) {
        const th = (i / rows) * Math.PI;
        for (let j = 0; j <= seg; j++) {
          const ph = (j / seg) * 2 * Math.PI;
          const n = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
          const s = r * (1 + 0.15 * Math.sin(k + 3 * ph));
          pos.push(n[0]! * s, n[1]! * s, n[2]! * r);
          nor.push(...n);
        }
      }
      const idx: number[] = [];
      for (let i = 0; i < rows; i++)
        for (let j = 0; j < seg; j++) {
          const a = i * (seg + 1) + j;
          const b = a + seg + 1;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      const edges: number[] = [];
      for (let j = 0; j < seg; j++) {
        const p = (t: number) => [r * Math.cos(t), r * Math.sin(t), 0];
        edges.push(...p((j / seg) * 2 * Math.PI), ...p(((j + 1) / seg) * 2 * Math.PI));
      }
      return {
        positions: new Float32Array(pos),
        normals: new Float32Array(nor),
        indices: new Uint32Array(idx),
        faceGroups: new Int32Array([0, idx.length, 0]),
        edges: new Float32Array(edges),
        edgeGroups: new Int32Array([0, edges.length / 3, 0]),
      };
    };
    const mat = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
    const items: unknown[] = [];
    for (let i = 0; i < 400; i++) items.push({ key: `p${i}`, mesh: sphere(20, 44, i), matrix: mat((i % 20) * 60, Math.floor(i / 20) * 60, 0), color: i % 2 ? "#8aa0b8" : "#b8a08a" });
    const screw = sphere(2, 24, 0);
    for (let i = 0; i < 1500; i++) items.push({ key: `s${i}`, mesh: screw, matrix: mat((i % 50) * 24, Math.floor(i / 50) * 40, 30), color: "#c0c0c0" });
    v.setAssembly(items as never);
    await new Promise((r) => setTimeout(r, 1500));
    const still = v.renderStats();
    let frames = 0;
    const t0 = performance.now();
    await new Promise<void>((done) => {
      const step = () => {
        const t = (performance.now() - t0) / 1000;
        v.lookAlong({ x: Math.cos(t), y: Math.sin(t), z: 0.6 }, { x: 0, y: 0, z: 1 }, false);
        frames++;
        if (t < 4) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    const fps = frames / ((performance.now() - t0) / 1000);
    await new Promise((r) => setTimeout(r, 600));
    return { fps: Math.round(fps * 10) / 10, still, after: v.renderStats() };
  }, [fluid, lod] as const);
  console.log(`BENCH fluid=${fluid} lod=${lod} ${JSON.stringify(result)}`);
});
