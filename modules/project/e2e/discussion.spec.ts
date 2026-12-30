import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Discussion of a local project in the web application (project folder in OPFS, as tasks.spec.ts).
 *
 * Scenario: a flange in a project. Alice creates the page « Matériau » in the Discussion section, writes Markdown with
 * a link to the flange and a poll, saves it: the preview shows the link and the poll widget. Alice and Bob vote (one
 * file each in `.cadycam/polls/<id>/`), the bars and counts show both votes; the page lies in `discussion/`. Alice,
 * author of the page, closes the poll. The page has its comment thread.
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

const readOpfs = (page: Page, p: string) =>
  page.evaluate(async (p) => {
    let d = await navigator.storage.getDirectory();
    const segs = p.split("/");
    for (const s of segs.slice(0, -1)) d = await d.getDirectoryHandle(s);
    return (await (await d.getFileHandle(segs.at(-1)!)).getFile()).text();
  }, p);

const TEXT = "# Matériau du cadre\n\nPour la [[Bride]] : **acier** ou alu ?\n\n<script>alert(1)</script>\n\n```poll\nid: frame\nquestion: Quel matériau ?\noptions:\n  - Acier\n  - Alu\n```\n";

test("discussion: a page with a link and a poll, two votes, results, closing", async ({ page }) => {
  const errors: string[] = [];
  await start(page, errors);
  const status = page.locator(".statusbar");
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Alice"));
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    const W = await import("/src/workspace.ts");
    const D = await import("/src/docfiles/documents.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
    if (!(await D.saveDoc(W.ws.activeId))) throw new Error("not saved");
  });

  await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
  const pane = page.locator(".prj-pane");
  await pane.getByLabel("Nom du projet").fill("Cadre");
  await fakeAccount(page); // creating a project needs an account
  await pane.getByRole("button", { name: "Nouveau projet…" }).click();
  await expect(status).toContainText("Projet « Cadre » créé");

  const disc = pane.getByTestId("prj-discussion");
  await disc.locator("summary").click();
  await disc.getByTestId("prj-page-name").fill("Matériau");
  await disc.getByTestId("prj-page-create").click();
  const pg = disc.getByTestId("prj-page");
  await expect(pg).toContainText("Matériau");
  await pg.getByTestId("prj-page-edit").click();
  await pg.getByTestId("prj-page-text").fill(TEXT);
  await pg.getByTestId("prj-page-save").click();

  const md = pg.getByTestId("prj-md");
  await expect(md.locator("h1")).toHaveText("Matériau du cadre");
  await expect(md.locator("a.prj-md-doc")).toHaveText("Bride");
  // Raw HTML of the source is shown as text, never run.
  await expect(md).toContainText("<script>alert(1)</script>");
  await expect(md.locator("script")).toHaveCount(0);
  const poll = md.getByTestId("prj-poll");
  await expect(poll).toContainText("Quel matériau ?");

  // Alice votes Alu, Bob votes Acier.
  await poll.getByLabel("Alu").check();
  await poll.getByTestId("prj-poll-vote").click();
  await expect(poll).toContainText("1 votant(s)");
  await expect(poll.getByTestId("prj-poll-mine")).toHaveText("Mon vote : Alu");
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Bob"));
  await poll.getByLabel("Acier").check();
  await poll.getByTestId("prj-poll-vote").click();
  await expect(poll).toContainText("2 votant(s)");
  await expect(poll.getByTestId("prj-poll-count")).toHaveText(["1", "1"]);
  await expect(poll).toContainText("Alice : Alu");
  await expect(poll).toContainText("Bob : Acier");
  // Bob, not the author nor an owner, cannot close it.
  await expect(poll.getByRole("button", { name: "Clore le sondage" })).toHaveCount(0);

  // Files: the page in discussion/, one file per vote.
  expect(await readOpfs(page, "discussion/Materiau.md")).toBe(TEXT);
  expect(JSON.parse(await readOpfs(page, ".cadycam/polls/frame/Alice.json")).choices).toEqual(["Alu"]);
  expect(JSON.parse(await readOpfs(page, ".cadycam/polls/frame/Bob.json")).choices).toEqual(["Acier"]);
  expect((await readOpfs(page, ".cadycam/polls/frame/voters.txt")).trim().split("\n")).toEqual(["Alice", "Bob"]);

  // Read again from the folder: the same results.
  await page.evaluate(async (url) => {
    const M = (await import(/* @vite-ignore */ url)) as Store;
    await M.refresh();
  }, storeUrl);
  await expect(poll.getByTestId("prj-poll-count")).toHaveText(["1", "1"]);

  // Comment thread of the page, then Alice closes the poll.
  await pg.getByTestId("prj-thread").locator("input, textarea").first().fill("Je préfère l'acier");
  await pg.getByTestId("prj-thread").getByRole("button").last().click();
  await expect(pg.getByTestId("prj-thread")).toContainText("Je préfère l'acier");
  await page.evaluate(async () => (await import("/src/profile.ts")).setUserName("Alice"));
  await poll.getByRole("button", { name: "Clore le sondage" }).click();
  await expect(poll).toContainText("clos");
  await expect(poll.getByTestId("prj-poll-vote")).toHaveCount(0);
  await expect(poll.getByTestId("prj-poll-change")).toHaveCount(0);
  expect(JSON.parse(await readOpfs(page, ".cadycam/polls/frame/_closed.json")).by).toBe("Alice");
  expect(errors).toEqual([]);
});
