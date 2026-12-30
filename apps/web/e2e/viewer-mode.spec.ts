import { expect, test, devices, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

/**
 * Viewer mode on a phone (Pixel 7 emulation): a share link opened read-only, tree with isolate, comment pinned and sent
 * back encrypted, measure, Motion replay; and a drawing shown with its sheet. The share server is simulated (routes
 * /shares/…), the projects server too (/projects/…): nothing leaves the test.
 * SHOTS=<prefix> writes screenshots (e.g. SHOTS=/host-out/tmp-viewer-).
 */

const { defaultBrowserType: _b, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "fr-FR" });
test.setTimeout(180_000);

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}${name}.png` });
};

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const MAGIC = { pack: Buffer.from("CYS1"), comment: Buffer.from("CYC1") };

async function seal(magic: Buffer, key: Uint8Array, plain: Uint8Array): Promise<Uint8Array> {
  const k = await webcrypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: magic }, k, plain));
  return Buffer.concat([magic, iv, ct]);
}

async function unseal(magic: Buffer, key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await webcrypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["decrypt"]);
  return new Uint8Array(await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: data.subarray(4, 16), additionalData: magic }, k, data.subarray(16)));
}

const example = (name: string) => readFileSync(fileURLToPath(new URL(`../public/examples/${name}`, import.meta.url)));

/** Simulated servers: one share holding `pack`, comments received; an empty list of public projects. */
async function fakeServers(page: Page, id: string, key: Uint8Array, pack: Uint8Array) {
  const received: Uint8Array[] = [];
  const sealed = await seal(MAGIC.pack, key, pack);
  await page.addInitScript(() => {
    (window as unknown as { __CAD_CONFIG__: unknown }).__CAD_CONFIG__ = { library: { url: "https://cadycam.test" } };
    localStorage.setItem("cad.lang", "fr");
  });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)[^/]+\/shares\//, async (route: Route) => {
    const req = route.request();
    if (req.method() === "GET" && req.url().endsWith(`/shares/${id}`)) return route.fulfill({ status: 200, body: Buffer.from(sealed), contentType: "application/octet-stream" });
    if (req.method() === "POST" && req.url().endsWith(`/shares/${id}/comments`)) {
      received.push(new Uint8Array(req.postDataBuffer()!));
      return route.fulfill({ status: 201, json: { id: String(received.length), createdAt: new Date().toISOString() } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)[^/]+\/projects(\/|\?|$)/, (route) => route.fulfill({ status: 200, json: { projects: [{ id: "p1", name: "Banc d'essai (démo)", description: "", official: true, owner: "cadycam", members: 3, openRequests: 0, tasks: 0, openTasks: 0, progress: 0, documents: 4, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-20T00:00:00Z", thumbnail: null }] } }));
  return received;
}

test("phone: share opened read-only, tree, comment sent back, measure, Motion", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const id = "AbCdEfGhIjKlMnOpQrStUv";
  const key = webcrypto.getRandomValues(new Uint8Array(32));
  const received = await fakeServers(page, id, key, example("cardan-double.zip"));

  await page.goto(`/s/${id}#k=${b64url(key)}`);
  const app = page.locator(".viewer-app");
  await expect(app).toBeVisible();
  // The key left the address bar; the viewer mode stays (?viewer=1 on a host that does not say it).
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  expect(new URL(page.url()).search).toBe("?viewer=1");
  await expect(page.locator(".vw-doc")).toHaveValue(/.+/, { timeout: 60_000 });
  await expect(page.locator(".vw-doc option:checked")).toHaveText("Cardan double", { timeout: 60_000 });
  // No ribbon, no menu bar: the bottom bar only.
  await expect(page.locator(".ribbon")).toHaveCount(0);
  await expect(page.locator(".menubar")).toHaveCount(0);
  const bar = page.locator(".vw-bar");
  for (const label of ["Arbre", "Commentaires", "Mesure", "Motion", "Projets"]) await expect(bar.getByRole("button", { name: label })).toBeVisible();
  await page.waitForTimeout(2500);
  await shot(page, "1-assemblage");

  // Tree: isolate an occurrence, then show all.
  await bar.getByRole("button", { name: "Arbre" }).tap();
  const rows = page.locator(".vw-tree .vw-row");
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  expect(n).toBeGreaterThan(2);
  await rows.nth(n - 1).getByRole("button", { name: "Isoler" }).tap();
  await expect(page.locator(".vw-tree .vw-row.off")).toHaveCount(n - 1);
  await page.waitForTimeout(500);
  await shot(page, "2-arbre-isoler");
  await page.getByRole("button", { name: "Tout afficher" }).tap();
  await expect(page.locator(".vw-tree .vw-row.off")).toHaveCount(0);

  // Comment pinned on the model and sent to the sender, encrypted.
  await bar.getByRole("button", { name: "Commentaires" }).tap();
  await page.getByRole("button", { name: /Nouveau commentaire/ }).tap();
  await page.getByPlaceholder("Votre remarque…").fill("Jeu à vérifier sur ce croisillon");
  await page.getByPlaceholder("Votre nom").fill("Léa (atelier)");
  await page.getByRole("button", { name: /Épingler sur le modèle/ }).tap();
  await expect(page.locator(".pin-hint")).toBeVisible();
  const box = (await page.locator(".pin-catcher").boundingBox())!;
  // Center of the view: the model is there after the fit of the opening.
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("button", { name: /Épingle placée/ })).toBeVisible();
  await page.getByRole("button", { name: "Envoyer", exact: true }).tap();
  await expect(page.locator(".vw-badge").first()).toHaveText("envoyé");
  await expect(page.locator(".comment-pin3d")).toHaveCount(1);
  await shot(page, "3-commentaire");
  expect(received).toHaveLength(1);
  const c = JSON.parse(new TextDecoder().decode(await unseal(MAGIC.comment, key, received[0]!))) as { text: string; author: string; doc?: string; anchor?: { occ?: string; p: number[] } };
  expect(c.text).toBe("Jeu à vérifier sur ce croisillon");
  expect(c.author).toBe("Léa (atelier)");
  expect(c.doc).toBeUndefined();
  expect(typeof c.anchor?.occ).toBe("string");
  expect(c.anchor?.p).toHaveLength(3);
  // The author is remembered on the device.
  expect(await page.evaluate(() => localStorage.getItem("cad.viewer.author"))).toBe("Léa (atelier)");

  // Measure: what is tapped, then a point-to-point distance.
  await bar.getByRole("button", { name: "Mesure" }).tap();
  await expect(page.getByRole("tab", { name: "Sélection" })).toHaveAttribute("aria-selected", "true");
  const view = (await page.locator(".vw-center canvas").first().boundingBox())!;
  // The bâti (base plate), below the shafts.
  await page.touchscreen.tap(view.x + view.width * 0.6, view.y + view.height * 0.62);
  await expect(page.locator(".vw-measure .vw-result")).toBeVisible({ timeout: 10_000 });
  await shot(page, "4-mesure-selection");
  await page.getByRole("tab", { name: "Distance" }).tap();
  // Two points of the base plate (left and right of the shafts).
  await page.touchscreen.tap(view.x + view.width * 0.33, view.y + view.height * 0.55);
  await page.touchscreen.tap(view.x + view.width * 0.62, view.y + view.height * 0.62);
  await expect(page.locator(".vw-measure .vw-result strong")).toContainText("mm", { timeout: 10_000 });
  await shot(page, "5-mesure-distance");

  // Motion: replay, read-only.
  await bar.getByRole("button", { name: "Motion" }).tap();
  const play = page.getByRole("button", { name: "Lecture" });
  await expect(play).toBeVisible();
  await play.tap();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Pause" }).tap();
  const t = Number(await page.locator(".vw-motion input[type=range]").inputValue());
  expect(t).toBeGreaterThan(0);
  await shot(page, "6-motion");

  // Projects: public list (simulated server), sign-in offered.
  await bar.getByRole("button", { name: "Projets" }).tap();
  await expect(page.getByText("Banc d'essai (démo)")).toBeVisible();
  await shot(page, "7-projets");

  // Read-only: no saved state for a later session.
  expect(await page.evaluate(() => localStorage.getItem("cad.autosave"))).toBeNull();
  expect(errors).toEqual([]);
});

test("phone: drawing shown read-only, pinch zoom and page tabs", async ({ browser }) => {
  // 1. A drawing made on the computer (box + Drawing tab, saved into a simulated folder).
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "fr-FR" });
  const pc = await desk.newPage();
  await pc.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    const w = window as unknown as Record<string, unknown>;
    const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("projet-vw", { create: true });
    w.showDirectoryPicker = dir;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => (await dir()).getFileHandle(o.suggestedName, { create: true });
  });
  await pc.goto("/");
  await expect(pc.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await pc.getByRole("button", { name: "Boîte" }).click();
  await pc.getByRole("button", { name: "✓ Valider" }).click();
  await pc.getByRole("tab", { name: "Mise en plan", exact: true }).click();
  await expect(pc.locator(".drawing-sheet .view-loading")).toHaveCount(0, { timeout: 60_000 });
  await pc.keyboard.press("Control+s");
  await expect(pc.locator(".statusbar")).toContainText("Enregistré", { timeout: 30_000 });
  const files = await pc.evaluate(async () => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet-vw");
    const out: Record<string, number[]> = {};
    for await (const [k, h] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries()) out[k] = [...new Uint8Array(await (await h.getFile()).arrayBuffer())];
    return out;
  });
  await desk.close();
  const vdrw = Object.keys(files).find((f) => f.endsWith(".vdrw"))!;
  expect(vdrw).toBeTruthy();
  const { zipSync, strToU8 } = await import("fflate");
  const pack = zipSync({ "pack.json": strToU8(JSON.stringify({ format: "cad.pack", version: 1, root: vdrw })), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, new Uint8Array(v)])) });

  // 2. The phone opens it (served in place of an example pack): sheet shown, no 3D tabs, Drawings tab.
  const errors: string[] = [];
  const page = await browser.newPage({ ...pixel, locale: "fr-FR" });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("cad.lang", "fr"));
  await page.route("**/examples/cardan-double.zip", (route) => route.fulfill({ status: 200, body: Buffer.from(pack), contentType: "application/zip" }));
  await page.goto("/?viewer=1&exemple=cardan");
  const sheet = page.locator(".drawing-sheet");
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  await expect(sheet.locator(".view-loading")).toHaveCount(0, { timeout: 60_000 });
  const bar = page.locator(".vw-bar");
  await expect(bar.getByRole("button", { name: "Plans" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Arbre" })).toHaveCount(0);
  await expect(page.locator(".dr-page-add")).toBeHidden();
  await page.waitForTimeout(800);
  await shot(page, "8-plan");

  // Two-finger zoom: the view box shrinks around the fingers.
  const width = async () => Number((await sheet.getAttribute("viewBox"))!.split(" ")[2]);
  const before = await width();
  const r = (await sheet.boundingBox())!;
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  await sheet.evaluate((el, { cx, cy }) => {
    const ev = (type: string, id: number, x: number, y: number) =>
      el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: x, clientY: y, bubbles: true, isPrimary: id === 1 }));
    ev("pointerdown", 1, cx - 30, cy);
    ev("pointerdown", 2, cx + 30, cy);
    for (let k = 1; k <= 5; k++) {
      ev("pointermove", 1, cx - 30 - k * 20, cy);
      ev("pointermove", 2, cx + 30 + k * 20, cy);
    }
    ev("pointerup", 1, cx - 130, cy);
    ev("pointerup", 2, cx + 130, cy);
  }, { cx, cy });
  const after = await width();
  expect(after).toBeLessThan(before * 0.5);
  await shot(page, "9-plan-zoom");

  // Nothing edits the sheet: a tap selects nothing, the drawing stays unmodified.
  await bar.getByRole("button", { name: "Plans" }).tap();
  await expect(page.locator(".vw-sheet .vw-row")).toHaveCount(1);
  expect(errors).toEqual([]);
  await page.close();
});
