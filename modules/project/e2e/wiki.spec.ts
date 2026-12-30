import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Wiki of a part (lot 9), on an online project between two accounts (real server: COLLAB_TOKENS names the JSON file
 * { url, tokens } of the collaborative e2e server; skipped without it).
 *
 * Alice (owner) opens the wiki of Bride from the banner of the document: empty page, template in one click, text with a
 * pasted picture and a link; properties read-only at the top (material). Bob (contributor) finds it from the list of
 * documents (📖 filled) and by the search of the panel, sees the picture, changes the page directly. Alice sees the
 * history (two revisions), looks at the first one and brings it back; Bob gets it. A [[Bride]] link of a discussion
 * page and the graph open the wiki too.
 */

const tokensFile = process.env.COLLAB_TOKENS;
const shots = process.env.SHOTS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function user(browser: Browser, name: string, url: string, token: string, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("dialog", (d) => void d.accept());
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
      const host = await import("/src/host.ts");
      host.setLibraryAccess({ url, accessToken: () => token });
    },
    { name, url, token },
  );
  return page;
}

const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `lot9-${name}.png`) });
};
const pull = (page: Page) => page.evaluate(async ({ storeUrl }) => void (await ((await import(/* @vite-ignore */ storeUrl)) as Store).pull()), { storeUrl });

async function pastePicture(ta: ReturnType<Page["locator"]>) {
  await ta.evaluate(async (t: HTMLTextAreaElement) => {
    const c = document.createElement("canvas");
    c.width = 160;
    c.height = 80;
    const g = c.getContext("2d")!;
    g.fillStyle = "#16a34a";
    g.fillRect(0, 0, 160, 80);
    g.fillStyle = "#fff";
    g.beginPath();
    g.arc(80, 40, 25, 0, Math.PI * 2);
    g.fill();
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "bride-cote.png", { type: "image/png" }));
    t.setSelectionRange(t.value.length, t.value.length);
    t.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(ta).toHaveValue(/!\[bride-cote\]\(obj:[0-9a-f]{64}\)/);
}

test("wiki of a part: template, picture and link by Alice, Bob finds it, changes it, Alice brings back the first version", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);

  const pid = await alice.evaluate(
    async ({ storeUrl }) => {
      const S = await import("/src/store.ts");
      const W = await import("/src/workspace.ts");
      const D = await import("/src/docfiles/documents.ts");
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      S.commit((d) => {
        d.name = "Bride";
        d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
        d.rollback = 1;
        (d as unknown as { material: unknown }).material = { name: "Acier S235", density: 7.85 };
      });
      const bride = W.ws.activeId;
      if (!(await D.saveDoc(bride))) throw new Error("not saved");
      if (!(await M.createProject("Cadre"))) throw new Error("no project");
      if (!(await M.publishVersion(bride, "v1"))) throw new Error("v1 not published");
      if (!(await M.shareOnline("private"))) throw new Error("not shared");
      if (!(await M.addMember("bob@collab.test"))) throw new Error("bob not invited");
      return (M.backend() as unknown as { id: string }).id;
    },
    { storeUrl },
  );
  const inv = await bob.evaluate(
    async ({ storeUrl, pid }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      await M.refreshInvitations();
      return M.invitations().find((i) => i.projectId === pid)?.id ?? null;
    },
    { storeUrl, pid },
  );
  await bob.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await bob.locator(`[data-invitation="${inv}"]`).getByRole("button", { name: "Accepter" }).click();
  await expect(bob.locator(".statusbar")).toContainText("Vous avez rejoint « Cadre »");

  // --- Alice: banner of the document → empty wiki → template ----------------------------------------------------------------
  const banner = alice.getByTestId("prj-edit-banner");
  await expect(banner).toHaveAttribute("data-kind", "official");
  await expect(banner.getByTestId("prj-wiki-open")).toHaveClass(/empty/);
  await banner.getByTestId("prj-wiki-open").click();
  const wiki = alice.getByTestId("prj-wiki");
  await expect(wiki).toHaveAttribute("data-doc", /.+/);
  await expect(wiki.getByTestId("prj-wiki-material")).toHaveText("Acier S235");
  await expect(wiki.getByTestId("prj-wiki-version")).toContainText("Alice");
  await expect(wiki.getByTestId("prj-wiki-empty")).toBeVisible();
  await shot(alice, "1-wiki-vide");
  await wiki.getByTestId("prj-wiki-template").click();
  const ta = wiki.getByTestId("prj-page-text");
  await expect(ta).toHaveValue(/## Rôle\n\n## Matériau\n\n## Fabrication\n\n## Choix de conception\n\n## À faire\n- \[ \] /);
  // Under « Rôle »: a sentence; a supplier link and a picture at the end.
  await ta.evaluate((t: HTMLTextAreaElement) => {
    const i = t.value.indexOf("## Rôle\n") + "## Rôle\n".length;
    t.setSelectionRange(i, i);
  });
  await ta.pressSequentially("Tient le tube du cadre, quatre vis M6.");
  await ta.evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(t.value.length, t.value.length));
  await ta.pressSequentially("\nFournisseur : [Méca-Précis](https://example.com/meca)\n");
  await pastePicture(ta);
  await shot(alice, "2-modele-rempli");
  await wiki.getByTestId("prj-page-save").click();
  const body = wiki.getByTestId("prj-wiki-body");
  await expect(body).toContainText("Tient le tube du cadre");
  await expect(body.locator("img.prj-md-img")).toBeVisible();
  await expect(body.locator('a[href="https://example.com/meca"]')).toHaveText("Méca-Précis");
  await expect(wiki.getByTestId("prj-wiki-history").locator("summary")).toContainText("(1)");
  await shot(alice, "3-wiki-alice");
  await wiki.getByTestId("prj-wiki-close").click();
  await expect(wiki).toHaveCount(0);
  await expect(banner.getByTestId("prj-wiki-open")).not.toHaveClass(/empty/);

  // --- Bob: the 📖 of the list is filled; search finds the page by its text; Bob changes it directly ------------------------------
  await pull(bob);
  const bpane = bob.locator(".prj-pane");
  await expect(bpane.getByTestId("prj-doc-wiki")).toHaveAttribute("data-filled", "1");
  await bpane.getByTestId("prj-search-input").fill("meca precis");
  await expect(bpane.getByTestId("prj-search-hit")).toHaveCount(1);
  await expect(bpane.getByTestId("prj-search-hit")).toHaveAttribute("data-kind", "wiki");
  await expect(bpane.getByTestId("prj-search-hit")).toContainText("Méca-Précis");
  await shot(bob, "4-recherche");
  await bpane.getByTestId("prj-search-hit").click();
  const bwiki = bob.getByTestId("prj-wiki");
  await expect(bwiki.getByTestId("prj-wiki-body").locator("img.prj-md-img")).toBeVisible();
  await expect(bwiki.getByTestId("prj-wiki-body")).toContainText("Tient le tube du cadre");
  await bwiki.getByTestId("prj-wiki-edit").click();
  const bta = bwiki.getByTestId("prj-page-text");
  await bta.evaluate((t: HTMLTextAreaElement) => {
    const i = t.value.indexOf("## Matériau\n") + "## Matériau\n".length;
    t.setSelectionRange(i, i);
  });
  await bta.pressSequentially("Plutôt de l'alu 6060 : deux fois plus léger.");
  await bwiki.getByTestId("prj-page-save").click();
  await expect(bwiki.getByTestId("prj-wiki-body")).toContainText("alu 6060");
  await expect(bwiki.getByTestId("prj-wiki-history").locator("summary")).toContainText("(2)");
  await shot(bob, "5-bob-modifie");
  await bwiki.getByTestId("prj-wiki-close").click();

  // --- Alice: history, the first version seen then brought back -----------------------------------------------------------------
  await pull(alice);
  await banner.getByTestId("prj-wiki-open").click();
  await expect(wiki.getByTestId("prj-wiki-body")).toContainText("alu 6060");
  await wiki.getByTestId("prj-wiki-history").locator("summary").click();
  const revs = wiki.getByTestId("prj-wiki-rev");
  await expect(revs).toHaveCount(2);
  await expect(revs.nth(0)).toContainText("Bob");
  await expect(revs.nth(0)).toContainText("version actuelle");
  await expect(revs.nth(1)).toContainText("Alice");
  await revs.nth(1).getByTestId("prj-wiki-see").click();
  await expect(revs.nth(1).getByTestId("prj-wiki-old")).toContainText("Tient le tube du cadre");
  await expect(revs.nth(1).getByTestId("prj-wiki-old")).not.toContainText("alu 6060");
  await shot(alice, "6-historique");
  await revs.nth(1).getByTestId("prj-wiki-restore").click();
  await expect(revs).toHaveCount(3);
  await expect(revs.nth(0)).toContainText("reprend la version du");
  await expect(wiki.getByTestId("prj-wiki-body")).not.toContainText("alu 6060");
  await expect(wiki.getByTestId("prj-wiki-body").locator("img.prj-md-img")).toBeVisible();
  await shot(alice, "7-retour-arriere");
  await wiki.getByTestId("prj-wiki-close").click();

  await pull(bob);
  await bpane.getByTestId("prj-doc-wiki").click();
  await expect(bwiki.getByTestId("prj-wiki-body")).toContainText("Tient le tube du cadre");
  await expect(bwiki.getByTestId("prj-wiki-body")).not.toContainText("alu 6060");
  await bwiki.getByTestId("prj-wiki-close").click();

  // --- A [[Bride]] link of a discussion page: the name opens the part, 📖 its wiki ---------------------------------------------
  const disc = alice.locator(".prj-pane").getByTestId("prj-discussion");
  await alice.getByRole("tab", { name: "Projet", exact: true }).last().click();
  if (!(await disc.evaluate((d) => (d as HTMLDetailsElement).open))) await disc.locator("summary").click();
  await disc.getByTestId("prj-page-name").fill("Choix du cadre");
  await disc.getByTestId("prj-page-create").click();
  const pg = disc.getByTestId("prj-page");
  await pg.getByTestId("prj-page-edit").click();
  await pg.getByTestId("prj-page-text").fill("# Choix du cadre\n\nVoir [[Bride]].\n");
  await pg.getByTestId("prj-page-save").click();
  // Wiki pages are not listed with the discussion pages.
  await expect(disc.locator(".prj-pages li")).toHaveCount(1);
  await pg.getByTestId("prj-md").locator("a.prj-md-wiki").click();
  await expect(wiki).toBeVisible();
  await expect(wiki.getByTestId("prj-wiki-body")).toContainText("Tient le tube du cadre");
  await wiki.getByTestId("prj-wiki-close").click();

  // --- The graph: a node, then 📖 Wiki ------------------------------------------------------------------------------------------
  await alice.locator(".prj-pane").getByRole("button", { name: "Graphe du projet" }).click();
  await alice.locator('.prj-node[data-name="Bride"]').first().click();
  await alice.getByTestId("prj-graph-wiki").click();
  await expect(wiki).toBeVisible();
  await wiki.getByTestId("prj-wiki-close").click();
  expect(errors).toEqual([]);
});
