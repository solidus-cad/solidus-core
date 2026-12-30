import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Simple path (lot 5) between three accounts, against a real server (wt-server-collab, Postgres with every migration):
 * COLLAB_TOKENS names the JSON file { url, tokens: { alice, bob, carol } } of that server; skipped without it or without
 * carol.
 *
 * Alice shares « Robot » (rule: majority vote) and invites Bob and Carol, who join without choosing a folder. Bob opens
 * the flange: « Propose a change » at the top of the document, his copy opens alone; he changes it and « Send my
 * change » with the pictures before / after. Carol and Alice vote 👍 (Bob cannot vote on his own change); the vote is
 * in favour, Alice accepts: her flange and Bob's are up to date. Screenshots of the key screens: SHOTS (folder).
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

/** Radius of the flange: in the open tab of `rel` (null if not open) and in its file. */
const radii = (page: Page, rel: string) =>
  page.evaluate(
    async ({ storeUrl, rel }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const D = await import("/src/docfiles/documents.ts");
      const F = await import("/src/docfiles/fs.ts");
      const W = await import("/src/workspace.ts");
      const p = M.fullPath(rel);
      const id = F.docAtPath(p);
      const r = (d: { features: { params: Record<string, unknown> }[] } | undefined) => (d ? String(d.features[0]!.params.radius) : null);
      return { tab: id && W.ws.entries.some((e) => e.id === id && !e.background) ? r(W.partDoc(id) as never) : null, file: r(D.readPartArchive(await F.docFs.read(p)).doc as never) };
    },
    { storeUrl, rel },
  );

const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `lot5-${name}.png`) });
};
const pull = (page: Page) => page.evaluate(async ({ storeUrl }) => void (await ((await import(/* @vite-ignore */ storeUrl)) as Store).pull()), { storeUrl });

test("propose a change and vote: Bob proposes from the document, Carol and Alice vote, Alice accepts, both flanges up to date", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string; carol?: string } };
  test.skip(!tokens.carol, "a third account (carol) is needed");
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);
  const carol = await user(browser, "Carol", url, tokens.carol!, errors);

  // Alice: Bride R30, project Robot, v1, shared, majority vote, Bob and Carol invited.
  const { docId, rel, pid } = await alice.evaluate(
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
      if (!(await M.createProject("Robot"))) throw new Error("no project");
      if (!(await M.publishVersion(bride, "v1"))) throw new Error("v1 not published");
      if (!(await M.shareOnline("private"))) throw new Error("not shared");
      if (!(await M.run({ type: "settings", patch: { decision: "vote" } }))) throw new Error("rule not set");
      if (!(await M.addMember("bob@collab.test"))) throw new Error("bob not invited");
      if (!(await M.addMember("carol@collab.test"))) throw new Error("carol not invited");
      const l = M.linkOf(bride)!;
      return { docId: l.doc.id, rel: l.doc.path, pid: (M.backend() as unknown as { id: string }).id };
    },
    { storeUrl },
  );

  // Bob and Carol accept from the panel: no folder to choose (default projects folder).
  for (const p of [bob, carol]) {
    const inv = await p.evaluate(
      async ({ storeUrl, pid }) => {
        const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
        await M.refreshInvitations();
        return M.invitations().find((i) => i.projectId === pid)?.id ?? null;
      },
      { storeUrl, pid },
    );
    expect(inv).toBeTruthy();
    await p.getByRole("tab", { name: "Projet", exact: true }).last().click();
    await p.locator(`[data-invitation="${inv}"]`).getByRole("button", { name: "Accepter" }).click();
    await expect(p.locator(".statusbar")).toContainText("Vous avez rejoint « Robot »");
    expect(await p.evaluate(async ({ storeUrl }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).backend()?.root, { storeUrl })).toBe("Projets/Robot");
  }

  // Bob: the flange (opened after joining) shows « Propose a change » at the top; one click opens his copy alone.
  await expect(bob.getByTestId("prj-edit-banner")).toHaveAttribute("data-kind", "main");
  await expect(bob.getByTestId("prj-rule")).toContainText("vote à la majorité");
  await shot(bob, "1-proposer");
  await bob.getByTestId("prj-edit-banner").getByRole("button", { name: "Proposer une modification" }).click();
  await expect(bob.getByTestId("prj-edit-banner")).toHaveAttribute("data-kind", "copy");
  await expect(bob.locator(".statusbar")).toContainText("Votre copie de « Bride » est ouverte");
  await expect(bob.getByTestId("prj-branch")).toHaveText("Ma copie de travail");
  const tabs = await bob.evaluate(async () => (await import("/src/workspace.ts")).ws.entries.filter((e) => !e.background).map((e) => e.name));
  expect(tabs.filter((n) => n.startsWith("Bride"))).toHaveLength(1);
  await bob.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      (d.features[0]!.params as Record<string, string>).radius = "40";
    });
  });
  // « Send my change »: pictures before / after, a message, one click (saved, published, proposed).
  await bob.getByTestId("prj-edit-banner").getByRole("button", { name: "Envoyer ma modification" }).click();
  await expect(bob.getByTestId("prj-send")).toBeVisible();
  await expect(bob.getByTestId("prj-pic-before")).toBeVisible();
  await expect(bob.getByTestId("prj-send").getByTestId("prj-cr-diff")).toContainText("Bride (radius 30 → 40)");
  await expect(bob.getByTestId("prj-send-ok")).toBeDisabled();
  await bob.getByTestId("prj-send-message").fill("Rayon 40 pour le roulement");
  await shot(bob, "2-envoyer");
  await bob.getByTestId("prj-send-ok").click();
  await expect(bob.getByTestId("prj-send")).toHaveCount(0);
  await expect(bob.locator(".statusbar")).toContainText("Proposition envoyée pour « Bride »");
  await expect(bob.getByTestId("prj-edit-banner")).toHaveAttribute("data-kind", "sent");
  // Bob cannot vote on his own change.
  await expect(bob.getByTestId("prj-vote-up")).toBeDisabled();

  // Carol: the request with its pictures and the readable change; 👍 with a word.
  await pull(carol);
  const req = carol.getByTestId("prj-cr").first();
  await expect(req).toContainText("Copie de Bob");
  await expect(req).toContainText("Rayon 40 pour le roulement");
  await expect(req.getByTestId("prj-pic-after")).toBeVisible();
  await expect(req.getByTestId("prj-cr-diff")).toContainText("radius 30 → 40");
  await req.getByLabel("Un mot avec votre vote (facultatif)").fill("Bonne idée");
  await req.getByTestId("prj-vote-up").click();
  await expect(carol.locator(".statusbar")).toContainText("Vote « pour » enregistré sur « Bride »");
  await expect(req.getByTestId("prj-vote-progress")).toHaveText("1 👍 sur 2 nécessaires");
  await shot(carol, "3-voter");

  // Alice: Carol's vote arrives; her own 👍 reaches the threshold, Accept is offered, she accepts.
  await alice.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await pull(alice);
  const areq = alice.getByTestId("prj-cr").first();
  await expect(areq.getByTestId("prj-voters")).toContainText("Carol");
  await expect(areq.getByTestId("prj-voters")).toContainText("Bonne idée");
  await areq.getByTestId("prj-vote-up").click();
  await expect(alice.locator(".statusbar")).toContainText("Le seuil est atteint");
  await expect(areq.getByTestId("prj-cr-ready")).toContainText("Le vote est favorable (2/2)");
  await shot(alice, "4-decision");
  await areq.getByTestId("prj-cr-accept").click();
  await expect(alice.locator(".statusbar")).toContainText("Modification acceptée : « Bride »");
  await expect.poll(() => radii(alice, rel)).toEqual({ tab: "40", file: "40" });

  // Bob synchronises: the official flange in his folder is the accepted one; his banner offers a new change.
  await pull(bob);
  await expect.poll(() => radii(bob, rel).then((r) => r.file)).toBe("40");
  await bob.evaluate(
    async ({ storeUrl, docId }) => {
      await ((await import(/* @vite-ignore */ storeUrl)) as Store).openProjectDoc(docId);
    },
    { storeUrl, docId },
  );
  await expect.poll(() => radii(bob, rel)).toEqual({ tab: "40", file: "40" });
  await expect(bob.getByTestId("prj-edit-banner")).toHaveAttribute("data-kind", "main");
  await shot(bob, "5-a-jour");
  expect(errors).toEqual([]);
});
