import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * « Who works on what » (web application, project folder in OPFS, as project-tab.spec.ts).
 *
 * Scenario: four parts and an assembly in a project with Alice (you), Bob and Carol; Bob takes « Bride » (« refait les
 * perçages »), Alice « Arbre », Carol took « Socle » ten days ago (asleep), « Capot » is free. In the assembly: the
 * hovered Bride shows « Bob s'en occupe — refait les perçages »; the « Qui fait quoi » toggle tints each occurrence with
 * the color of its holder (read on the viewer's occurrences: Bob's color, Carol's greyed, free ones grey), the legend
 * lists Bob, Alice (vous), Carol and Personne; off again: the parts' colors come back. Members view: the section lists
 * each person and their documents (message, asleep), the free ones apart; a click shows the document in Architecture,
 * node selected. Screenshot in WHO_E2E_SHOT (qui-travaille-3d.png).
 */

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
const whoUrl = `/@fs${path.resolve(process.cwd(), "src/ui/who-store.ts")}`;
type Store = typeof import("../src/ui/store.ts");
type Who = typeof import("../src/ui/who-store.ts");

async function start(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    const w = window as unknown as Record<string, unknown>;
    const granted = (h: FileSystemHandle) => Object.assign(h, { queryPermission: async () => "granted", requestPermission: async () => "granted" });
    w.showDirectoryPicker = async () => granted(await navigator.storage.getDirectory());
    w.showSaveFilePicker = async (o: { suggestedName?: string }) => (await navigator.storage.getDirectory()).getFileHandle(o.suggestedName ?? "doc", { create: true });
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(name, { recursive: true });
  });
}

/** Viewer internals read by the test: color and screen position of an occurrence. */
type Occ = { material: { color: { getHexString(): string } }; group: { position: { clone(): { z: number; project(c: unknown): { x: number; y: number } } } } };
type ViewerInternals = { assembly: { items: Map<string, Occ>; setHover(k: string | null): void }; camera: unknown; renderer: { domElement: HTMLCanvasElement } };

test("who works on what: hover label, tint by person in the 3D view, Members section", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Alice"));

  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    const wait = () => new Promise((r) => setTimeout(r, 300));
    const part = async (name: string, radius: number, height: number, color: string, first = false) => {
      if (!first) W.newPart();
      S.commit((d) => {
        d.name = name;
        d.appearance.color = color;
        d.features = [{ id: "f1", type: "cylinder", name, params: { op: "add", x: "0", y: "0", z: "0", radius: String(radius), height: String(height), axis: "z" } }];
        d.rollback = 1;
      });
      await wait();
      return W.ws.activeId;
    };
    const bride = await part("Bride", 30, 10, "#8fa8c8", true);
    const arbre = await part("Arbre", 6, 40, "#8fa8c8");
    const socle = await part("Socle", 25, 8, "#8fa8c8");
    const capot = await part("Capot", 20, 6, "#8fa8c8");
    W.newAssembly();
    W.renameAssembly("Robot");
    for (const p of [bride, arbre, socle, capot]) W.insertPart(p);
    // Side by side along X.
    W.commitAsm((a) => a.components.forEach((c, i) => (c.matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 80, 0, 0, 1])));
    const asm = W.ws.activeId;
    if (!(await D.saveDoc(asm))) throw new Error("not saved");
    return { bride, arbre, socle, capot, asm, keys: W.ws.asm!.components.map((c) => c.id) };
  });

  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const pane = page.locator(".prj-pane");
  await pane.getByLabel("Nom du projet").fill("Robot");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(page.locator(".statusbar")).toContainText("Projet « Robot » créé");
  await page.evaluate(
    async ({ url, ids }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const P = await import("/src/profile.ts");
      for (const id of [ids.bride, ids.arbre, ids.socle, ids.capot, ids.asm]) if (!(await M.publishVersion(id, "v1"))) throw new Error("not published");
      for (const n of ["Bob", "Carol"]) if (!(await M.setLocalRole(n, "contributor"))) throw new Error("no member");
      const doc = (id: string) => M.linkOf(id)!.doc.id;
      // Carol, ten days ago: asleep now (7 days by default).
      M.setProjectClock(() => new Date(Date.now() - 10 * 86_400_000));
      await P.setUserName("Carol");
      if (!(await M.reserveDoc(doc(ids.socle), "nouveau perçage"))) throw new Error("not reserved");
      M.setProjectClock(null);
      await P.setUserName("Bob");
      if (!(await M.reserveDoc(doc(ids.bride), "refait les perçages"))) throw new Error("not reserved");
      await P.setUserName("Alice");
      if (!(await M.reserveDoc(doc(ids.arbre), "allègement"))) throw new Error("not reserved");
    },
    { url: storeUrl, ids },
  );

  // Back to the assembly (the Project view gives way).
  await page.evaluate(async (asm) => (await import("/src/workspace.ts")).activate(asm), ids.asm);
  await expect(page.locator(".viewport canvas").first()).toBeVisible();
  const [kBride, kArbre, kSocle, kCapot] = ids.keys as [string, string, string, string];

  const color = (key: string) =>
    page.evaluate(async (key) => {
      const v = (await import("/src/store.ts")).getViewer() as unknown as ViewerInternals;
      return `#${v.assembly.items.get(key)!.material.color.getHexString()}`;
    }, key);
  await expect.poll(() => page.evaluate(async () => ((await import("/src/store.ts")).getViewer() as unknown as ViewerInternals).assembly.items.size)).toBe(4);
  expect(await color(kBride)).toBe("#8fa8c8");

  // Toggle on: the occurrences take the color of their holder.
  const toggle = page.getByTestId("prj-who-toggle");
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const expected = await page.evaluate(
    async ({ whoUrl }) => {
      const M = (await import(/* @vite-ignore */ whoUrl)) as Who;
      const E = await import(/* @vite-ignore */ whoUrl.replace("ui/who-store.ts", "engine/index.ts"));
      return { bob: E.hueHex(M.personHue("Bob")), alice: E.hueHex(M.personHue("Alice")), carol: E.hueHex(M.personHue("Carol"), true), free: M.FREE_TINT };
    },
    { whoUrl },
  );
  expect(new Set([expected.bob, expected.alice, expected.carol]).size).toBe(3);
  await expect.poll(() => color(kBride)).toBe(expected.bob);
  expect(await color(kArbre)).toBe(expected.alice);
  expect(await color(kSocle)).toBe(expected.carol);
  expect(await color(kCapot)).toBe(expected.free);

  const legend = page.getByTestId("prj-who-legend");
  await expect(legend).toBeVisible();
  const rows = legend.locator(".prj-who-legend-row");
  await expect(rows).toHaveCount(4);
  await expect(legend.locator('[data-by="Alice"]')).toContainText("vous");
  await expect(legend.locator('[data-by="Carol"]')).toContainText("(en sommeil)");
  await expect(legend.locator('[data-by=""]')).toContainText("Personne");

  // Hover of Bride: label with avatar, name and message (pointer over its center on screen).
  const at = await page.evaluate(async (key) => {
    const v = (await import("/src/store.ts")).getViewer() as unknown as ViewerInternals;
    const p = v.assembly.items.get(key)!.group.position.clone();
    p.z += 5;
    const n = p.project(v.camera);
    const r = v.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((n.x + 1) / 2) * r.width, y: r.top + ((1 - n.y) / 2) * r.height };
  }, kBride);
  await page.mouse.move(at.x - 3, at.y - 3);
  await page.mouse.move(at.x, at.y);
  const label = page.getByTestId("prj-who-label");
  await expect(label).toBeVisible();
  await expect(label).toContainText("Bride");
  await expect(label).toContainText("Bob s'en occupe — refait les perçages");
  await expect(label.getByTestId("prj-avatar")).toHaveText("B");
  const shot = process.env.WHO_E2E_SHOT;
  if (shot) await page.screenshot({ path: shot });

  // Own part: « Vous vous en occupez ».
  await page.evaluate(async (k) => ((await import("/src/store.ts")).getViewer() as unknown as ViewerInternals).assembly.setHover(k), kArbre);
  await expect(label).toContainText("Vous vous en occupez — allègement");
  await page.evaluate(async (k) => ((await import("/src/store.ts")).getViewer() as unknown as ViewerInternals).assembly.setHover(k), kSocle);
  await expect(label).toContainText("Carol s'en occupait (en sommeil)");
  await expect(label).toHaveClass(/dormant/);
  await page.evaluate(async (k) => ((await import("/src/store.ts")).getViewer() as unknown as ViewerInternals).assembly.setHover(k), kCapot);
  await expect(label).toHaveCount(0);

  // Toggle off: the parts' own colors.
  await toggle.click();
  await expect.poll(() => color(kBride)).toBe("#8fa8c8");
  await expect(legend).toHaveCount(0);

  // Members view: who works on what.
  await page.locator('.ribbon-tabs [data-tab="project"]').click();
  await page.locator('.prj-view-tabs [data-sub="members"]').click();
  const who = page.getByTestId("prj-who");
  await expect(who).toBeVisible();
  const bob = who.locator('[data-person="Bob"]');
  await expect(bob).toContainText("Bride");
  await expect(bob).toContainText("« refait les perçages »");
  await expect(bob).toContainText("depuis 0 j");
  await expect(who.locator('[data-person="Alice"]')).toContainText("(vous)");
  const carol = who.locator('[data-person="Carol"]');
  await expect(carol.locator("li.dormant")).toContainText("Socle");
  await expect(carol).toContainText("en sommeil");
  await expect(carol).toContainText("depuis 10 j");
  // Free: Capot and the assembly.
  await expect(page.getByTestId("prj-who-free")).toContainText("Libres");
  await expect(page.getByTestId("prj-who-free").locator(".prj-chip")).toHaveText("2");
  await expect(page.getByTestId("prj-who-free")).toContainText("Capot");
  // Avatar color = 3D tint color (same person, same color).
  const swatch = await bob.locator(".prj-who-swatch").evaluate((e) => getComputedStyle(e).backgroundColor);
  const hex = (rgb: string) => `#${(rgb.match(/\d+/g) ?? []).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
  const near = (a: string, b: string) => [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 2);
  expect(near(hex(swatch), expected.bob)).toBe(true);

  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, "-membres.png") });

  // A click shows the document in Architecture, its node selected; its holder in Bob's color.
  await bob.getByRole("button", { name: "Bride" }).click();
  await expect(page.getByTestId("prj-view")).toHaveAttribute("data-sub", "architecture");
  const node = page.locator('.prj-node[data-name="Bride"]');
  await expect(node).toHaveClass(/sel/);
  const holder = await node.locator(".prj-node-holder circle").evaluate((e) => getComputedStyle(e).fill);
  expect(near(hex(holder), expected.bob)).toBe(true);

  expect(errors.filter((e) => !/favicon|ERR_|404/.test(e))).toEqual([]);
});
