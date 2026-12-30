import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Projects in a browser without File System Access (Firefox): the project lives in the browser's own storage (origin
 * private file system, `cadycam/projects/<project>`), with real writes (no download) kept across reloads. Run with
 * PROJECT_E2E_FIREFOX=1 --project firefox; the online part needs COLLAB_TOKENS (see collab-online.spec.ts).
 *
 * Scenario: Alice creates a project, adds Bride (the list picker of the storage), publishes v1; after F5 the project
 * is open again; Ctrl+S writes the file in the storage. Online: she shares it and invites Bob (another Firefox
 * context), who accepts, opens Bride (R30), then receives Alice's v2 (R35) by « Synchroniser ».
 */

const tokensFile = process.env.COLLAB_TOKENS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

/**
 * Application ready: « Prêt ». The splash screen is taken away by hand: headless Firefox of the test container has no
 * WebGL, the 3D view and the splash's mechanism cannot start there (the files and the project do not need them).
 */
async function ready(page: Page): Promise<void> {
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await page.evaluate(() => document.getElementById("splash")?.remove());
}

async function user(browser: Browser, name: string, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 } })).newPage();
  // No WebGL in the headless Firefox of the container (see `ready`): that error only.
  page.on("pageerror", (e) => !/WebGL/.test(e.message) && errors.push(`${name}: ${e.message}`));
  page.on("download", (d) => errors.push(`${name}: unexpected download ${d.suggestedFilename()}`));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("e2e.started")) {
      localStorage.clear();
      sessionStorage.setItem("e2e.started", "1");
    }
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await ready(page);
  // The real browser: no folder picker at all.
  expect(await page.evaluate(() => "showDirectoryPicker" in window)).toBe(false);
  await page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    for await (const n of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(n, { recursive: true });
    await (await import("/src/profile.ts")).setUserName(name);
  }, name);
  return page;
}

const signIn = (page: Page, url: string, token: string) =>
  page.evaluate(({ url, token }) => import("/src/host.ts").then((h) => h.setLibraryAccess({ url, accessToken: () => token })), { url, token });

/** Radius of Bride in its file of the storage and in its open tab (null if not open). */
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

test("project in the browser's storage: create, add, publish, reopen after F5, Ctrl+S, online share and sync", async ({ browser }) => {
  const errors: string[] = [];
  const alice = await user(browser, "Alice", errors);
  const status = alice.locator(".statusbar");

  // Bride R30, project Robot (in the storage), Bride added: the list picker proposes the project folder.
  await alice.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
  });
  await fakeAccount(alice); // creating a project needs an account
  expect(await alice.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).createProject("Robot"), storeUrl)).toBe(true);
  const added = alice.evaluate(async (u) => {
    const M = (await import(/* @vite-ignore */ u)) as Store;
    const W = await import("/src/workspace.ts");
    const doc = await M.addDocument(W.ws.activeId);
    return doc?.path ?? null;
  }, storeUrl);
  const dialog = alice.locator(".dialog[role=dialog]");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("input")).toHaveValue(/^projects\/Robot-[^/]+\/Bride\.vpart$/);
  await expect(dialog).not.toContainText("téléchargé");
  await dialog.locator(".btn.primary").click();
  const rel = await added;
  expect(rel).toBe("Bride.vpart");
  expect(await alice.evaluate(async (u) => {
    const M = (await import(/* @vite-ignore */ u)) as Store;
    const W = await import("/src/workspace.ts");
    return !!(await M.publishVersion(W.ws.activeId, "v1"));
  }, storeUrl)).toBe(true);
  expect((await radii(alice, rel!)).file).toBe("30");
  const root = await alice.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).backend()!.root, storeUrl);
  expect(root).toMatch(/^projects\/Robot-/);

  // F5: the project (in the storage) is open again without any question.
  await alice.reload();
  await ready(alice);
  await expect.poll(() => alice.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).project()?.name ?? null, storeUrl), { timeout: 20_000 }).toBe("Robot");
  // Bride reopened from the project, R31, Ctrl+S: written in the storage (no download).
  await alice.evaluate(async ({ u, rel }) => {
    const M = (await import(/* @vite-ignore */ u)) as Store;
    const S = await import("/src/store.ts");
    const doc = M.project()!.documents.find((d) => d.path === rel)!;
    if (!(await M.openProjectDoc(doc.id))) throw new Error("not opened");
    S.commit((d) => void (d.features[0]!.params.radius = "31"));
  }, { u: storeUrl, rel: rel! });
  await alice.locator(".statusbar").click();
  await alice.keyboard.press("Control+s");
  await expect(status).toContainText("Enregistré");
  expect(await radii(alice, rel!)).toEqual({ tab: "31", file: "31" });

  // Closed, then « Open project »: the projects kept in this browser are listed.
  await alice.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).closeProject(), storeUrl);
  const reopened = alice.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).openProject(), storeUrl);
  await expect(dialog).toBeVisible();
  await dialog.locator(".tree-row", { hasText: root! }).click();
  await dialog.locator(".btn.primary").click();
  expect(await reopened).toBe(true);
  expect(await alice.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).project()?.name, storeUrl)).toBe("Robot");

  if (tokensFile) {
    const { url, tokens } = JSON.parse(readFileSync(tokensFile, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
    await signIn(alice, url, tokens.alice);
    const docId = await alice.evaluate(async (u) => {
      const M = (await import(/* @vite-ignore */ u)) as Store;
      const W = await import("/src/workspace.ts");
      if (!(await M.publishVersion(W.ws.activeId, "v2"))) throw new Error("v2 not published");
      if (!(await M.shareOnline("private"))) throw new Error("not shared");
      if (!(await M.addMember("bob@collab.test"))) throw new Error("not invited");
      return M.linkOf(W.ws.activeId)!.doc.id;
    }, storeUrl);

    const bob = await user(browser, "Bob", errors);
    await signIn(bob, url, tokens.bob);
    // The invitation is announced on the Project icon.
    await expect(bob.locator(".side-tabs .tab-badge")).toHaveText("1", { timeout: 20_000 });
    await bob.evaluate(async ({ u, docId }) => {
      const M = (await import(/* @vite-ignore */ u)) as Store;
      const inv = await M.receivedInvitations();
      if (!(await M.acceptAndOpen(inv[0]!))) throw new Error("not accepted");
      if (!(await M.openProjectDoc(docId))) throw new Error("not opened");
    }, { u: storeUrl, docId });
    expect(await bob.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).backend()!.root, storeUrl)).toMatch(/^projects\//);
    expect(await radii(bob, rel!)).toEqual({ tab: "31", file: "31" });

    // Alice publishes R35; Bob synchronises: file and tab follow.
    await alice.evaluate(async (u) => {
      const M = (await import(/* @vite-ignore */ u)) as Store;
      const S = await import("/src/store.ts");
      const W = await import("/src/workspace.ts");
      S.commit((d) => void (d.features[0]!.params.radius = "35"));
      if (!(await M.publishVersion(W.ws.activeId, "v3"))) throw new Error("v3 not published");
    }, storeUrl);
    expect(await bob.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).pull({ manual: true }), storeUrl)).toBe(true);
    expect(await radii(bob, rel!)).toEqual({ tab: "35", file: "35" });

    // F5 at Bob's: the online project in the storage is open again once the account is there.
    await bob.reload();
    await expect(bob.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
    await signIn(bob, url, tokens.bob);
    await expect.poll(() => bob.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as Store).isOnline(), storeUrl), { timeout: 20_000 }).toBe(true);
  }
  expect(errors).toEqual([]);
});
