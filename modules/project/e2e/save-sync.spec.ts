import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Saving and synchronising an online project between two accounts (real server, see collab-online.spec.ts; skipped
 * without COLLAB_TOKENS).
 *
 * Scenario: Alice shares Bride (R30) and invites Bob; Bob joins, makes his copy, changes it (R40) and sends it
 * (« Proposer » publishes his saved changes first). Alice has Bride open, unmodified: she accepts, her tab shows R40,
 * and Ctrl+S keeps R40 on disk. Bob synchronises: his file of Bride and his open tab show R40. Bob then edits an old
 * tab (opened before a newer version) and publishes: refused (« stale »), nothing overwritten on the server; his
 * version is kept as a proposal instead. A proposal without any change is refused with a message.
 */

const tokensFile = process.env.COLLAB_TOKENS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function user(browser: Browser, name: string, url: string, token: string, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 } })).newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("e2e.started")) {
      localStorage.clear();
      sessionStorage.setItem("e2e.started", "1");
    }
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
      return { tab: id && W.ws.entries.some((e) => e.id === id) ? r(W.partDoc(id) as never) : null, file: r(D.readPartArchive(await F.docFs.read(p)).doc as never) };
    },
    { storeUrl, rel },
  );

test("online project: accepted change reloaded and kept, other member updated, stale publish refused", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);

  // Alice: Bride R30, project, v1, shared, Bob invited.
  const { docId, rel } = await alice.evaluate(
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
      if (!(await M.addMember("bob@collab.test"))) throw new Error("not invited");
      const l = M.linkOf(bride)!;
      return { docId: l.doc.id, rel: l.doc.path };
    },
    { storeUrl },
  );

  // Bob joins; he opens Bride (main) and keeps it open; he makes his copy, R40, and sends it without publishing first.
  const sent = await bob.evaluate(
    async ({ storeUrl, docId }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const S = await import("/src/store.ts");
      const D = await import("/src/docfiles/documents.ts");
      const W = await import("/src/workspace.ts");
      const inv = await M.receivedInvitations();
      if (!(await M.acceptAndOpen(inv[0]!))) throw new Error("not accepted");
      const main = await M.openProjectDoc(docId);
      if (!main) throw new Error("main not opened");
      const fork = await M.forkDocument(docId, "rayon");
      if (!fork) throw new Error("no fork");
      const branch = M.linkOf(fork)!.branch!;
      // Nothing changed yet: refused with a message.
      const empty = await M.proposeBranch(docId, branch, "rien");
      W.activate(fork);
      S.commit((d) => {
        (d.features[0]!.params as Record<string, string>).radius = "40";
      });
      if (!(await D.saveDoc(fork))) throw new Error("fork not saved");
      const ok = await M.proposeBranch(docId, branch, "Rayon 40");
      return { empty, ok, branch, main, status: document.querySelector(".statusbar")?.textContent ?? "" };
    },
    { storeUrl, docId },
  );
  expect(sent.empty).toBe(false);
  expect(sent.ok).toBe(true);

  // Alice, Bride open and unmodified: she accepts; her tab and her file show R40, Ctrl+S keeps R40.
  const accepted = await alice.evaluate(
    async ({ storeUrl, docId, branch }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      await M.pull();
      const r = M.requests().find((x) => x.docId === docId && x.branch === branch);
      if (!r) throw new Error(`no request: ${JSON.stringify(M.requests())}`);
      return M.acceptRequest(docId, branch);
    },
    { storeUrl, docId, branch: sent.branch },
  );
  expect(accepted).toBe(true);
  await expect.poll(() => radii(alice, rel)).toEqual({ tab: "40", file: "40" });
  await alice.evaluate(async () => {
    const D = await import("/src/docfiles/documents.ts");
    const W = await import("/src/workspace.ts");
    await D.saveDoc(W.ws.activeId);
  });
  expect(await radii(alice, rel)).toEqual({ tab: "40", file: "40" });
  // Alice publishes nothing new: the head stays the accepted version.
  const aliceHead = await alice.evaluate(async ({ storeUrl, docId }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).headVersion(docId)?.id, { storeUrl, docId });

  // Bob synchronises: his file and his open tab of Bride follow.
  await bob.evaluate(async ({ storeUrl }) => void (await ((await import(/* @vite-ignore */ storeUrl)) as Store).pull()), { storeUrl });
  await expect.poll(() => radii(bob, rel)).toEqual({ tab: "40", file: "40" });

  // Alice publishes R45 on main; Bob, who changed his tab meanwhile (R50, not saved), cannot publish over it.
  await alice.evaluate(
    async ({ storeUrl }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const S = await import("/src/store.ts");
      const W = await import("/src/workspace.ts");
      S.commit((d) => {
        (d.features[0]!.params as Record<string, string>).radius = "45";
      });
      if (!(await M.publishVersion(W.ws.activeId, "R45"))) throw new Error("R45 not published");
    },
    { storeUrl },
  );
  const stale = await bob.evaluate(
    async ({ storeUrl, main }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const S = await import("/src/store.ts");
      const W = await import("/src/workspace.ts");
      W.activate(main);
      S.commit((d) => {
        (d.features[0]!.params as Record<string, string>).radius = "50";
      });
      // The pull keeps the unsaved changes of Bob: his tab is out of date.
      await M.pull();
      const outdated = M.outdatedOf(main);
      // Publish: refused, Bob chooses to keep his version as a proposal.
      M.setStaleChoice(async () => "propose");
      const v = await M.publishVersion(main, "R50");
      return { outdated: !!outdated, published: !!v, status: document.querySelector(".statusbar")?.textContent ?? "" };
    },
    { storeUrl, main: sent.main },
  );
  expect(stale.outdated).toBe(true);
  expect(stale.published).toBe(false);
  // The head of main on the server is still Alice's R45; Bob's R50 is a proposal; his main tab is back to R45.
  const after = await alice.evaluate(
    async ({ storeUrl, docId }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      await M.pull();
      return { head: M.headVersion(docId)?.message, requests: M.requests().filter((r) => r.state === "pending").map((r) => r.branch) };
    },
    { storeUrl, docId },
  );
  expect(after.head).toBe("R45");
  expect(after.requests.length).toBe(1);
  await expect.poll(() => radii(bob, rel)).toEqual({ tab: "45", file: "45" });
  expect(aliceHead).toBeTruthy();

  // After F5, Bob's online project is opened again.
  await bob.reload();
  await expect(bob.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await bob.evaluate(({ url, token }) => import("/src/host.ts").then((h) => h.setLibraryAccess({ url, accessToken: () => token })), { url, token: tokens.bob });
  await expect.poll(() => bob.evaluate(async ({ storeUrl }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).project()?.name ?? null, { storeUrl }), { timeout: 20_000 }).toBe("Robot");
  expect(errors).toEqual([]);
});
