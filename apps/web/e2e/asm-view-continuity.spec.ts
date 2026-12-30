import { expect, test, type Page } from "@playwright/test";

/**
 * Bug 24: the assembly vanished from the view for a whole camera move (0 to 2 draw calls) around the section and
 * wireframe passes of the films. Every frame of the 3D view is sampled (draw calls of the scene render) while the camera
 * turns: section on, section off, then wireframe, for a light assembly and for a heavy one (reduced quality while the
 * camera moves: batch edges hidden, which left nothing to draw in wireframe).
 */

type Probe = { calls: number[] };

/** Records the draw calls of each render of the scene (the view cube is a separate render). */
async function probe(page: Page) {
  await page.evaluate(async () => {
    const { getViewer } = await import("/src/store.ts");
    const v = getViewer() as unknown as { renderer: { render: (s: unknown, c: unknown) => void; info: { render: { calls: number } } }; scene: unknown };
    const w = window as unknown as { __probe: Probe };
    w.__probe = { calls: [] };
    const render = v.renderer.render.bind(v.renderer);
    v.renderer.render = (s, c) => {
      render(s, c);
      if (s === v.scene) w.__probe.calls.push(v.renderer.info.render.calls);
    };
  });
}

/** Turns the camera frame by frame (one render each) and returns the draw calls of these frames. */
async function orbit(page: Page, steps: number, from: number, to: number): Promise<number[]> {
  return page.evaluate(
    async ({ steps, from, to }) => {
      const { getViewer } = await import("/src/store.ts");
      const v = getViewer() as unknown as {
        camera: { position: { set: (x: number, y: number, z: number) => void }; up: { set: (x: number, y: number, z: number) => void }; lookAt: (x: number, y: number, z: number) => void; updateProjectionMatrix: () => void };
        controls: { target: { x: number; y: number; z: number }; update: () => void };
        requestRender: () => void;
      };
      const w = window as unknown as { __probe: Probe };
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      w.__probe.calls = [];
      const t = v.controls.target;
      for (let i = 0; i <= steps; i++) {
        const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
        v.camera.up.set(0, 0, 1);
        v.camera.position.set(t.x + 3000 * Math.cos(0.4) * Math.cos(a), t.y + 3000 * Math.cos(0.4) * Math.sin(a), t.z + 3000 * Math.sin(0.4));
        v.camera.lookAt(t.x, t.y, t.z);
        v.camera.updateProjectionMatrix();
        v.controls.update();
        v.requestRender();
        await frame();
      }
      return w.__probe.calls;
    },
    { steps, from, to },
  );
}

const section = (page: Page, on: boolean) =>
  page.evaluate(async (on) => {
    const S = await import("/src/section.ts");
    if (!!S.activeSection() !== on) S.toggleSection();
    if (on) S.updateSection({ panelClosed: true });
  }, on);

const display = (page: Page, mode: string) => page.evaluate(async (m) => (await import("/src/store.ts")).setDisplayMode(m as never), mode);

test("assembly stays drawn during camera moves around the section and wireframe passes", async ({ page }) => {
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
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Insérer" }).click();
    await page.locator(".insert-row", { hasText: "Pièce1" }).click();
  }
  await expect(status).toContainText("4 occurrence(s)");
  // No selection: the occurrences are drawn by their batch, as in the films.
  await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    W.setWs("selection", []);
  });
  await probe(page);

  const check = (label: string, calls: number[]) => {
    expect(calls.length, label).toBeGreaterThan(10);
    expect(Math.min(...calls), `${label}: ${calls.join(",")}`).toBeGreaterThan(2);
  };
  for (const heavy of [false, true]) {
    if (heavy)
      // Heavy assembly: reduced quality while the camera moves (batch edges hidden, small parts hidden).
      await page.evaluate(async () => {
        const v = (await import("/src/store.ts")).getViewer() as unknown as { heavy: () => boolean };
        v.heavy = () => true;
      });
    const tag = heavy ? "heavy" : "light";
    await display(page, "shaded");
    check(`${tag} shaded`, await orbit(page, 15, -60, -40));
    await section(page, true);
    check(`${tag} section on`, await orbit(page, 15, -40, -20));
    await section(page, false);
    check(`${tag} section off`, await orbit(page, 15, -20, 0));
    await display(page, "wireframe");
    check(`${tag} wireframe`, await orbit(page, 15, 0, 20));
    await display(page, "hiddenLines");
    check(`${tag} hidden lines`, await orbit(page, 15, 20, 40));
    await display(page, "shaded");
  }
  expect(errors).toEqual([]);
});
