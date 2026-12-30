import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Versioned project in the web application. The project folder is the private file system of the origin (OPFS): the
 * folder and save pickers are replaced by it, so the module writes real files without a native dialog.
 *
 * Scenario: a skeleton, a flange (two occurrences) and a shaft in an assembly; project created, v1 published; Alice
 * takes care of the flange; Bob opens it (banner), forks it and publishes on his fork; main is untouched and the
 * assembly follows main; one occurrence frozen stops following, then is updated; a published version opens read-only;
 * eight days later Alice's reservation is asleep.
 */

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");

async function start(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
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

/** Radius of the flange cylinder of the part shown by an occurrence of the active assembly. */
const radiusOf = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const W = await import("/src/workspace.ts");
    const c = W.ws.asm!.components.find((x) => x.name === name)!;
    return { partId: c.partId, radius: W.partDoc(c.partId)!.features[0]!.params.radius };
  }, name);

/** Screenshot for the manual when PROJECT_E2E_SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  if (process.env.PROJECT_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.PROJECT_E2E_SHOTS, `${name}.png`) });
};

const readOpfs = (page: Page, p: string) =>
  page.evaluate(async (p) => {
    let d = await navigator.storage.getDirectory();
    const segs = p.split("/");
    for (const s of segs.slice(0, -1)) d = await d.getDirectoryHandle(s);
    return (await (await d.getFileHandle(segs.at(-1)!)).getFile()).text();
  }, p);

test("versioned project: publish, reserve, fork, follow main, freeze, read-only version, reservation asleep", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  await setUser(page, "Alice");

  // Skeleton, flange (two occurrences) and shaft, in an assembly saved in the project folder.
  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    const part = (name: string, f: Record<string, string>, type = "cylinder") => {
      S.commit((d) => {
        d.name = name;
        d.features = [{ id: "f1", type: type as "cylinder", name, params: { op: "add", x: "0", y: "0", z: "0", ...f } }];
        d.rollback = 1;
      });
      return W.ws.activeId;
    };
    const squelette = part("Squelette", { width: "120", depth: "80", height: "10" }, "box");
    W.newPart();
    const bride = part("Bride", { radius: "30", height: "10", axis: "z" });
    W.newPart();
    const arbre = part("Arbre", { radius: "5", height: "40", axis: "z" });
    W.newAssembly();
    W.renameAssembly("Robot");
    W.insertPart(squelette);
    W.insertPart(bride);
    W.insertPart(bride);
    W.insertPart(arbre);
    W.commitAsm((a) => {
      a.components[0]!.skeleton = true;
      a.components[0]!.fixed = true;
    });
    const asm = W.ws.activeId;
    if (!(await D.saveDoc(asm))) throw new Error("not saved");
    return { squelette, bride, arbre, asm, names: W.ws.asm!.components.map((c) => c.name) };
  });
  expect(ids.names).toEqual(["Squelette <1>", "Bride <1>", "Bride <2>", "Arbre <1>"]);

  // New project in the folder: the four open documents are added.
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const pane = page.locator(".prj-pane");
  await pane.getByLabel("Nom du projet").fill("Robot");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Robot » créé (4 document(s) ajouté(s))");
  await expect(pane.locator(".prj-docs li")).toHaveCount(4);
  const project = JSON.parse(await readOpfs(page, ".cadycam/project.json")) as { name: string; members: { name: string; role: string }[]; documents: { id: string; name: string; path: string }[] };
  expect(project.name).toBe("Robot");
  expect(project.members).toEqual([expect.objectContaining({ name: "Alice", role: "owner" })]);
  expect(project.documents.map((d) => d.name).sort()).toEqual(["Arbre", "Bride", "Robot", "Squelette"]);

  // v1: the flange from the panel, the others with the AI tool.
  await pane.locator(".prj-docs .prj-doc", { hasText: "Bride" }).click();
  await expect(pane.locator(".prj-card h3")).toContainText("Bride");
  await pane.getByLabel("Message de la version").fill("première version");
  await pane.getByRole("button", { name: "Publier une version" }).click();
  await expect(status).toContainText(/Bride : version [0-9a-f]{7} publiée sur main/);
  const published = await page.evaluate(async () => {
    const H = await import("/src/host.ts");
    const tool = (id: string) => H.contributions("aiTools").find((t) => t.id === id)!;
    const out = [];
    for (const d of ["Squelette", "Arbre", "Robot"]) out.push(JSON.parse(((await tool("project_publish_version").run({ document: d, message: "v1" })).content[0] as { text: string }).text).document);
    const again = await tool("project_publish_version").run({ document: "Arbre", message: "encore" });
    return { out, again: !!again.isError };
  });
  expect(published).toEqual({ out: ["Squelette", "Arbre", "Robot"], again: true });
  const bride = project.documents.find((d) => d.name === "Bride")!;
  const refs = JSON.parse(await readOpfs(page, `.cadycam/refs/${bride.id}.json`)) as { branches: { main: { head: string } } };
  const v1 = refs.branches.main.head;
  const meta = JSON.parse(await readOpfs(page, `.cadycam/versions/${bride.id}/${v1}.json`)) as { author: string; message: string; parents: string[]; content: string; branch: string };
  expect(meta).toMatchObject({ author: "Alice", message: "première version", parents: [], branch: "main" });
  const obj = JSON.parse(await readOpfs(page, `.cadycam/objects/${meta.content.slice(0, 2)}/${meta.content}.json`)) as { files: { "document.json": { name: string } } };
  expect(obj.files["document.json"].name).toBe("Bride");

  // Alice takes care of the flange.
  await pane.getByLabel("Ce que vous faites").fill("allègement");
  await pane.getByRole("button", { name: "Je m'en occupe" }).click();
  await expect(status).toContainText("Vous prenez Bride");
  await expect(pane.getByTestId("prj-state")).toContainText("Vous vous en occupez depuis 0 j");
  // Avatar in the assembly tree, on both flange occurrences.
  await page.locator(".doc-tab", { hasText: "Robot" }).click();
  // Rows of the two flange occurrences (a frozen occurrence is numbered among the copies of its version).
  const brideRow = page.locator(".tree-row", { hasText: "Bride" }).nth(0);
  const bride2Row = page.locator(".tree-row", { hasText: "Bride" }).nth(1);
  await expect(brideRow.getByTestId("prj-avatar")).toHaveText("A");
  await expect(bride2Row.getByTestId("prj-avatar")).toHaveText("A");
  await expect(page.locator(".tree-row", { hasText: "Arbre <1>" }).getByTestId("prj-avatar")).toHaveCount(0);

  // Bob opens the flange: banner, he forks.
  await setUser(page, "Bob");
  await page.locator(".doc-tab", { hasText: "Bride" }).click();
  const banner = page.getByTestId("prj-banner");
  await expect(banner).toContainText("Alice s'occupe de cette pièce depuis 0 jour(s) — « allègement »");
  await shot(page, "project-banner");
  await banner.getByRole("button", { name: "Faire ma copie" }).click();
  await expect(status).toContainText("Votre copie de « Bride » est ouverte");
  await expect(page.locator(".doc-tab.active").getByTestId("prj-tab-branch")).toContainText("Ma copie de travail");
  await expect(page.locator(".doc-tab.active").getByTestId("prj-tab-branch")).toHaveAttribute("title", "Branche fork/bob/bride");
  await expect(banner).toHaveCount(0);
  const forkId = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    S.commit((d) => void (d.features[0]!.params.radius = "25"));
    return W.ws.activeId;
  });
  expect(forkId).not.toBe(ids.bride);
  await pane.getByLabel("Message de la version").fill("plus léger");
  await pane.getByRole("button", { name: "Publier une version" }).click();
  await expect(status).toContainText(/Bride : version [0-9a-f]{7} publiée sur fork\/bob\/bride/);
  await expect(pane.getByTestId("prj-branch")).toHaveText("Ma copie de travail");
  await expect(pane.getByTestId("prj-branch")).toHaveAttribute("title", "fork/bob/bride");

  // Back on main: untouched; the assembly follows main.
  await pane.getByTestId("prj-advanced").locator("summary").click();
  await pane.locator(".prj-branches li", { hasText: "Version officielle" }).getByRole("button", { name: "Passer à…" }).click();
  await expect(pane.getByTestId("prj-branch")).toHaveText("Version officielle");
  await expect(banner).toBeVisible();
  await banner.getByRole("button", { name: "Continuer" }).click();
  await expect(banner).toHaveCount(0);
  await page.locator(".doc-tab", { hasText: "Robot" }).click();
  expect(await radiusOf(page, "Bride <1>")).toEqual({ partId: ids.bride, radius: "30" });

  // Bob publishes v2 on main (a reservation blocks nothing): both occurrences follow.
  await page.evaluate(async (bride) => {
    const W = await import("/src/workspace.ts");
    W.updatePartDoc(bride, (d) => void (d.features[0]!.params.radius = "32"));
  }, ids.bride);
  // Saved although Alice takes care of it (never blocking): told once, with the way to propose without getting in the way.
  expect(await page.evaluate((bride) => import("/src/docfiles/documents.ts").then((D) => D.saveDoc(bride)), ids.bride)).toBe(true);
  await expect(status).toContainText("Enregistré. Alice s'occupe de « Bride » : pour proposer vos modifications sans le gêner, faites-en une copie (⑂ Faire ma copie).");
  const v2 = await page.evaluate(async (bride) => {
    const M = (await import(/* @vite-ignore */ bride.url)) as Store;
    return (await M.publishVersion(bride.id, "Ø64"))?.id;
  }, { url: storeUrl, id: ids.bride });
  expect(v2).toMatch(/^[0-9a-f]{64}$/);
  expect(await radiusOf(page, "Bride <1>")).toEqual({ partId: ids.bride, radius: "32" });

  // Bride <1> frozen on v2 (context menu): read-only copy; v3 on main → <1> stays, <2> follows, update offered.
  await brideRow.click({ button: "right" });
  await page.getByRole("button", { name: "Figer sur la dernière version publiée" }).or(page.getByRole("menuitem", { name: "Figer sur la dernière version publiée" })).first().click();
  await expect(status).toContainText(`Occurrence figée sur la version ${v2!.slice(0, 7)}`);
  await expect(brideRow.getByTestId("prj-frozen")).toContainText(v2!.slice(0, 7));
  const frozen = await radiusOf(page, "Bride <1>");
  expect(frozen.partId).not.toBe(ids.bride);
  expect(frozen.radius).toBe("32");
  await page.evaluate(async (bride) => {
    const W = await import("/src/workspace.ts");
    W.updatePartDoc(bride.id, (d) => void (d.features[0]!.params.radius = "35"));
    const M = (await import(/* @vite-ignore */ bride.url)) as Store;
    await M.publishVersion(bride.id, "Ø70");
  }, { url: storeUrl, id: ids.bride });
  expect((await radiusOf(page, "Bride <1>")).radius).toBe("32");
  expect(await radiusOf(page, "Bride <2>")).toEqual({ partId: ids.bride, radius: "35" });
  await expect(brideRow.getByTestId("prj-update")).toBeVisible();
  await shot(page, "project-frozen");
  await expect(bride2Row.getByTestId("prj-update")).toHaveCount(0);
  // The frozen copy cannot be edited.
  const blocked = await page.evaluate(async (partId) => {
    const E = await import("/src/edition.ts");
    return E.docLockReason(partId);
  }, frozen.partId);
  expect(blocked).toContain("lecture seule");
  // Update: still frozen, on v3.
  await brideRow.getByTestId("prj-update").click();
  await expect(brideRow.getByTestId("prj-update")).toHaveCount(0);
  expect((await radiusOf(page, "Bride <1>")).radius).toBe("35");
  // Follow again: the working document of main.
  await brideRow.click({ button: "right" });
  await page.getByText("Suivre la dernière version (branche principale)").click();
  expect(await radiusOf(page, "Bride <1>")).toEqual({ partId: ids.bride, radius: "35" });
  await expect(brideRow.getByTestId("prj-frozen")).toHaveCount(0);

  // History of the flange: 4 versions (3 on main, 1 on the fork); the first opens read-only alongside.
  await page.locator(".doc-tab", { hasText: "Bride" }).first().click();
  await pane.getByRole("button", { name: /Historique \(4\)/ }).click();
  const history = pane.locator(".prj-history li");
  await expect(history).toHaveCount(4);
  await shot(page, "project-history");
  await expect(history.filter({ hasText: "plus léger" }).locator(".prj-chip")).toHaveAttribute("title", "fork/bob/bride");
  await history.filter({ hasText: "première version" }).getByRole("button", { name: "Ouvrir" }).click();
  await expect(page.locator(".doc-tab.active").getByTestId("prj-tab-snapshot")).toContainText(v1.slice(0, 7));
  await expect(pane).toContainText(`Version ${v1.slice(0, 7)} en lecture seule.`);
  const v1Radius = await page.evaluate(async () => {
    const W = await import("/src/workspace.ts");
    const S = await import("/src/store.ts");
    const before = W.partDoc(W.ws.activeId)!.features[0]!.params.radius;
    S.commit((d) => void (d.features[0]!.params.radius = "1"));
    return { before, after: W.partDoc(W.ws.activeId)!.features[0]!.params.radius };
  });
  expect(v1Radius).toEqual({ before: "30", after: "30" });
  await expect(status).toContainText("lecture seule");

  // AI tools: status, history.
  const ai = await page.evaluate(async () => {
    const H = await import("/src/host.ts");
    const tool = (id: string) => H.contributions("aiTools").find((t) => t.id === id)!;
    const st = JSON.parse(((await tool("project_status").run({})).content[0] as { text: string }).text);
    const hist = JSON.parse(((await tool("project_history").run({ document: "Bride", branch: "main" })).content[0] as { text: string }).text);
    const refused = await tool("project_reserve").run({ document: "Bride", message: "à moi" });
    return {
      user: st.user,
      bride: st.documents.find((d: { name: string }) => d.name === "Bride"),
      main: hist.versions.length,
      refused: !!refused.isError,
    };
  });
  expect(ai).toMatchObject({ user: "Bob", main: 3, refused: true, bride: { state: "reserved", reservedBy: "Alice", message: "allègement" } });
  expect(ai.bride.branches.map((b: { name: string }) => b.name)).toEqual(["main", "fork/bob/bride"]);

  // Eight days later (injected clock): Alice's reservation is asleep, the flange is free again.
  await page.evaluate(async (url) => {
    const M = (await import(/* @vite-ignore */ url)) as Store;
    const t0 = Date.now();
    M.setProjectClock(() => new Date(t0 + 8 * 86_400_000));
  }, storeUrl);
  await pane.getByRole("button", { name: "Ouvrir la version de travail" }).click();
  await expect(pane.getByTestId("prj-state")).toHaveAttribute("data-state", "dormant");
  await expect(pane.getByTestId("prj-state")).toContainText("Réservation de Alice en sommeil (8 j sans version) : libre");
  await expect(banner).toHaveCount(0);
  await page.locator(".doc-tab", { hasText: "Robot" }).click();
  await expect(brideRow.getByTestId("prj-avatar")).toHaveClass(/dormant/);
  // Asleep: Bob may take it over.
  const taken = await page.evaluate(async () => {
    const H = await import("/src/host.ts");
    const r = await H.contributions("aiTools").find((t) => t.id === "project_reserve")!.run({ document: "Bride", message: "je reprends" });
    return JSON.parse((r.content[0] as { text: string }).text);
  });
  expect(taken).toMatchObject({ state: "reserved", reservedBy: "Bob", message: "je reprends" });
  await expect(brideRow.getByTestId("prj-avatar")).toHaveText("B");
  expect(errors).toEqual([]);
});
