import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Badges of the documents (lot 12) between two accounts, against a real server (wt-server-collab with migration 062):
 * COLLAB_TOKENS names the JSON file { url, tokens: { alice, bob } }; skipped without it.
 *
 * Alice shares « Robot » publicly (a flange placed in an assembly); Bob joins, opens the flange and sets « Cote à
 * vérifier » from the banner of the document. Alice sees the dot in the assembly tree (who set it in the tooltip),
 * filters the documents of the panel on « Cote à vérifier », then moves the flange to « Terminé » from its card: the
 * counter says 1 done out of 2, and Bob sees it after a sync.
 */

const tokensFile = process.env.COLLAB_TOKENS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function user(browser: Browser, name: string, url: string, token: string, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 } })).newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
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
  await page.evaluate(
    async ({ name, url, token }) => {
      const root = await navigator.storage.getDirectory();
      for await (const n of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(n, { recursive: true });
      await (await import("/src/profile.ts")).setUserName(name);
      (await import("/src/host.ts")).setLibraryAccess({ url, accessToken: () => token });
    },
    { name, url, token },
  );
  return page;
}

const pull = (page: Page) => page.evaluate(async ({ storeUrl }) => void (await ((await import(/* @vite-ignore */ storeUrl)) as Store).pull()), { storeUrl });

test("badges: Bob sets « Cote à vérifier », Alice sees it in the tree and filters on it, then marks the part done", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);

  // Alice: the flange, an assembly placing it, project Robot (both added), v1 of each, shared publicly.
  const { pid, docId } = await alice.evaluate(
    async ({ storeUrl }) => {
      const S = await import("/src/store.ts");
      const W = await import("/src/workspace.ts");
      const D = await import("/src/docfiles/documents.ts");
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      S.commit((d) => {
        d.name = "Bride";
        d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
        d.rollback = 1;
      });
      const bride = W.ws.activeId;
      if (!(await D.saveDoc(bride))) throw new Error("part not saved");
      W.newAssembly();
      W.renameAssembly("Robot");
      W.insertPart(bride);
      const asm = W.ws.activeId;
      if (!(await D.saveDoc(asm))) throw new Error("assembly not saved");
      if (!(await M.createProject(`Robot ${Date.now()}`))) throw new Error("no project");
      if (M.project()!.documents.length !== 2) throw new Error("documents not added");
      if (!(await M.publishVersion(bride, "v1"))) throw new Error("part v1 not published");
      if (!(await M.publishVersion(asm, "v1"))) throw new Error("assembly v1 not published");
      if (!(await M.shareOnline("public"))) throw new Error("not shared");
      W.activate(asm);
      return { pid: (M.backend() as unknown as { id: string }).id, docId: M.linkOf(bride)!.doc.id };
    },
    { storeUrl },
  );

  // Bob joins and opens the flange: « Badges ✎ » in the banner of the document, « Cote à vérifier ».
  expect(await bob.evaluate(async ({ storeUrl, pid }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).openOnline(pid, "join"), { storeUrl, pid })).toBe(true);
  expect(await bob.evaluate(async ({ storeUrl, docId }) => !!(await ((await import(/* @vite-ignore */ storeUrl)) as Store).openProjectDoc(docId)), { storeUrl, docId })).toBe(true);
  const banner = bob.getByTestId("prj-edit-banner");
  await expect(banner).toBeVisible();
  await banner.getByTestId("prj-badge-edit").click();
  const editor = banner.getByTestId("prj-badge-editor");
  await expect(editor).toBeVisible();
  await expect(editor).not.toContainText("Rejoignez le projet");
  await editor.locator('[data-badge="check-dims"]').click();
  await expect(editor.locator('[data-badge="check-dims"]')).toHaveAttribute("aria-pressed", "true");
  await expect(banner.getByTestId("prj-badge-pills").locator('[data-badge="check-dims"]')).toContainText("Cote à vérifier");

  // Alice: the dot on the flange occurrence of the assembly tree, set by Bob.
  await pull(alice);
  await alice.locator(".doc-tab", { hasText: "Robot" }).click();
  const row = alice.locator(".tree-row", { hasText: "Bride" }).first();
  const dot = row.getByTestId("prj-badge-dots").locator('[data-badge="check-dims"]');
  await expect(dot).toBeVisible();
  await expect(dot).toHaveAttribute("title", /Cote à vérifier — posé par Bob le/);

  // Filter of the Project panel: only the flange.
  await alice.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const pane = alice.locator(".prj-pane");
  await pane.getByTestId("prj-badge-filter-select").selectOption("check-dims");
  await expect(pane.locator(".prj-docs li")).toHaveCount(1);
  await expect(pane.locator(".prj-docs li")).toContainText("Bride");
  await pane.getByTestId("prj-badge-filter-select").selectOption("");
  await expect(pane.locator(".prj-docs li")).toHaveCount(2);

  // Alice opens the flange and moves it to « Terminé » from its card.
  await pane.locator(".prj-docs .prj-doc", { hasText: "Bride" }).click();
  await expect(pane.locator(".prj-card h3")).toContainText("Bride");
  await pane.locator(".prj-card").getByTestId("prj-badge-edit").click();
  await pane.locator(".prj-card").getByTestId("prj-badge-editor").locator('[data-badge="done"]').click();
  await expect(pane.locator(".prj-card").getByTestId("prj-badge-editor").locator('[data-badge="done"]')).toHaveAttribute("aria-checked", "true");
  await expect(pane.getByTestId("prj-badge-done")).toContainText("1 terminé(s) sur 2");
  // The history says who did what.
  await pane.locator(".prj-card .prj-badge-log summary").click();
  await expect(pane.locator(".prj-card .prj-badge-log")).toContainText("Bob a posé « Cote à vérifier »");
  await expect(pane.locator(".prj-card .prj-badge-log")).toContainText("Alice a posé « Terminé »");

  // Bob, after a sync: « Terminé » on the flange in his list, both badges kept.
  await pull(bob);
  await bob.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const bobRow = bob.locator(".prj-pane .prj-docs li", { hasText: "Bride" });
  await expect(bobRow.locator('[data-badge="done"]')).toContainText("Terminé");
  await expect(bobRow.locator('[data-badge="check-dims"]')).toBeVisible();

  expect(errors).toEqual([]);
});
