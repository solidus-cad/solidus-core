import { expect, test, type Page } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";

/**
 * Loading bench of a large assembly (run with PERF=1): PERF_PARTS distinct parts (box, holes, fillets on every edge),
 * two occurrences each, written as files in a project folder. Opens the assembly with one mesh kernel (as before the
 * mesh kernels), then with the default number; saves it (the parts get their mesh.bin); reopens it from the files.
 * Prints the time until every mesh is shown, from the console line of workspace.ts.
 */
test.skip(!process.env.PERF, "bench: PERF=1");
test.setTimeout(900_000);

const PARTS = Number(process.env.PERF_PARTS ?? 40);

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
  await page.keyboard.press("Control+o");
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

test("bench: opening a large assembly", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const files: Record<string, number[]> = { "Gros.vasm": [...assemblyFile()] };
  for (let i = 0; i < PARTS; i++) files[`P${i}.vpart`] = [...partFile(i)];

  // 1. One mesh kernel (the main one), no mesh in the files.
  await setup(page, "1");
  await page.goto("/");
  await writeProject(page, files);
  const one = await openAndTime(page);
  console.log(`BENCH 1 noyau : ${one}`);

  // 2. Default number of mesh kernels, same files.
  await page.evaluate(() => localStorage.removeItem("cad.meshLanes"));
  await page.addInitScript(() => localStorage.removeItem("cad.meshLanes"));
  // Same files (nothing saved yet): the project folder known to the application stays valid.
  await page.reload();
  const lanes = await page.evaluate(() => navigator.hardwareConcurrency);
  const many = await openAndTime(page);
  console.log(`BENCH N noyaux (${lanes} cœurs) : ${many}`);

  // 3. Save (unchanged assembly: Ctrl+S would do nothing): the parts get their mesh.bin, in the background.
  expect(
    await page.evaluate(async () => {
      const { saveDoc } = await import("/src/docfiles/documents.ts");
      const { ws } = await import("/src/workspace.ts");
      return saveDoc(ws.activeId);
    }),
  ).toBe(true);
  await expect
    .poll(async () => Object.entries(await withMesh(page)).filter(([n, b]) => n.endsWith(".vpart") && "mesh.bin" in unzipSync(new Uint8Array(b))).length, { timeout: 120_000 })
    .toBe(PARTS);

  // 4. Reopen: the meshes come from the files.
  await page.reload();
  const cached = await openAndTime(page);
  await expect(page.locator(".statusbar")).toContainText(`${PARTS} sans recalcul`);

  console.log(`BENCH parts=${PARTS} occurrences=${PARTS * 2} cores=${lanes}\n  1 noyau     : ${one}\n  N noyaux    : ${many}\n  mesh.bin    : ${cached}`);
  expect(errors).toEqual([]);
});
