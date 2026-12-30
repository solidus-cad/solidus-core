import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Change requests and automatic naming of a local project (OPFS folder, as project.spec.ts).
 *
 * Scenario: Alice (owner) creates the project and turns the naming on; a new part gets its number (P0001) and its
 * file is renamed from the template; Bob forks it, publishes on his fork and proposes it with a message; Bob sees
 * no Accept button and the engine refuses his accept; Alice accepts: a new version on main with two parents.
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

test("naming set by the owner, a contributor proposes and cannot accept, the owner accepts: a new version on main", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  const pane = page.locator(".prj-pane");
  await setUser(page, "Alice");

  // Empty project.
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await pane.getByLabel("Nom du projet").fill("Rover");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Rover » créé");

  // Alice turns the naming on, file renamed from the template.
  await pane.locator(".prj-settings > summary").click();
  await pane.getByTestId("prj-naming-enabled").check();
  await expect(pane.getByTestId("prj-naming-enabled")).toBeEnabled();
  await pane.locator(".prj-naming label.check", { hasText: "Renommer le fichier" }).locator("input").check();
  await expect.poll(async () => (JSON.parse(await readOpfs(page, ".cadycam/project.json")) as { settings: { naming?: { enabled: boolean; renameFile: boolean } } }).settings.naming).toMatchObject({ enabled: true, renameFile: true });
  await expect(pane.getByTestId("prj-naming-example")).toHaveText("ROVER-P0012-Bride");

  // A new part saved in the folder and added: number P0001, file renamed.
  const bride = await page.evaluate(async () => {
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
    return W.ws.activeId;
  });
  await pane.getByRole("button", { name: "Ajouter au projet" }).click();
  await expect(pane.getByTestId("prj-number")).toHaveText("P0001");
  type P = { settings: { naming: { renameFile: boolean } }; counters: Record<string, number>; documents: { id: string; path: string; number: { code: string } }[] };
  const read = async () => JSON.parse(await readOpfs(page, ".cadycam/project.json")) as P;
  await expect.poll(async () => (await read()).documents[0]!.path).toBe("ROVER-P0001-Bride.vpart");
  const project = await read();
  expect(project.counters).toEqual({ P: 1 });
  const docId = project.documents[0]!.id;

  await pane.getByLabel("Message de la version").fill("v1");
  await pane.getByRole("button", { name: "Publier une version" }).click();
  await expect(status).toContainText(/version [0-9a-f]{7} publiée sur main/);

  // Bob forks, changes the radius, publishes on his fork and proposes it.
  await setUser(page, "Bob");
  await pane.getByTestId("prj-propose-edit").click();
  await expect(status).toContainText("Votre copie de « Bride » est ouverte");
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => void (d.features[0]!.params.radius = "34"));
  });
  await pane.getByLabel("Message de la version").fill("plus large");
  await pane.getByRole("button", { name: "Publier une version" }).click();
  await expect(status).toContainText(/publiée sur fork\/bob\//);
  // « Send my change »: the window with the pictures before / after, a message, one click.
  await pane.getByTestId("prj-send-open").click();
  await page.getByTestId("prj-send-message").fill("Bride plus large pour le moteur");
  await page.getByTestId("prj-send-ok").click();
  await expect(page.getByTestId("prj-send")).toHaveCount(0);

  const requests = pane.getByTestId("prj-requests");
  const row = requests.getByTestId("prj-cr");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("en attente");
  await expect(row).toContainText("Bride plus large pour le moteur");
  await expect(row.getByTestId("prj-cr-diff")).toContainText("radius 30 → 34");
  // Bob cannot accept: no button, and the engine refuses.
  await expect(row.getByTestId("prj-cr-accept")).toHaveCount(0);
  const branch = await page.evaluate(
    async ({ url, docId }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const r = M.requests()[0]!;
      return { branch: r.branch, ok: await M.acceptRequest(docId, r.branch) };
    },
    { url: storeUrl, docId },
  );
  expect(branch.ok).toBe(false);
  await expect(status).toContainText("Réservé au propriétaire du projet, à un administrateur");

  // Alice accepts: new version on main with both parents; the request is accepted.
  await setUser(page, "Alice");
  await row.getByTestId("prj-cr-accept").click();
  await expect(status).toContainText("Modification acceptée");
  await expect(row).toContainText("acceptée");
  const refs = JSON.parse(await readOpfs(page, `.cadycam/refs/${docId}.json`)) as { branches: Record<string, { head: string; status: string }> };
  expect(refs.branches[branch.branch]!.status).toBe("merged");
  const merged = JSON.parse(await readOpfs(page, `.cadycam/versions/${docId}/${refs.branches.main!.head}.json`)) as { parents: string[]; branch: string; author: string };
  expect(merged).toMatchObject({ branch: "main", author: "Alice" });
  expect(merged.parents).toHaveLength(2);
  expect(merged.parents[1]).toBe(refs.branches[branch.branch]!.head);
  void bride;
  expect(errors).toEqual([]);
});
