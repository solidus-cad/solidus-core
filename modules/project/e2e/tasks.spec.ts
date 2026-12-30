import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Team tasks of a project in the web application (project folder in OPFS, as project.spec.ts).
 *
 * Scenario: a flange (placed twice) and a shaft in an assembly, project created. Alice adds a task on the flange from
 * the Tasks view, opens it, gives it to Bob at 40 %, comments it; on the board she moves it to "To review". She takes
 * the shaft in one click (reservation + task in progress). The task files are plain JSON in `.cadycam/`. The graph
 * shows the progress and the open tasks; a click on the flange's badge closes it and shows the flange's tasks and its
 * comment thread.
 */

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;
const teamUrl = `/@fs${path.resolve(process.cwd(), "src/ui/team-store.ts")}`;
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

const readOpfs = (page: Page, p: string) =>
  page.evaluate(async (p) => {
    let d = await navigator.storage.getDirectory();
    const segs = p.split("/");
    for (const s of segs.slice(0, -1)) d = await d.getDirectoryHandle(s);
    return (await (await d.getFileHandle(segs.at(-1)!)).getFile()).text();
  }, p);

test("project tasks: list, editor, comments, board, take the part, graph badges", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Alice"));

  const ids = await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    const bride = W.ws.activeId;
    W.newPart();
    S.commit((d) => {
      d.name = "Arbre";
      d.features = [{ id: "f1", type: "cylinder", name: "Arbre", params: { op: "add", x: "0", y: "0", z: "0", radius: "5", height: "40", axis: "z" } }];
      d.rollback = 1;
    });
    const arbre = W.ws.activeId;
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
  const docIds = await page.evaluate(
    async ({ url, ids }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      return { bride: M.linkOf(ids.bride)!.doc.id, arbre: M.linkOf(ids.arbre)!.doc.id };
    },
    { url: storeUrl, ids },
  );
  // Bob becomes a member of the local project: he reserves then releases the shaft.
  await page.evaluate(
    async ({ url, arbre }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const P = await import("/src/profile.ts");
      await P.setUserName("Bob");
      if (!(await M.reserveDoc(arbre, ""))) throw new Error("not reserved");
      if (!(await M.releaseDoc(arbre))) throw new Error("not released");
      await P.setUserName("Alice");
    },
    { url: storeUrl, arbre: docIds.arbre },
  );

  // Tasks view: a task on the flange.
  const tasks = pane.getByTestId("prj-tasks");
  await tasks.locator("summary").click();
  await expect(tasks.getByTestId("prj-task-list")).toContainText("Aucune tâche.");
  const create = tasks.getByTestId("prj-task-new");
  await create.getByLabel("Nouvelle tâche").fill("Perçages de fixation");
  await create.getByLabel("Sur").selectOption({ label: "Bride" });
  await create.getByRole("button", { name: "Ajouter" }).click();
  await expect(status).toContainText("Tâche « Perçages de fixation » créée");
  const item = tasks.locator(".prj-task", { hasText: "Perçages de fixation" });
  await expect(item).toHaveAttribute("data-status", "todo");

  // Editor: Bob in charge, 40 %, due date; then a comment and an answer.
  await item.getByTitle("Ouvrir la tâche").click();
  const editor = item.getByTestId("prj-task-editor");
  await editor.getByLabel("Responsable").selectOption("Bob");
  await editor.getByLabel("Avancement").fill("40");
  await editor.getByLabel("Échéance").fill("2027-01-15");
  await editor.getByRole("button", { name: "Enregistrer" }).click();
  await expect(item).toHaveAttribute("data-status", "doing");
  await expect(item).toContainText("Bride · Bob · 2027-01-15");
  await item.getByTitle("Ouvrir la tâche").click();
  const thread = item.getByTestId("prj-thread");
  await thread.getByLabel("Écrire un commentaire").fill("Entraxe 48 mm ?");
  await thread.getByRole("button", { name: "Envoyer" }).click();
  await expect(thread.locator(".prj-comment")).toHaveCount(1);
  await thread.getByRole("button", { name: "Répondre" }).click();
  await thread.getByLabel("Écrire un commentaire").fill("Oui, M6");
  await thread.getByRole("button", { name: "Envoyer" }).click();
  await expect(thread.locator(".prj-comment .prj-comment")).toContainText("Oui, M6");

  // Changed by another member while the editor is open (as after a synchronisation): the editor shows it, and saving
  // another field keeps it (only the fields changed here are sent).
  await page.evaluate(async (u) => {
    const T = (await import(/* @vite-ignore */ u)) as typeof import("../src/ui/team-store.ts");
    const t = T.tasks().find((x) => x.title === "Perçages de fixation")!;
    if (!(await T.updateTask(t.id, { progress: 60 }))) throw new Error("not updated");
  }, teamUrl);
  await expect(editor.getByLabel("Avancement")).toHaveValue("60");
  await editor.getByLabel("Titre de la tâche").fill("Perçages de fixation M6");
  await editor.getByRole("button", { name: "Enregistrer" }).click();
  await expect(item.locator(".prj-progress").first()).toHaveAttribute("title", "60 %");
  await expect(item).toContainText("Perçages de fixation M6");
  await page.evaluate(async (u) => {
    const T = (await import(/* @vite-ignore */ u)) as typeof import("../src/ui/team-store.ts");
    const t = T.tasks().find((x) => x.title === "Perçages de fixation M6")!;
    await T.updateTask(t.id, { title: "Perçages de fixation", progress: 40 });
  }, teamUrl);

  // Board: one step to the right, "To review".
  await tasks.getByLabel("Tableau").check();
  const board = tasks.getByTestId("prj-board");
  await expect(board.locator('.prj-board-col[data-status="doing"] .prj-task')).toHaveCount(1);
  await board.locator('.prj-board-col[data-status="doing"] .prj-task').getByRole("button", { name: "État suivant" }).click();
  await expect(board.locator('.prj-board-col[data-status="review"] .prj-task')).toContainText("Perçages de fixation");

  // Take the shaft: reserved and its task in progress, in one click.
  await page.evaluate((id) => import("/src/workspace.ts").then((W) => W.activate(id)), ids.arbre);
  await pane.getByTestId("prj-take").click();
  await expect(status).toContainText("Vous prenez Arbre : réservé, tâche en cours");
  await expect(pane.getByTestId("prj-state")).toHaveAttribute("data-state", "reserved");
  await expect(board.locator('.prj-board-col[data-status="doing"] .prj-task')).toContainText("Arbre");

  // Plain JSON, one file per task, in the project folder.
  const index = JSON.parse(await readOpfs(page, ".cadycam/team.json")) as { tasks: string[]; threads: string[] };
  expect(index.tasks.length).toBe(2);
  const files = await Promise.all(index.tasks.map(async (id) => JSON.parse(await readOpfs(page, `.cadycam/tasks/${id}.json`)) as { title: string; status: string; assignee?: string }));
  expect(files.map((t) => [t.title, t.status, t.assignee]).sort()).toEqual([
    ["Arbre", "doing", "Alice"],
    ["Perçages de fixation", "review", "Bob"],
  ]);
  expect(index.threads.length).toBe(1);
  // One file per comment, the ids of the thread one per line (merged by union in git).
  const key = index.threads[0]!;
  const commentIds = (await readOpfs(page, `.cadycam/comments/${key}/ids.txt`)).trim().split("\n");
  expect(commentIds.length).toBe(2);
  const comments = await Promise.all(commentIds.map(async (id) => (JSON.parse(await readOpfs(page, `.cadycam/comments/${key}/${id}.json`)) as { text: string }).text));
  expect(comments.sort()).toEqual(["Entraxe 48 mm ?", "Oui, M6"]);

  // The graph: progress and open tasks on the nodes; the assembly rolls up its parts.
  await pane.getByRole("button", { name: "Graphe du projet" }).click();
  const dialog = page.getByRole("dialog", { name: "Graphe du projet" });
  const node = (name: string) => dialog.locator(`.prj-node[data-name="${name}"]`);
  await expect(node("Bride").getByTestId("prj-graph-tasks")).toContainText("1");
  await expect(node("Bride").getByTestId("prj-graph-comments")).toContainText("2");
  await expect(node("Bride").getByTestId("prj-graph-progress")).toHaveAttribute("data-value", "40");
  await expect(node("Arbre").getByTestId("prj-graph-progress")).toHaveAttribute("data-value", "0");
  // (40 × 2 + 0) / 3
  await expect(node("Robot").getByTestId("prj-graph-progress")).toHaveAttribute("data-value", "27");
  // A click on the badge: the flange's tasks and its thread in the panel.
  await node("Bride").getByTestId("prj-graph-tasks").click();
  await expect(dialog).toHaveCount(0);
  await expect(tasks.getByLabel("Élément du projet")).toHaveValue(docIds.bride);
  await expect(board.locator(".prj-task")).toHaveCount(1);
  const nodeThread = tasks.getByTestId("prj-node-thread");
  await expect(nodeThread).toContainText("Commentaires sur Bride");
  await nodeThread.getByLabel("Écrire un commentaire").fill("Matière : alu 6082");
  await nodeThread.getByRole("button", { name: "Envoyer" }).click();
  await expect(nodeThread.locator(".prj-comment")).toContainText("Matière : alu 6082");
  // Progress set by hand on the flange.
  await nodeThread.getByLabel("Avancement fixé à la main").fill("90");
  await nodeThread.getByLabel("Avancement fixé à la main").press("Tab");
  await expect.poll(async () => JSON.parse(await readOpfs(page, ".cadycam/team.json")).progress[docIds.bride]).toBe(90);

  // A thread in the older layout (one file per thread, written by an earlier version): moved to one file per comment on reading.
  const moved = await page.evaluate(
    async ({ url, node }) => {
      const M = (await import(/* @vite-ignore */ url)) as Store;
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle(".cadycam")).getDirectoryHandle("comments", { create: true });
      const put = async (d: FileSystemDirectoryHandle, name: string, text: string) => {
        const w = await (await d.getFileHandle(name, { create: true })).createWritable();
        await w.write(text);
        await w.close();
      };
      const old = { format: 1, key: "t-old1", comments: [{ id: "c-old", node, task: "old1", author: "Bob", text: "Ancien fil", created: "2026-12-01T10:00:00.000Z" }] };
      await put(dir, "t-old1.json", JSON.stringify(old));
      const teamFile = await (await root.getDirectoryHandle(".cadycam")).getFileHandle("team.json");
      const team = JSON.parse(await (await teamFile.getFile()).text());
      team.threads = [...team.threads, "t-old1"].sort();
      await put(await root.getDirectoryHandle(".cadycam"), "team.json", JSON.stringify(team));
      await M.refresh();
      const legacyLeft = await dir.getFileHandle("t-old1.json").then(() => true, () => false);
      return { texts: (M.state()?.team?.threads["t-old1"]?.comments ?? []).map((c) => c.text), legacyLeft };
    },
    { url: storeUrl, node: docIds.bride },
  );
  expect(moved).toEqual({ texts: ["Ancien fil"], legacyLeft: false });
  expect((await readOpfs(page, ".cadycam/comments/t-old1/ids.txt")).trim()).toBe("c-old");
  expect(JSON.parse(await readOpfs(page, ".cadycam/comments/t-old1/c-old.json")).text).toBe("Ancien fil");
  expect(errors).toEqual([]);
});
