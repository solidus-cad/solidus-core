import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Online project between two accounts, against a real server (wt-server-collab, Postgres with every migration):
 * COLLAB_TOKENS names the JSON file { url, tokens: { alice, bob } } written by that server; skipped without it.
 *
 * Scenario: Alice shares her project online and invites Bob; Bob accepts (his own folder, another browser context);
 * Bob takes the flange, Alice sees it reserved; Bob publishes a version of it, Alice pulls and sees it; Alice creates a
 * task on the flange, Bob sets it to 50 %, the graph of Alice shows it (with the task of Bob's take: 25 %, 2 tasks).
 */

const tokensFile = process.env.COLLAB_TOKENS;
const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
const teamUrl = `/@fs${path.resolve(process.cwd(), "src/ui/team-store.ts")}`;
type Store = typeof import("../src/ui/store.ts");
type TeamStore = typeof import("../src/ui/team-store.ts");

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
      const host = await import("/src/host.ts");
      host.setLibraryAccess({ url, accessToken: () => token });
    },
    { name, url, token },
  );
  return page;
}

test("online project: share, invite, accept, take, publish, pull, task progress in the graph", async ({ browser }) => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
  const errors: string[] = [];
  const alice = await user(browser, "Alice", url, tokens.alice, errors);
  const bob = await user(browser, "Bob", url, tokens.bob, errors);

  // Alice: a flange, a project, v1 published, shared online, Bob invited.
  const docId = await alice.evaluate(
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
      if (!M.isOnline()) throw new Error("not online");
      if (!(await M.addMember("bob@collab.test"))) throw new Error("not invited");
      return M.linkOf(bride)!.doc.id;
    },
    { storeUrl },
  );

  // Bob: the invitation (read again as the periodic check would), counted on the Project icon, told in the status bar
  // and listed at the top of the panel: accepted there, into his own folder.
  await bob.evaluate(async ({ storeUrl }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).refreshInvitations(), { storeUrl });
  await expect(bob.locator(".side-tabs .tab-badge")).toHaveText("1");
  await expect(bob.locator(".statusbar")).toContainText("Alice vous invite au projet « Robot »");
  await bob.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await bob.getByTestId("prj-invitations").getByRole("button", { name: "Accepter" }).click();
  await expect(bob.locator(".statusbar")).toContainText("Vous avez rejoint « Robot »");
  await expect(bob.locator(".side-tabs .tab-badge")).toHaveCount(0);
  // He takes the flange.
  const bobView = await bob.evaluate(
    async ({ storeUrl, teamUrl, docId }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const T = (await import(/* @vite-ignore */ teamUrl)) as TeamStore;
      if (M.project()?.name !== "Robot") throw new Error("not joined");
      if (!(await T.takeDoc(docId))) throw new Error("not taken");
      return { project: M.project()?.name, state: M.docStatus(docId).state, members: M.project()?.members.map((m) => m.name) };
    },
    { storeUrl, teamUrl, docId },
  );
  expect(bobView).toMatchObject({ project: "Robot", state: "reserved" });

  // Alice pulls: the flange is reserved by Bob.
  const aliceSees = await alice.evaluate(
    async ({ storeUrl, docId }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      await M.pull();
      const s = M.docStatus(docId);
      return { state: s.state, by: s.info?.reservation?.by };
    },
    { storeUrl, docId },
  );
  expect(aliceSees.state).toBe("reserved");

  // Bob edits his working copy of the flange and publishes v2.
  const v2 = await bob.evaluate(
    async ({ storeUrl, docId }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const D = await import("/src/docfiles/documents.ts");
      const S = await import("/src/store.ts");
      const doc = M.project()!.documents.find((d) => d.id === docId)!;
      const id = await D.openFile(M.fullPath(doc.path), { activate: true });
      if (!id) throw new Error("working copy not opened");
      S.commit((d) => {
        (d.features[0]!.params as Record<string, string>).radius = "35";
      });
      if (!(await D.saveDoc(id))) throw new Error("not saved");
      return (await M.publishVersion(id, "Ø70"))?.id ?? null;
    },
    { storeUrl, docId },
  );
  expect(v2).toBeTruthy();

  // Alice pulls and sees v2 at the head of main; she creates a task on the flange.
  const task = await alice.evaluate(
    async ({ storeUrl, teamUrl, docId, v2 }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const T = (await import(/* @vite-ignore */ teamUrl)) as TeamStore;
      await M.pull();
      if (M.headVersion(docId)?.id !== v2) throw new Error(`head ${M.headVersion(docId)?.id} instead of ${v2}`);
      if (M.headVersion(docId)?.message !== "Ø70") throw new Error("message");
      return T.createTask({ title: "Perçages", node: docId });
    },
    { storeUrl, teamUrl, docId, v2 },
  );
  expect(task).toBeTruthy();

  // Bob pulls, sets the task to 50 %.
  await bob.evaluate(
    async ({ storeUrl, teamUrl, task }) => {
      const M = (await import(/* @vite-ignore */ storeUrl)) as Store;
      const T = (await import(/* @vite-ignore */ teamUrl)) as TeamStore;
      await M.pull();
      if (!T.tasks().some((t) => t.id === task)) throw new Error("task not pulled");
      if (!(await T.updateTask(task!, { progress: 50 }))) throw new Error("progress not set");
    },
    { storeUrl, teamUrl, task },
  );

  // Alice pulls; the graph shows 50 % on the flange.
  await alice.evaluate(async ({ storeUrl }) => ((await import(/* @vite-ignore */ storeUrl)) as Store).pull(), { storeUrl });
  await alice.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await alice.locator(".prj-pane").getByRole("button", { name: "Graphe du projet" }).click();
  const dialog = alice.getByRole("dialog", { name: "Graphe du projet" });
  const node = dialog.locator('.prj-node[data-name="Bride"]');
  // Two open tasks on the flange: Bob's (taken, 0 %) and Alice's at 50 % → (0 + 50) / 2.
  await expect(node.getByTestId("prj-graph-progress")).toHaveAttribute("data-value", "25");
  await expect(node.getByTestId("prj-graph-tasks")).toContainText("2");
  await alice.screenshot({ path: "test-results/collab-online-graph.png" });
  expect(errors).toEqual([]);
});
