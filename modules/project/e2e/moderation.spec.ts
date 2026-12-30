import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Reports and bans (lot 11) between three accounts, against a real server (wt-server-collab with migration 061):
 * COLLAB_TOKENS names the JSON file { url, tokens: { alice, bob, carol } }; skipped without it or without carol.
 *
 * Alice shares « Robot » publicly; Bob and Carol join. Bob writes a comment. Carol reports Bob from the members list
 * (« ⋯ › Signaler », reason, send) and his comment. Alice sees the badge and the two reports in the settings, bans Bob
 * (confirmation: reason, for good, hide his comments). Bob sees the message of the ban, can no longer comment nor
 * propose. Alice unbans him; Bob joins again and comments.
 */

const tokensFile = process.env.COLLAB_TOKENS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
const teamUrl = `/@fs${path.resolve(process.cwd(), "src/ui/team-store.ts")}`;
const modUrl = `/@fs${path.resolve(process.cwd(), "src/ui/moderation.ts")}`;
type Store = typeof import("../src/ui/store.ts");
type TeamStore = typeof import("../src/ui/team-store.ts");
type Mod = typeof import("../src/ui/moderation.ts");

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
const comment = (page: Page, node: string, text: string) =>
  page.evaluate(async ({ teamUrl, node, text }) => ((await import(/* @vite-ignore */ teamUrl)) as TeamStore).addComment(node, text), { teamUrl, node, text });
const openSettings = async (page: Page) => {
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const s = page.locator("details.prj-settings");
  if (!(await s.evaluate((d) => (d as HTMLDetailsElement).open))) await s.locator("summary").first().click();
};

test("report and ban: Carol reports Bob, Alice bans him, Bob can no longer write, Alice unbans him", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string; carol?: string } };
  test.skip(!tokens.carol, "a third account (carol) is needed");
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);
  const carol = await user(browser, "Carol", url, tokens.carol!, errors);

  // Alice: a part, project Robot, v1, shared publicly.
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
      if (!(await D.saveDoc(bride))) throw new Error("not saved");
      if (!(await M.createProject(`Robot ${Date.now()}`))) throw new Error("no project");
      if (!(await M.publishVersion(bride, "v1"))) throw new Error("v1 not published");
      if (!(await M.shareOnline("public"))) throw new Error("not shared");
      return { pid: (M.backend() as unknown as { id: string }).id, docId: M.linkOf(bride)!.doc.id };
    },
    { storeUrl },
  );

  // Bob and Carol join the public project.
  for (const p of [bob, carol]) {
    expect(await p.evaluate(async ({ storeUrl, pid }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).openOnline(pid, "join"), { storeUrl, pid })).toBe(true);
  }
  expect(await comment(bob, docId, "Achetez mes vis pas chères")).toBe(true);
  await pull(carol);

  // Carol: « ⋯ » on Bob in the members list › Signaler › Spam › Envoyer.
  await openSettings(carol);
  const bobRow = carol.getByTestId("prj-members").locator("li", { hasText: "Bob" });
  await bobRow.getByTestId("prj-more").locator("summary").click();
  await bobRow.getByTestId("prj-report-open").click();
  await expect(carol.getByTestId("prj-report-dialog")).toBeVisible();
  await carol.getByTestId("prj-report-reason-spam").check();
  await carol.getByTestId("prj-report-details").fill("Publicité dans les commentaires");
  await carol.getByTestId("prj-report-send").click();
  await expect(carol.locator(".statusbar")).toContainText("Signalement envoyé");
  // Her own name has no « Signaler »; Carol is not a manager: no « Bannir ».
  await expect(carol.getByTestId("prj-members").locator("li", { hasText: "Carol" }).getByTestId("prj-report-open")).toHaveCount(0);
  await expect(carol.getByTestId("prj-ban-open")).toHaveCount(0);
  // And Bob's comment, through the store (same request as the comment's menu).
  const commentId = await carol.evaluate(async ({ teamUrl, docId }) => {
    const T = (await import(/* @vite-ignore */ teamUrl)) as TeamStore;
    return Object.values(T.team()!.threads).flatMap((t) => t.comments).find((c) => c.node === docId && c.author === "Bob")!.id;
  }, { teamUrl, docId });
  const sent = await carol.evaluate(async ({ modUrl, commentId }) => ((await import(/* @vite-ignore */ modUrl)) as Mod).sendReport({ kind: "comment", key: commentId, label: "x", author: "Bob" }, "spam"), { modUrl, commentId });
  expect(sent.ok).toBe(true);

  // Alice: badge, two reports, ban Bob (confirmation) with his comments hidden.
  await pull(alice);
  await openSettings(alice);
  await expect(alice.getByTestId("prj-reports-badge")).toContainText("2");
  await expect(alice.getByTestId("prj-report")).toHaveCount(2);
  await expect(alice.getByTestId("prj-reports")).not.toContainText("Carol");
  await alice.getByTestId("prj-report").filter({ hasText: "Membre" }).getByTestId("prj-report-ban").click();
  await expect(alice.getByTestId("prj-ban-dialog")).toContainText("Bob");
  await expect(alice.getByTestId("prj-ban-confirm")).toBeDisabled();
  await alice.getByTestId("prj-ban-reason").fill("Spam");
  await alice.getByTestId("prj-ban-hide").check();
  await alice.getByTestId("prj-ban-confirm").click();
  await expect(alice.locator(".statusbar")).toContainText("Bob est banni du projet");
  await expect(alice.getByTestId("prj-bans").getByTestId("prj-ban")).toHaveAttribute("data-name", "Bob");
  await expect(alice.getByTestId("prj-members")).not.toContainText("Bob");

  // Bob: the message of the ban; no comment, no proposal.
  await pull(bob);
  await bob.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await expect(bob.getByTestId("prj-banned")).toContainText("Vous êtes banni de ce projet");
  await expect(bob.getByTestId("prj-banned")).toContainText("Spam");
  expect(await comment(bob, docId, "encore")).toBe(false);
  await expect(bob.locator(".statusbar")).toContainText("banni");
  const proposed = await bob.evaluate(async ({ storeUrl, docId }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).forkDocument(docId), { storeUrl, docId });
  expect(proposed).toBeNull();
  // Carol no longer reads Bob's hidden comment.
  await pull(carol);
  const seen = await carol.evaluate(async ({ teamUrl, commentId }) => {
    const T = (await import(/* @vite-ignore */ teamUrl)) as TeamStore;
    return Object.values(T.team()!.threads).flatMap((t) => t.comments).find((c) => c.id === commentId)!.text;
  }, { teamUrl, commentId });
  expect(seen).toBe("");

  // Alice unbans Bob; he joins again and comments.
  await alice.getByTestId("prj-unban").click();
  await expect(alice.locator(".statusbar")).toContainText("Bob peut de nouveau rejoindre le projet");
  expect(await bob.evaluate(async ({ storeUrl }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).joinCurrent(), { storeUrl })).toBe(true);
  await expect(bob.getByTestId("prj-banned")).toHaveCount(0);
  expect(await comment(bob, docId, "Pardon")).toBe(true);
  expect(errors).toEqual([]);
});
