import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Project graph in the web application (project folder in OPFS, as project.spec.ts).
 *
 * Scenario: a skeleton publishing a joint plane, a flange deriving it, a shaft, an assembly (skeleton, two flanges, the
 * shaft, a constraint on the joint plane); project created and everything published; Alice takes care of the flange;
 * one flange occurrence frozen then the flange published again. The graph shows the typed edges, the states, Alice's
 * initials and the update badge; a click on the joint plane lights up what depends on it; the dependency layout puts
 * the skeleton first; a double click opens the shaft.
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

test("project graph: typed edges, states, holder, update badge, impact, layouts, open on double click", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Alice"));

  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    const Dv = await import("/src/derive.ts");
    const wait = () => new Promise((r) => setTimeout(r, 300));
    // Skeleton: a plane at z = 40 published as "Plan de joint".
    S.commit((d) => {
      d.name = "Squelette";
      d.features = [{ id: "pj", type: "plane", name: "Plan1", params: {}, datum: { method: "offset", refs: [{ kind: "base", name: "XY" }], distance: "40" } }];
      d.rollback = 1;
      d.interfaces = [{ id: "ij", name: "Plan de joint", kind: "plane", ref: { sketch: "pj", entity: "plane" } }];
    });
    const squelette = W.ws.activeId;
    await wait();
    // Flange: a cylinder, then the joint plane derived from the skeleton.
    W.newPart();
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    const bride = W.ws.activeId;
    await wait();
    const derived = await Dv.addDeriveFeature(squelette, ["ij"], false);
    if (typeof derived === "string") throw new Error(derived);
    W.newPart();
    S.commit((d) => {
      d.name = "Arbre";
      d.features = [{ id: "f1", type: "cylinder", name: "Arbre", params: { op: "add", x: "0", y: "0", z: "0", radius: "5", height: "40", axis: "z" } }];
      d.rollback = 1;
    });
    const arbre = W.ws.activeId;
    W.newAssembly();
    W.renameAssembly("Robot");
    W.insertPart(squelette);
    W.insertPart(bride);
    W.insertPart(bride);
    W.insertPart(arbre);
    W.commitAsm((a) => {
      a.components[0]!.skeleton = true;
      a.components[0]!.fixed = true;
      a.mates.push({
        id: "m-joint",
        type: "coincident",
        a: { component: a.components[0]!.id, p: [0, 0, 40], d: [0, 0, 1], kind: "plane", iface: "ij" },
        b: { component: a.components[1]!.id, p: [0, 0, 0], d: [0, 0, -1], kind: "plane" },
      });
    });
    const asm = W.ws.activeId;
    if (!(await D.saveDoc(asm))) throw new Error("not saved");
    return { squelette, bride, arbre, asm, comps: W.ws.asm!.components.map((c) => c.id) };
  });

  // Project with the four documents, all published; Alice takes care of the flange.
  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const pane = page.locator(".prj-pane");
  await pane.getByLabel("Nom du projet").fill("Robot");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Robot » créé (4 document(s) ajouté(s))");
  await page.evaluate(
    async ({ url, ids }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      for (const id of [ids.squelette, ids.bride, ids.arbre, ids.asm]) if (!(await M.publishVersion(id, "v1"))) throw new Error("not published");
      const doc = M.linkOf(ids.bride)!.doc.id;
      if (!(await M.reserveDoc(doc, "allègement"))) throw new Error("not reserved");
      // Bride <2> frozen on v1, then v2 of the flange: an update is available for the assembly.
      const W = await import("/src/workspace.ts");
      const D = await import("/src/docfiles/documents.ts");
      W.activate(ids.asm);
      if (!(await M.freezeOccurrence(ids.comps[2]!))) throw new Error("not frozen");
      if (!(await D.saveDoc(ids.asm))) throw new Error("asm not saved");
      W.updatePartDoc(ids.bride, (d) => void (d.features[0]!.params.radius = "32"));
      if (!(await M.publishVersion(ids.bride, "Ø64"))) throw new Error("v2 not published");
    },
    { url: storeUrl, ids },
  );

  // The graph.
  await pane.getByRole("button", { name: "Graphe du projet" }).click();
  const dialog = page.getByRole("dialog", { name: "Graphe du projet" });
  await expect(dialog).toBeVisible();
  const node = (name: string) => dialog.locator(`.prj-node[data-name="${name}"]`);
  await expect(dialog.locator(".prj-node")).toHaveCount(5);
  await expect(node("Plan de joint")).toHaveAttribute("data-state", "iface");
  await expect(node("Bride")).toHaveAttribute("data-state", "progress");
  await expect(node("Bride").getByTestId("prj-graph-holder")).toHaveText("A");
  await expect(node("Arbre")).toHaveAttribute("data-state", "done");
  await expect(node("Robot").getByTestId("prj-graph-update")).toHaveText("↻1");
  const kinds = await dialog.locator(".prj-edge").evaluateAll((els) => els.map((e) => e.getAttribute("data-kind")).sort());
  expect(kinds).toEqual(["derive", "interface", "mate", "occurrence", "occurrence", "occurrence", "occurrence"]);
  await expect(dialog.locator(".prj-edge.update")).toHaveCount(1);
  // No follow-up data source yet: no progress ring, no task or comment badge.
  await expect(dialog.getByTestId("prj-graph-progress")).toHaveCount(0);
  await expect(dialog.getByTestId("prj-graph-tasks")).toHaveCount(0);
  // Product tree: the assembly above the parts.
  const y = async (name: string) => (await node(name).boundingBox())!.y;
  expect(await y("Robot")).toBeLessThan(await y("Bride"));

  // Impact of the joint plane: the flange and the assembly; the shaft untouched.
  await node("Plan de joint").click();
  await expect(dialog.getByTestId("prj-graph-info")).toContainText("2 élément(s) dépendent de Plan de joint");
  await expect(node("Bride")).toHaveClass(/hit/);
  await expect(node("Robot")).toHaveClass(/hit/);
  await expect(node("Arbre")).toHaveClass(/dim/);
  await expect(node("Squelette")).toHaveClass(/dim/);
  if (process.env.PROJECT_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.PROJECT_E2E_SHOTS, "project-graph-tree.png") });

  // Dependency layout: skeleton, its interface, the flange, the assembly from left to right.
  await dialog.getByLabel("Dépendances").check();
  const x = async (name: string) => (await node(name).boundingBox())!.x;
  const xs = [await x("Squelette"), await x("Plan de joint"), await x("Bride"), await x("Robot")];
  expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  expect(xs[0]).toBeLessThan(xs[3]!);
  if (process.env.PROJECT_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.PROJECT_E2E_SHOTS, "project-graph-deps.png") });

  // Double click: the shaft opens, the dialog closes.
  await node("Arbre").dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".doc-tab.active")).toContainText("Arbre");

  // Cycles across the project: the skeleton cannot derive from the flange (which derives from it); the shaft can.
  const refusals = await page.evaluate(async (ids) => {
    const H = await import("/src/host.ts");
    const W = await import("/src/workspace.ts");
    const Dv = await import("/src/derive.ts");
    const cycle = H.linkRefusal({ kind: "derive", from: ids.squelette, to: ids.bride });
    const free = H.linkRefusal({ kind: "derive", from: ids.arbre, to: ids.bride });
    W.activate(ids.squelette);
    const added = await Dv.addDeriveFeature(ids.bride, ["ij"], false);
    return { cycle, free, added: typeof added === "string" ? added : "added" };
  }, ids);
  expect(refusals.cycle).toContain("Dérivation refusée : « Bride » dépend déjà de « Squelette »");
  expect(refusals.free).toBeNull();
  expect(refusals.added).toBe(refusals.cycle);
  expect(errors).toEqual([]);
});
