import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Two proposals on the same part (local project, OPFS folder): Bob adds a feature, Carol another one, Dan votes for
 * Carol's. Alice accepts Bob's; Carol's then shows that the official version moved, and « Fusionner et accepter »
 * merges the official version into it, then accepts it: the official version has both features, Dan's vote is kept
 * and marked as cast on an earlier version.
 */

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function start(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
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
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(name, { recursive: true });
  });
}

const setUser = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const P = await import("/src/profile.ts");
    await P.setUserName(name);
  }, name);

const readOpfs = (page: Page, p: string) =>
  page.evaluate(async (p) => {
    let d = await navigator.storage.getDirectory();
    const segs = p.split("/");
    for (const s of segs.slice(0, -1)) d = await d.getDirectoryHandle(s);
    return (await (await d.getFileHandle(segs.at(-1)!)).getFile()).text();
  }, p);

/** Personal copy of the current user, a feature added to it, then sent as a change request. */
const propose = (page: Page, docId: string, feature: { id: string; name: string; z: string } | { radius: string }, message: string) =>
  page.evaluate(
    async ({ url, docId, feature, message }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const S = await import("/src/store.ts");
      const got = await M.withMessages(() => M.forkDocument(docId, message));
      const id = got.value;
      if (!id) throw new Error(`no copy: ${JSON.stringify({ ...got, doc: M.project()?.documents, refs: M.refsOf(docId) })}`);
      S.commit((d) => {
        if ("radius" in feature) d.features[0]!.params.radius = feature.radius;
        else d.features.push({ id: feature.id, type: "cylinder", name: feature.name, params: { op: "add", x: "0", y: "0", z: feature.z, radius: "10", height: "5", axis: "z" } });
        d.rollback = d.features.length;
      });
      const branch = M.linkOf(id)?.branch;
      if (!branch || !(await M.sendEdit(docId, branch, message, { before: null, after: null }))) throw new Error("not sent");
      return branch;
    },
    { url: storeUrl, docId, feature, message },
  );

/** Project « Rover » with the part « Bride » (one cylinder f1, radius 30) published on main by the current user. */
async function newProject(page: Page): Promise<string> {
  const status = page.locator(".statusbar");
  const pane = page.locator(".prj-pane");
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await pane.getByLabel("Nom du projet").fill("Rover");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Rover » créé");

  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    W.newPart();
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    if (!(await D.saveDoc(W.ws.activeId))) throw new Error("not saved");
  });
  await pane.getByRole("button", { name: "Ajouter au projet" }).click();
  type P = { documents: { id: string; path: string }[] };
  await expect.poll(async () => (JSON.parse(await readOpfs(page, ".cadycam/project.json")) as P).documents.length).toBe(1);
  const docId = (JSON.parse(await readOpfs(page, ".cadycam/project.json")) as P).documents[0]!.id;
  await pane.getByLabel("Message de la version").fill("v1");
  await pane.getByRole("button", { name: "Publier une version" }).click();
  await expect(status).toContainText(/version [0-9a-f]{7} publiée sur main/);
  return docId;
}

test("two proposals on one part: A accepted, B merged with the official version then accepted; both features kept, votes kept and marked", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  const pane = page.locator(".prj-pane");
  await setUser(page, "Alice");

  const docId = await newProject(page);

  await setUser(page, "Bob");
  const bBranch = await propose(page, docId, { id: "fa", name: "Bossage A", z: "10" }, "Bossage A");
  await setUser(page, "Carol");
  const cBranch = await propose(page, docId, { id: "fb", name: "Bossage B", z: "-5" }, "Bossage B");
  await setUser(page, "Dan");
  const voted = await page.evaluate(
    async ({ url, branch }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      return M.voteRequest(M.requests().find((r) => r.branch === branch)!, "up", "bien vu");
    },
    { url: storeUrl, branch: cBranch },
  );
  expect(voted).toBe(true);

  // Alice accepts Bob's proposal: the official version moves.
  await setUser(page, "Alice");
  const requests = pane.getByTestId("prj-requests");
  const rowA = requests.getByTestId("prj-cr").filter({ hasText: "Copie de Bob" });
  const rowB = requests.getByTestId("prj-cr").filter({ hasText: "Copie de Carol" });
  await rowA.getByTestId("prj-cr-accept").click();
  await expect(status).toContainText("Modification acceptée");
  await expect(rowA).toContainText("acceptée");

  // Carol's proposal: main moved; no plain « Accept », « Merge and accept » and the last resort instead.
  await expect(rowB.getByTestId("prj-cr-main-moved")).toBeVisible();
  await expect(rowB.getByTestId("prj-cr-accept")).toHaveCount(0);
  await expect(rowB.getByTestId("prj-cr-accept-anyway")).toBeVisible();
  await expect(rowB.getByTestId("prj-cr-update")).toBeVisible();
  await expect(rowB.getByTestId("prj-vote-earlier")).toHaveCount(0);
  await rowB.getByTestId("prj-cr-merge-accept").click();
  await expect(rowB).toContainText("acceptée");
  await expect(page.getByTestId("prj-update-dialog")).toHaveCount(0);

  // The official version has both features; Carol's branch got the update version (parents: its head, main).
  const refs = JSON.parse(await readOpfs(page, `.cadycam/refs/${docId}.json`)) as { branches: Record<string, { head: string; status: string; proposal?: { votes?: Record<string, { vote: string; head?: string }> } }> };
  expect(refs.branches[bBranch]!.status).toBe("merged");
  expect(refs.branches[cBranch]!.status).toBe("merged");
  const features = await page.evaluate(
    async ({ url, head }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const c = await M.contentOf(head);
      return ((c?.files["document.json"] as { features: { id: string }[] }).features ?? []).map((f) => f.id);
    },
    { url: storeUrl, head: refs.branches.main!.head },
  );
  expect(features).toEqual(["f1", "fa", "fb"]);
  const update = JSON.parse(await readOpfs(page, `.cadycam/versions/${docId}/${refs.branches[cBranch]!.head}.json`)) as { parents: string[]; branch: string; author: string };
  expect(update).toMatchObject({ branch: cBranch, author: "Alice" });
  expect(update.parents).toHaveLength(2);

  // Dan's vote kept, marked as cast on an earlier version.
  expect(refs.branches[cBranch]!.proposal!.votes!.Dan!.vote).toBe("up");
  await expect(rowB.getByTestId("prj-voters")).toContainText("Dan");
  await expect(rowB.getByTestId("prj-vote-earlier")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("the same feature changed by two proposals: the dialog lists the conflict, the choice of the proposal is published", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  const pane = page.locator(".prj-pane");
  await setUser(page, "Alice");
  const docId = await newProject(page);
  await setUser(page, "Bob");
  await propose(page, docId, { radius: "34" }, "Rayon 34");
  await setUser(page, "Carol");
  const cBranch = await propose(page, docId, { radius: "40" }, "Rayon 40");
  await setUser(page, "Alice");
  const requests = pane.getByTestId("prj-requests");
  await requests.getByTestId("prj-cr").filter({ hasText: "Copie de Bob" }).getByTestId("prj-cr-accept").click();
  await expect(status).toContainText("Modification acceptée");
  const rowB = requests.getByTestId("prj-cr").filter({ hasText: "Copie de Carol" });
  await rowB.getByTestId("prj-cr-merge-accept").click();
  const dialog = page.getByTestId("prj-update-dialog");
  await expect(dialog).toBeVisible();
  const conflict = dialog.getByTestId("prj-update-conflict");
  await expect(conflict).toHaveCount(1);
  await expect(conflict).toContainText("Fonction « Bride » — modifié des deux côtés");
  // Nothing published while a choice is missing; cancel leaves the request as it was.
  await expect(dialog.getByTestId("prj-update-apply")).toBeDisabled();
  await dialog.getByTestId("prj-update-cancel").click();
  await expect(dialog).toHaveCount(0);
  await expect(rowB).toContainText("en attente");
  await rowB.getByTestId("prj-cr-merge-accept").click();
  await dialog.getByTestId("prj-update-theirs").check();
  await dialog.getByTestId("prj-update-apply").click();
  await expect(rowB).toContainText("acceptée");
  const refs = JSON.parse(await readOpfs(page, `.cadycam/refs/${docId}.json`)) as { branches: Record<string, { head: string; status: string }> };
  expect(refs.branches[cBranch]!.status).toBe("merged");
  const radius = await page.evaluate(
    async ({ url, head }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const c = await M.contentOf(head);
      return (c?.files["document.json"] as { features: { params: { radius: string } }[] }).features[0]!.params.radius;
    },
    { url: storeUrl, head: refs.branches.main!.head },
  );
  expect(radius).toBe("40");
  expect(errors).toEqual([]);
});
