import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Project tab of the ribbon (before Design), on the web application (project folder in OPFS, as graph.spec.ts).
 *
 * Scenario: no project, no Project tab; two parts and an assembly put in a new project and published; the Project tab
 * appears first in the ribbon; its view replaces the 3D view (no tree on the left), its ribbon has the project
 * commands; every sub-view shows its content; Architecture: nodes, details of a selected node, folding of the
 * assembly, zoom; a new part added under the root assembly from its menu (new node below it, occurrence saved in the
 * assembly); a double click on a part opens it in Design and the view gives way; the panel's « Open the Project tab »
 * comes back to it; Members: the Discord link of the project set, opened by the ribbon button, cleared. Screenshots in PROJECT_E2E_SHOTS (onglet-projet-*.png).
 */

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
type Store = typeof import("../src/ui/store.ts");
const shots = process.env.PROJECT_E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `onglet-projet-${name}.png`) });
};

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

test("Project tab: shown with a project, central view and sub-views, architecture, double click opens the document", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  const projectTab = page.locator('.ribbon-tabs [data-tab="project"]');
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Alice"));

  // No project: no Project tab.
  await expect(page.locator(".ribbon-tabs [role=tab]").first()).toBeVisible();
  await expect(projectTab).toHaveCount(0);

  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    const wait = () => new Promise((r) => setTimeout(r, 300));
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    const bride = W.ws.activeId;
    await wait();
    W.newPart();
    S.commit((d) => {
      d.name = "Arbre";
      d.features = [{ id: "f1", type: "cylinder", name: "Arbre", params: { op: "add", x: "0", y: "0", z: "0", radius: "5", height: "40", axis: "z" } }];
      d.rollback = 1;
    });
    const arbre = W.ws.activeId;
    await wait();
    W.newAssembly();
    W.renameAssembly("Robot");
    W.insertPart(bride);
    W.insertPart(bride);
    W.insertPart(arbre);
    const asm = W.ws.activeId;
    if (!(await D.saveDoc(asm))) throw new Error("not saved");
    return { bride, arbre, asm };
  });

  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const pane = page.locator(".prj-pane");
  await pane.getByLabel("Nom du projet").fill("Robot");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Robot » créé (3 document(s) ajouté(s))");
  await page.evaluate(
    async ({ url, ids }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      for (const id of [ids.bride, ids.arbre, ids.asm]) if (!(await M.publishVersion(id, "v1"))) throw new Error("not published");
      if (!(await M.reserveDoc(M.linkOf(ids.bride)!.doc.id, "allègement"))) throw new Error("not reserved");
    },
    { url: storeUrl, ids },
  );

  // The Project tab: first of the ribbon, before Design.
  await expect(projectTab).toBeVisible();
  const first = await page.locator(".ribbon-tabs [role=tab]").first().getAttribute("data-tab");
  expect(first).toBe("project");
  await projectTab.click();
  const view = page.getByTestId("prj-view");
  await expect(view).toBeVisible();
  await expect(projectTab).toHaveClass(/active/);
  await expect(page.locator(".center")).toBeHidden();
  await expect(page.locator(".side.left")).toBeHidden();
  const ribbon = page.getByTestId("prj-ribbon");
  for (const cmd of ["new", "open", "sync", "propose", "invite", "tour", "discord"]) await expect(ribbon.locator(`[data-prj-cmd="${cmd}"]`)).toBeVisible();
  await expect(ribbon.locator('[data-prj-cmd="sync"]')).toBeEnabled();

  // Architecture (default sub-view of an open project).
  await expect(view).toHaveAttribute("data-sub", "architecture");
  const arch = page.getByTestId("prj-arch");
  const node = (name: string) => arch.locator(`.prj-node[data-name="${name}"]`);
  await expect(arch.locator(".prj-node")).toHaveCount(3);
  await expect(node("Bride")).toHaveAttribute("data-state", "progress");
  await expect(node("Arbre")).toHaveAttribute("data-state", "done");
  const y = async (name: string) => (await node(name).boundingBox())!.y;
  expect(await y("Robot")).toBeLessThan(await y("Arbre"));
  await node("Bride").click();
  const details = page.getByTestId("prj-arch-details");
  await expect(details).toContainText("Bride");
  await expect(details).toContainText("Alice");
  await expect(details.getByTestId("prj-arch-state")).toHaveAttribute("data-state", "progress");
  await shot(page, "architecture");
  // Node menu (right click): open, wiki, tasks, fold, and on an assembly the entries that add below it.
  await node("Robot").click({ button: "right" });
  const menu = page.getByTestId("prj-arch-menu");
  await expect(menu).toBeVisible();
  for (const k of ["part", "assembly", "existing"]) await expect(menu.getByTestId(`prj-arch-add-${k}`)).toBeEnabled();
  await shot(page, "menu");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // Folding the assembly hides its parts; unfolding shows them again.
  await node("Robot").getByTestId("prj-arch-fold").click();
  await expect(arch.locator(".prj-node")).toHaveCount(1);
  await expect(node("Robot").getByTestId("prj-arch-fold")).toContainText("+2");
  await node("Robot").getByTestId("prj-arch-fold").click();
  await expect(arch.locator(".prj-node")).toHaveCount(3);
  // Zoom buttons.
  const zoom = page.getByTestId("prj-arch-zoom");
  const z0 = await zoom.textContent();
  await arch.getByRole("button", { name: "Zoom avant" }).click();
  await expect(zoom).not.toHaveText(z0!);

  // A new part added under the root assembly: named in the small dialog, created in the project, placed in « Robot »
  // (saved), the graph read again with its node below the assembly; the view stays on the architecture.
  await node("Arbre").click({ button: "right" });
  await expect(menu.getByTestId("prj-arch-add-part")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await node("Robot").click({ button: "right" });
  await menu.getByTestId("prj-arch-add-part").click();
  const dialog = page.getByTestId("prj-arch-add-dialog");
  await expect(dialog).toContainText("Nouvelle pièce sous « Robot »");
  await expect(dialog.getByTestId("prj-arch-add-ok")).toBeDisabled();
  await dialog.getByTestId("prj-arch-add-name").fill("Support moteur");
  await shot(page, "ajout");
  await dialog.getByTestId("prj-arch-add-ok").click();
  await expect(status).toContainText("« Support moteur » ajouté sous « Robot »", { timeout: 30_000 });
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute("data-sub", "architecture");
  await expect(arch.locator(".prj-node")).toHaveCount(4);
  await expect(node("Support moteur")).toBeVisible();
  expect(await y("Robot")).toBeLessThan(await y("Support moteur"));
  await expect(arch.locator('.prj-edge[data-kind="occurrence"]')).toHaveCount(3);
  const placed = await page.evaluate(
    async ({ url, asm }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const p = M.project()!;
      const added = p.documents.find((d) => d.name === "Support moteur");
      const files = await M.readGraphFiles();
      const comps = (files[M.linkOf(asm)!.doc.id]?.["assembly.json"] as { components: { partId: string; matrix: number[] }[] }).components;
      const c = comps.find((x) => x.partId === added?.id);
      return { kind: added?.kind, path: added?.path, comps: comps.length, origin: c ? c.matrix.slice(12, 15) : null };
    },
    { url: storeUrl, asm: ids.asm },
  );
  expect(placed).toEqual({ kind: "part", path: "Support moteur.vpart", comps: 4, origin: [0, 0, 0] });
  // Inserting an existing document: the target and what contains it are not offered.
  await node("Robot").click({ button: "right" });
  await menu.getByTestId("prj-arch-add-existing").click();
  const options = await dialog.getByTestId("prj-arch-add-pick").locator("option").allTextContents();
  expect(options.map((o) => o.replace(/^\S+ /, ""))).toEqual(["Arbre", "Bride", "Support moteur"]);
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toHaveCount(0);

  // The other sub-views.
  const sub = (s: string) => view.locator(`.prj-view-tabs [data-sub="${s}"]`);
  await sub("projects").click();
  await expect(page.getByTestId("prj-view-current")).toContainText("Robot");
  await expect(page.getByTestId("prj-view-stats")).toContainText("4 document(s)");
  await shot(page, "mes-projets");
  await sub("discussion").click();
  await expect(view.getByTestId("prj-discussion")).toBeVisible();
  await expect(view.getByTestId("prj-page-create")).toBeVisible();
  await shot(page, "discussion");
  await sub("tasks").click();
  await expect(view.getByTestId("prj-tasks")).toBeVisible();
  await shot(page, "taches");
  await sub("requests").click();
  await expect(view.getByTestId("prj-rule")).toBeVisible();
  await sub("wiki").click();
  await expect(page.getByTestId("prj-view-wiki")).toContainText("Arbre");
  await sub("members").click();
  await expect(page.getByTestId("prj-view-members")).toContainText("Alice");

  // Discord of the project (lot C): the general invitation at first; the owner sets the channel of the project (checked
  // as the server does), kept in .cadycam/project.json; the ribbon button opens it, « Join the Discord server » next to it.
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[]; open: (url?: string | URL) => null };
    w.__opened = [];
    w.open = (url) => (w.__opened.push(String(url)), null);
  });
  const opened = () => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
  const CHANNEL = "https://discord.com/channels/1572292330025656340/1586688046286372919";
  const INVITE = "https://discord.com/invite/GQGWv9vSWd";
  const discord = page.getByTestId("prj-discord");
  await expect(discord.getByTestId("prj-discord-open")).toHaveText("Serveur Discord de la communauté cadycam");
  await expect(discord.getByTestId("prj-discord-join")).toHaveCount(0);
  await ribbon.locator('[data-prj-cmd="discord"]').click();
  expect(await opened()).toEqual([INVITE]);
  const input = discord.getByTestId("prj-discord-input");
  await input.fill("https://example.com/discord.gg/salon");
  await expect(discord.getByTestId("prj-discord-hint")).toContainText("Lien Discord attendu");
  await expect(discord.getByTestId("prj-discord-save")).toBeDisabled();
  await input.fill(CHANNEL);
  await discord.getByTestId("prj-discord-save").click();
  await expect(discord.getByTestId("prj-discord-open")).toHaveText("Discord du projet");
  await expect(discord.getByTestId("prj-discord-join")).toHaveText("Rejoindre le serveur Discord");
  await shot(page, "discord");
  const stored = await page.evaluate(
    async ({ url }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const F = await import("/src/docfiles/fs.ts");
      const raw = JSON.parse(new TextDecoder().decode(await F.docFs.read(M.fullPath(".cadycam/project.json")))) as { settings: { discordUrl?: string } };
      return raw.settings.discordUrl;
    },
    { url: storeUrl },
  );
  expect(stored).toBe(CHANNEL);
  await ribbon.locator('[data-prj-cmd="discord"]').click();
  await discord.getByTestId("prj-discord-open").click();
  await discord.getByTestId("prj-discord-join").click();
  expect(await opened()).toEqual([INVITE, CHANNEL, CHANNEL, INVITE]);
  await sub("projects").click();
  await expect(page.getByTestId("prj-view-current").getByTestId("prj-discord-join")).toBeVisible();
  await sub("members").click();
  // Cleared: back to the general invitation (the file loses the key).
  await discord.getByTestId("prj-discord-clear").click();
  await expect(discord.getByTestId("prj-discord-open")).toHaveText("Serveur Discord de la communauté cadycam");
  await ribbon.locator('[data-prj-cmd="discord"]').click();
  expect((await opened()).at(-1)).toBe(INVITE);
  await sub("activity").click();
  await expect(page.getByTestId("prj-view-activity").locator("li")).toHaveCount(3);
  await shot(page, "activite");
  await expect(sub("moderation")).toHaveCount(0);

  // Double click on a part of the architecture: it opens in Design, the view gives way.
  await sub("architecture").click();
  await node("Arbre").dblclick();
  await expect(view).toHaveCount(0);
  await expect(page.locator(".center")).toBeVisible();
  await expect(page.locator(".doc-tab.active")).toContainText("Arbre");
  await expect(projectTab).not.toHaveClass(/active/);
  await expect(page.locator('.ribbon-tabs [data-tab="step:0"], .ribbon-tabs [data-tab="bench:part"]').first()).toHaveClass(/active/);
  await shot(page, "conception");

  // Back from the panel's button; a click on another step leaves the view.
  await pane.getByTestId("prj-open-tab").click();
  await expect(view).toBeVisible();
  await page.locator('.ribbon-tabs [data-tab="assembly"], .ribbon-tabs [data-tab="step:1"]').first().click();
  await expect(view).toHaveCount(0);

  expect(errors.filter((e) => !/favicon|ERR_|404|Failed to load resource/.test(e))).toEqual([]);
});
