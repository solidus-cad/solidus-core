import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Saving in a local project (OPFS folder, as project.spec.ts), driven from the interface.
 *
 * 1. Bob's copy: « Propose » without any change is refused with a message; after a change (not even saved) it saves,
 *    publishes and proposes. Alice has Bride open with changes of her own: accepting keeps them, the panel shows
 *    « New version available »; « Reload the latest version » (confirmed) brings the accepted radius. A read-only copy
 *    of a version: Ctrl+S offers « Save a copy », which saves an editable file. A cancelled save picker says so.
 * 2. After F5, when the browser must authorise the folder again, the panel offers « Resume the project ».
 */

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function start(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("e2e.started")) {
      localStorage.clear();
      sessionStorage.setItem("e2e.started", "1");
    }
    localStorage.setItem("cad.lang", "fr");
    const w = window as unknown as Record<string, unknown>;
    // Permission of the folder: « prompt » while the test says so (`e2e.deny`), as after F5 in a real browser.
    const proto = FileSystemHandle.prototype as unknown as Record<string, unknown>;
    proto.queryPermission = async () => (sessionStorage.getItem("e2e.deny") ? "prompt" : "granted");
    proto.requestPermission = async () => (sessionStorage.removeItem("e2e.deny"), "granted");
    w.showDirectoryPicker = async () => navigator.storage.getDirectory();
    w.showSaveFilePicker = async (o: { suggestedName?: string }) => {
      if (sessionStorage.getItem("e2e.cancelSave")) throw new DOMException("cancelled", "AbortError");
      return (await navigator.storage.getDirectory()).getFileHandle(o.suggestedName ?? "doc", { create: true });
    };
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
}

async function clearOpfs(page: Page) {
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(name, { recursive: true });
  });
}

const setUser = (page: Page, name: string) => page.evaluate(async (name) => (await import("/src/profile.ts")).setUserName(name), name);

/** Radius in the tab `id` and in its file. */
const radii = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const D = await import("/src/docfiles/documents.ts");
    const F = await import("/src/docfiles/fs.ts");
    const W = await import("/src/workspace.ts");
    const r = (d: unknown) => String((d as { features: { params: Record<string, unknown> }[] }).features[0]!.params.radius);
    return { tab: r(W.partDoc(id)), file: r(D.readPartArchive(await F.docFs.read(F.docFile(id)!)).doc) };
  }, id);

test("local project: empty proposal refused, accept keeps changes then reload, locked copy saved as a copy, cancelled save told", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  await clearOpfs(page);
  const status = page.locator(".statusbar");
  const pane = page.locator(".prj-pane");
  await setUser(page, "Alice");

  let bride = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    if (!(await D.saveDoc(W.ws.activeId))) throw new Error("not saved");
    return W.ws.activeId;
  });
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await pane.getByLabel("Nom du projet").fill("Rover");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Rover » créé");
  await pane.getByLabel("Message de la version").fill("v1");
  await pane.getByRole("button", { name: "Publier une version" }).click();
  await expect(status).toContainText(/version [0-9a-f]{7} publiée sur main/);
  const v1 = await page.evaluate(async ({ url, bride }) => ((await import(/* @vite-ignore */ url)) as Store).headVersion(((await import(/* @vite-ignore */ url)) as Store).linkOf(bride)!.doc.id)!.id, { url: storeUrl, bride });

  // Bob's copy: nothing changed → refused with a message.
  await setUser(page, "Bob");
  await pane.getByTestId("prj-propose-edit").click();
  await expect(status).toContainText("Votre copie de « Bride » est ouverte");
  await pane.getByTestId("prj-send-open").click();
  await expect(page.getByTestId("prj-send")).toContainText("Aucun changement pour l'instant");
  await page.getByTestId("prj-send-message").fill("rien");
  await page.getByTestId("prj-send-ok").click();
  await expect(status).toContainText("Rien à proposer");
  await page.getByTestId("prj-send").getByRole("button", { name: "Annuler" }).click();
  // A change, not even saved: « Propose » saves, publishes and sends it.
  await page.evaluate(async () => (await import("/src/store.ts")).commit((d) => void (d.features[0]!.params.radius = "40")));
  await pane.getByTestId("prj-send-open").click();
  await page.getByTestId("prj-send-message").fill("Rayon 40");
  await page.getByTestId("prj-send-ok").click();
  await expect(status).toContainText("Proposition envoyée");
  await expect(pane.getByTestId("prj-requests").getByTestId("prj-cr")).toHaveCount(1);

  // Alice, Bride open with a change of her own (not saved): accepting keeps it; the panel offers to reload.
  await setUser(page, "Alice");
  // « Propose a change » closed Bob's official tab (one tab, no mistake): Alice opens Bride again.
  bride = await page.evaluate(
    async ({ url, bride }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const F = await import("/src/docfiles/fs.ts");
      const doc = M.project()!.documents.find((d) => d.name === "Bride")!;
      return F.docAtPath(M.fullPath(doc.path)) ?? (await M.openProjectDoc(doc.id)) ?? bride;
    },
    { url: storeUrl, bride },
  );
  await page.evaluate(async (bride) => {
    const W = await import("/src/workspace.ts");
    W.activate(bride);
    (await import("/src/store.ts")).commit((d) => void (d.features[0]!.params.height = "12"));
  }, bride);
  await pane.getByTestId("prj-requests").getByTestId("prj-cr").getByTestId("prj-cr-accept").click();
  await expect(status).toContainText("Le document ouvert a des modifications");
  expect(await radii(page, bride)).toEqual({ tab: "30", file: "30" });
  const banner = pane.getByTestId("prj-outdated");
  await expect(banner).toContainText("Nouvelle version disponible");
  await banner.getByRole("button", { name: "Recharger la dernière version" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Recharger la dernière version" }).click();
  await expect(status).toContainText("rechargé à la dernière version");
  await expect.poll(() => radii(page, bride)).toEqual({ tab: "40", file: "40" });
  await expect(banner).toHaveCount(0);
  await expect(pane.getByTestId("prj-unpublished")).toHaveCount(0);

  // A read-only copy of v1: Ctrl+S offers a copy, saved as an editable file outside .cadycam/.
  const copy = await page.evaluate(async ({ url, v1 }) => ((await import(/* @vite-ignore */ url)) as Store).openVersion(v1), { url: storeUrl, v1 });
  expect(copy).toBeTruthy();
  await page.locator("canvas").first().click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "Ce document ne peut pas être enregistré ici" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Enregistrer une copie…" }).click();
  await expect(status).toContainText("Enregistré");
  const file = await page.evaluate(async (id) => (await import("/src/docfiles/fs.ts")).docFile(id!), copy);
  expect(file).not.toContain(".cadycam");

  // A save picker cancelled: told in the status bar.
  await page.evaluate(() => sessionStorage.setItem("e2e.cancelSave", "1"));
  await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    W.newPart();
    const D = await import("/src/docfiles/documents.ts");
    await D.saveDoc(W.ws.activeId);
  });
  await expect(status).toContainText("n'est pas enregistré : aucun emplacement choisi");
  await page.evaluate(() => sessionStorage.removeItem("e2e.cancelSave"));
  expect(errors).toEqual([]);
});

test("after F5, a folder to authorise again: « Resume the project »", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  await clearOpfs(page);
  const pane = page.locator(".prj-pane");
  await setUser(page, "Alice");
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  await pane.getByLabel("Nom du projet").fill("Atelier");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(page.locator(".statusbar")).toContainText("Projet « Atelier » créé");

  await page.evaluate(() => sessionStorage.setItem("e2e.deny", "1"));
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const resume = pane.getByTestId("prj-resume");
  await expect(resume).toContainText("autoriser l'accès au dossier");
  await resume.getByRole("button", { name: "Reprendre le projet « Atelier »" }).click();
  await expect(page.locator(".statusbar")).toContainText("Projet « Atelier » rouvert");
  expect(await page.evaluate(async (url) => ((await import(/* @vite-ignore */ url)) as Store).project()?.name, storeUrl)).toBe("Atelier");
  expect(errors).toEqual([]);
});
