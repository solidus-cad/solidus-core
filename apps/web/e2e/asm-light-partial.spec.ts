import { expect, test, type Page } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * Large assemblies: lightweight opening (parts shown from their mesh.bin, feather in the tree, Resolve all), Unload /
 * Load of an occurrence's document (its box in its place, its reference kept by the save) and Open with options
 * (components left unloaded). Four parts, two occurrences each, in a project folder (same files as perf-asm-load).
 */
test.setTimeout(300_000);

const PARTS = 4;

function partFile(i: number): Uint8Array {
  const holes = Array.from({ length: 6 }, (_, k) => ({
    id: `p${i}-h${k}`,
    type: "cylinder",
    name: `Trou ${k}`,
    params: { op: "cut", radius: String(3 + (k % 3) + (i % 4) * 0.5), height: "60", x: String(12 + k * 11), y: String(15 + (k % 2) * 30), z: "-5", axis: "z" },
  }));
  const doc = {
    format: "cad.part",
    formatVersion: 1,
    id: `p${i}`,
    name: `P${i}`,
    units: "mm",
    parameters: [],
    features: [
      { id: `p${i}-b`, type: "box", name: "Boîte", params: { op: "add", x: "0", y: "0", z: "0", width: String(80 + (i % 7) * 5), depth: "60", height: "40" } },
      ...holes,
      { id: `p${i}-f`, type: "fillet", name: "Congé", params: { radius: "1.5" } },
    ],
    rollback: 8,
    appearance: { color: i % 2 ? "#8aa0b8" : "#b8a08a" },
  };
  return zipSync({ "document.json": strToU8(JSON.stringify(doc)) });
}

function assemblyFile(): Uint8Array {
  const components = [];
  const references = [];
  for (let i = 0; i < PARTS; i++) {
    for (const copy of [0, 1]) {
      const x = (i % 10) * 150;
      const y = Math.floor(i / 10) * 120 + copy * 600;
      components.push({ id: `c${i}-${copy}`, name: `P${i}`, partId: `p${i}`, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1], fixed: true });
    }
    references.push({ id: `p${i}`, kind: "part", name: `P${i}`, path: `P${i}.vpart` });
  }
  const asm = { format: "cad.assembly", formatVersion: 1, id: "big", name: "Gros", components, mates: [], groups: [] };
  return zipSync({
    "assembly.json": strToU8(JSON.stringify(asm)),
    "references.json": strToU8(JSON.stringify({ format: "cad.references", references })),
  });
}

async function setup(page: Page, lanes: string | null) {
  await page.addInitScript((lanes) => {
    const w = window as unknown as Record<string, unknown>;
    const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("projet", { create: true });
    w.showDirectoryPicker = dir;
    w.showSaveFilePicker = async (o: { suggestedName: string }) => (await dir()).getFileHandle(o.suggestedName, { create: true });
    w.showOpenFilePicker = async () => [await (await dir()).getFileHandle(w.__nextOpen as string)];
    // Once per tab: the preferences set by the test survive the reloads.
    if (sessionStorage.getItem("e2e.init")) return;
    sessionStorage.setItem("e2e.init", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    if (lanes) localStorage.setItem("cad.meshLanes", lanes);
  }, lanes);
}

/** Opens Gros.vasm and returns the console line printed once every mesh is shown. */
async function openAndTime(page: Page): Promise<string> {
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  const done = page.waitForEvent("console", { predicate: (m) => m.text().startsWith("Maillages d'assemblage"), timeout: 800_000 });
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__nextOpen = "Gros.vasm"));
  await page.evaluate(async () => {
    const { openDocument } = await import("/src/files.ts");
    await openDocument();
  });
  return (await done).text();
}

async function writeProject(page: Page, files: Record<string, number[]>) {
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("projet", { recursive: true }).catch(() => {});
    const d = await root.getDirectoryHandle("projet", { create: true });
    for (const [name, bytes] of Object.entries(files)) {
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(new Uint8Array(bytes));
      await w.close();
    }
  }, files);
}

const withMesh = (page: Page) =>
  page.evaluate(async () => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet");
    const out: Record<string, number[]> = {};
    for await (const [name, h] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries()) {
      // Files being written (temporary .crswap) come and go: skipped.
      if (!name.endsWith(".vpart")) continue;
      try {
        out[name] = [...new Uint8Array(await (await h.getFile()).arrayBuffer())];
      } catch {
        // being replaced: read on the next poll
      }
    }
    return out;
  });


const vasm = (page: Page) =>
  page.evaluate(async () => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("projet");
    return [...new Uint8Array(await (await (await d.getFileHandle("Gros.vasm")).getFile()).arrayBuffer())];
  });

test("lightweight opening, unload / load, open with options", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const files: Record<string, number[]> = { "Gros.vasm": [...assemblyFile()] };
  for (let i = 0; i < PARTS; i++) files[`P${i}.vpart`] = [...partFile(i)];
  await setup(page, null);
  await page.goto("/");
  await writeProject(page, files);
  await openAndTime(page);
  // Saved: the parts get their mesh.bin (in the background).
  expect(
    await page.evaluate(async () => {
      const { saveDoc } = await import("/src/docfiles/documents.ts");
      const { ws } = await import("/src/workspace.ts");
      return saveDoc(ws.activeId);
    }),
  ).toBe(true);
  await expect
    .poll(async () => Object.entries(await withMesh(page)).filter(([, b]) => "mesh.bin" in unzipSync(new Uint8Array(b))).length, { timeout: 120_000 })
    .toBe(PARTS);

  // 1. Lightweight: every occurrence flagged, Resolve all recomputes them.
  await page.evaluate(() => localStorage.setItem("cad.asmLightweight", "1"));
  await page.reload();
  await openAndTime(page);
  const tree = page.locator(".asm-tree");
  await expect(tree.getByTestId("asm-light-badge")).toHaveCount(PARTS * 2);
  await tree.getByTestId("asm-resolve-all").click();
  await expect(tree.getByTestId("asm-light-badge")).toHaveCount(0, { timeout: 120_000 });

  // 2. Unload P1 (its two occurrences), save: its reference stays, with its box; Load reads it again.
  await tree.locator(".tree-row", { hasText: "P1" }).first().click({ button: "right" });
  await page.locator(".menu-popup.context").getByText("Décharger", { exact: true }).click();
  await expect(tree.getByTestId("asm-unloaded-badge")).toHaveCount(2);
  expect(
    await page.evaluate(async () => {
      const { saveDoc } = await import("/src/docfiles/documents.ts");
      const { ws } = await import("/src/workspace.ts");
      return saveDoc(ws.activeId);
    }),
  ).toBe(true);
  const refs = JSON.parse(strFromU8(unzipSync(new Uint8Array(await vasm(page)))["references.json"]!)) as { references: { id: string; box?: { lo: number[]; hi: number[] } }[] };
  expect(refs.references.map((r) => r.id).sort()).toEqual(["p0", "p1", "p2", "p3"]);
  expect(refs.references.find((r) => r.id === "p1")!.box!.hi[2]).toBeCloseTo(40, 0);
  await tree.getByTestId("asm-unloaded-badge").first().click();
  await expect(tree.getByTestId("asm-unloaded-badge")).toHaveCount(0, { timeout: 60_000 });

  // 3. Open with options: P2 left unloaded, not lightweight.
  await page.evaluate(() => localStorage.setItem("cad.asmLightweight", "0"));
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await page.evaluate(async () => {
    (window as unknown as Record<string, unknown>).__nextOpen = "Gros.vasm";
    const { openWithOptions } = await import("/src/docfiles/OpenOptionsDialog.tsx");
    await openWithOptions();
  });
  const dlg = page.getByTestId("open-options");
  await expect(dlg.locator("input[type=checkbox]")).toHaveCount(PARTS + 1);
  await dlg.locator("label", { hasText: "P2" }).locator("input").uncheck();
  await dlg.getByRole("button", { name: "Ouvrir" }).click();
  await expect(tree.getByTestId("asm-unloaded-badge")).toHaveCount(2, { timeout: 60_000 });
  await expect(tree.getByTestId("asm-light-badge")).toHaveCount(0);
  await expect(tree.getByTestId("asm-load-all")).toBeVisible();
  expect(errors).toEqual([]);
});
