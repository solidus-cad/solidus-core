import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Polls made with the form and formatted pages, on an online project between two accounts (real server: COLLAB_TOKENS
 * names the JSON file { url, tokens } of the collaborative e2e server; skipped without it).
 *
 * Scenario: Alice shares « Cadre » with Bride, invites Bob. Alice starts a poll from the Discussion section (question,
 * three choices, one removed, one moved, end date): never any YAML on screen, not even in the editor. Alice and Bob
 * vote, Bob changes his vote; bars, counts and names on both sides; Alice closes it. Alice writes a page with the
 * toolbar (bold, mention of Bob, part Bride, a pasted picture): the preview shows the picture of the project, the
 * link opens the part. Bob sees the mention badge and the picture. A draft left unsaved comes back.
 */

const tokensFile = process.env.COLLAB_TOKENS;
const shots = process.env.SHOTS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function user(browser: Browser, name: string, url: string, token: string, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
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
      const host = await import("/src/host.ts");
      host.setLibraryAccess({ url, accessToken: () => token });
    },
    { name, url, token },
  );
  return page;
}

const shot = async (page: Page, name: string, el?: ReturnType<Page["locator"]>) => {
  if (!shots) return;
  if (el) await el.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, `lot8-${name}.png`) });
};
const pull = (page: Page) => page.evaluate(async ({ storeUrl }) => void (await ((await import(/* @vite-ignore */ storeUrl)) as Store).pull()), { storeUrl });

async function openDiscussion(page: Page) {
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const disc = page.locator(".prj-pane").getByTestId("prj-discussion");
  if (!(await disc.evaluate((d) => (d as HTMLDetailsElement).open))) await disc.locator("summary").click();
  return disc;
}

test("polls from the form, two accounts vote, closing; a formatted page with a pasted picture and a part link", async ({ browser }) => {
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

  // --- Alice: a poll from the form -------------------------------------------------------------------------------------------
  const disc = await openDiscussion(alice);
  await disc.getByTestId("prj-new-poll").click();
  const form = disc.getByTestId("prj-poll-form");
  // Empty: refused with a sentence.
  await form.getByTestId("prj-poll-submit").click();
  await expect(form.getByRole("alert")).toContainText("au moins deux choix");
  await form.getByTestId("prj-poll-question").fill("Quel matériau pour le cadre ?");
  const opts = form.getByTestId("prj-poll-option");
  await opts.nth(0).fill("Acier S235");
  await opts.nth(1).fill("Bois");
  await form.getByTestId("prj-poll-add-option").click();
  await opts.nth(2).fill("Alu 6060");
  await form.getByTestId("prj-poll-add-option").click();
  await opts.nth(3).fill("Inox 304");
  await form.getByRole("button", { name: "Retirer ce choix" }).nth(1).click();
  await form.getByRole("button", { name: "Monter" }).nth(2).click();
  await expect(opts).toHaveCount(3);
  expect(await opts.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(["Acier S235", "Inox 304", "Alu 6060"]);
  await form.getByTestId("prj-poll-closes").fill("2099-12-31");
  await shot(alice, "1-formulaire-sondage", form);
  await form.getByTestId("prj-poll-submit").click();

  const pg = disc.getByTestId("prj-page");
  await expect(pg).toContainText("Sondages");
  const poll = pg.getByTestId("prj-poll");
  await expect(poll).toContainText("Quel matériau pour le cadre ?");
  await expect(poll).toContainText("clôture le 2099-12-31");
  await expect(pg).not.toContainText("options:");
  // The editor shows one line for the poll, never its block.
  await pg.getByTestId("prj-page-edit").click();
  const ta = pg.getByTestId("prj-page-text");
  await expect(ta).toHaveValue(/\{\{poll:[A-Za-z0-9_-]+\}\} Quel matériau pour le cadre \?/);
  expect(await ta.inputValue()).not.toContain("options:");
  await pg.getByRole("button", { name: "Annuler" }).click();

  // Alice votes Alu.
  await poll.getByLabel("Alu 6060").check();
  await poll.getByTestId("prj-poll-vote").click();
  await expect(poll.getByTestId("prj-poll-mine")).toHaveText("Mon vote : Alu 6060");
  await expect(poll).toContainText("1 votant(s)");

  // --- Bob votes, then changes his vote ---------------------------------------------------------------------------------------
  await pull(bob);
  const bdisc = await openDiscussion(bob);
  await bdisc.locator(".prj-pages").getByRole("button", { name: "Sondages" }).click();
  const bpoll = bdisc.getByTestId("prj-poll");
  await expect(bpoll).toContainText("1 votant(s)");
  // Bob, not the author: neither close nor edit.
  await expect(bpoll.getByTestId("prj-poll-close")).toHaveCount(0);
  await expect(bpoll.getByTestId("prj-poll-edit")).toHaveCount(0);
  await bpoll.getByLabel("Acier S235").check();
  await bpoll.getByTestId("prj-poll-vote").click();
  await expect(bpoll.getByTestId("prj-poll-mine")).toHaveText("Mon vote : Acier S235");
  await bpoll.getByTestId("prj-poll-change").click();
  await bpoll.getByLabel("Inox 304").check();
  await bpoll.getByTestId("prj-poll-vote").click();
  await expect(bpoll.getByTestId("prj-poll-mine")).toHaveText("Mon vote : Inox 304");
  await expect(bpoll.getByTestId("prj-poll-count")).toHaveText(["0", "1", "1"]);
  await expect(bpoll.getByTestId("prj-poll-names")).toContainText("Alice : Alu 6060");
  await expect(bpoll.getByTestId("prj-poll-names")).toContainText("Bob : Inox 304");
  await shot(bob, "2-sondage-vote", bpoll);

  // --- Alice sees both votes, cannot edit a voted poll, closes it --------------------------------------------------------------
  await pull(alice);
  await expect(poll).toContainText("2 votant(s)");
  await expect(poll.getByTestId("prj-poll-count")).toHaveText(["0", "1", "1"]);
  await expect(poll.getByTestId("prj-poll-edit")).toHaveCount(0);
  await poll.getByTestId("prj-poll-close").click();
  await expect(poll).toContainText("clos par Alice");
  await pull(bob);
  await expect(bpoll).toContainText("clos par Alice");
  await expect(bpoll.getByTestId("prj-poll-change")).toHaveCount(0);
  await expect(bpoll.getByTestId("prj-poll-vote")).toHaveCount(0);
  await shot(alice, "3-sondage-clos", poll);

  // --- A formatted page: toolbar, mention, part, pasted picture -------------------------------------------------------------------
  await disc.getByTestId("prj-page-name").fill("Notes de conception");
  await disc.getByTestId("prj-page-create").click();
  await expect(pg).toContainText("Notes de conception");
  await pg.getByTestId("prj-page-edit").click();
  await ta.fill("");
  await ta.press("End");
  await pg.getByTestId("prj-md-bold").click();
  await ta.pressSequentially("Important");
  await ta.press("End");
  await ta.press("End");
  await ta.pressSequentially(" : avis de ");
  // The cursor moved to the end: the next inserts go after.
  await ta.evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(t.value.length, t.value.length));
  await pg.getByTestId("prj-md-mention").selectOption("Bob");
  await ta.evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(t.value.length, t.value.length));
  await ta.pressSequentially("sur la ");
  await pg.getByTestId("prj-md-part").selectOption("Bride");
  // A picture pasted from the clipboard (a PNG drawn here).
  await ta.evaluate(async (t: HTMLTextAreaElement) => {
    const c = document.createElement("canvas");
    c.width = 120;
    c.height = 60;
    const g = c.getContext("2d")!;
    g.fillStyle = "#3b82f6";
    g.fillRect(0, 0, 120, 60);
    g.fillStyle = "#fff";
    g.fillRect(20, 20, 80, 20);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "croquis.png", { type: "image/png" }));
    t.setSelectionRange(t.value.length, t.value.length);
    t.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(ta).toHaveValue(/!\[croquis\]\(obj:[0-9a-f]{64}\)/);
  const text = await ta.inputValue();
  expect(text).toContain("**Important** : avis de @Bob sur la [[Bride]]");
  await shot(alice, "4-editeur-barre", pg);
  await pg.getByTestId("prj-page-tab-preview").click();
  const md = pg.getByTestId("prj-md");
  await expect(md.locator("img.prj-md-img")).toBeVisible();
  await expect(md.locator("strong")).toHaveText("Important");
  await expect(md.locator(".prj-md-mention")).toHaveText("@Bob");
  await shot(alice, "5-apercu", pg);
  await pg.getByTestId("prj-page-save").click();
  await expect(pg.getByTestId("prj-page-edit")).toBeVisible();
  // The part link opens Bride (another part active before).
  const activeName = () => alice.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    return W.ws.entries.find((e) => e.id === W.ws.activeId)?.name ?? "";
  });
  await alice.evaluate(async () => (await import("/src/workspace.ts")).newPart());
  await expect.poll(activeName).not.toMatch(/^Bride/);
  await md.locator("a.prj-md-doc", { hasText: "Bride" }).click();
  await expect.poll(activeName).toMatch(/^Bride/);

  // --- Bob: mention badge, the picture from the server --------------------------------------------------------------------------
  await pull(bob);
  await expect(bdisc.getByTestId("prj-mentions")).toHaveText("@ 1");
  await expect(bdisc.getByTestId("prj-page-mention")).toHaveCount(1);
  await shot(bob, "6-mention", bdisc);
  await bdisc.locator(".prj-pages").getByRole("button", { name: /Notes de conception/ }).click();
  await expect(bdisc.getByTestId("prj-md").locator("img.prj-md-img")).toBeVisible();
  await expect(bdisc.getByTestId("prj-md").locator(".prj-md-mention.me")).toHaveText("@Bob");
  await expect(bdisc.getByTestId("prj-mentions")).toHaveCount(0);
  await shot(bob, "7-page-image", bdisc.getByTestId("prj-page"));

  // --- Draft: Alice leaves the editor without saving, comes back ---------------------------------------------------------------
  await disc.locator(".prj-pages").getByRole("button", { name: /Notes de conception/ }).click();
  await disc.locator(".prj-pages").getByRole("button", { name: /Notes de conception/ }).click();
  await pg.getByTestId("prj-page-edit").click();
  await ta.press("End");
  await ta.pressSequentially("\nPas fini");
  await disc.locator(".prj-pages").getByRole("button", { name: "Sondages" }).click();
  await disc.locator(".prj-pages").getByRole("button", { name: /Notes de conception/ }).click();
  await expect(pg.getByTestId("prj-page-draft")).toBeVisible();
  await expect(ta).toHaveValue(/Pas fini$/);
  expect(errors).toEqual([]);
});
