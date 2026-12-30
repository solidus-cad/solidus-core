import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

const storeUrl = `/@fs${path.resolve(process.cwd(), "src/ui/store.ts")}`;

/**
 * The project_* AI tools in a browser without File System Access (Firefox): the project lives in the browser's
 * storage, no folder picker exists, and no call may wait for a click. Run with PROJECT_E2E_FIREFOX=1 --project firefox.
 */

async function tool(page: Page, name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; body: Record<string, unknown> }> {
  return page.evaluate(
    async ({ name, args }) => {
      const t = (await import("/src/host.ts")).contributions("aiTools").find((x) => x.id === name)!;
      const r = await Promise.race([t.run(args), new Promise<null>((res) => setTimeout(() => res(null), 10_000))]);
      if (!r) return { error: true, body: { code: "timeout" } };
      return { error: !!r.isError, body: JSON.parse((r.content[0] as { text: string }).text) as Record<string, unknown> };
    },
    { name, args },
  );
}

test("AI tools in the browser's storage: create, add an unsaved part, publish, reopen from the choices", async ({ browser }) => {
  const page = await (await browser.newContext({ locale: "fr-FR" })).newPage();
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("e2e.started")) {
      localStorage.clear();
      sessionStorage.setItem("e2e.started", "1");
    }
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await page.evaluate(async () => {
    document.getElementById("splash")?.remove();
    const root = await navigator.storage.getDirectory();
    for await (const n of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(n, { recursive: true });
    await (await import("/src/profile.ts")).setUserName("Alice");
  });
  expect(await page.evaluate(() => "showDirectoryPicker" in window)).toBe(false);

  await fakeAccount(page); // creating a project needs an account
  const created = await tool(page, "project_open", { create: "Robot" });
  expect(created.body).toMatchObject({ opened: "Robot", status: { storage: "browser-storage" } });
  // A part never saved: written into the project folder of the storage without any dialog.
  await page.evaluate(async () => {
    const S = await import("/src/store.ts");
    S.commit((d) => {
      d.name = "Bride";
      d.features = [{ id: "f1", type: "cylinder", name: "Bride", params: { op: "add", x: "0", y: "0", z: "0", radius: "30", height: "10", axis: "z" } }];
      d.rollback = 1;
    });
  });
  const added = await tool(page, "project_add_document");
  expect(added.body).toMatchObject({ added: { name: "Bride" } });
  expect((await tool(page, "project_publish_version", { message: "v1" })).body).toMatchObject({ published: { message: "v1" } });

  // After F5: the project is among the choices of project_open, opened again by its folder.
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 60_000 });
  await page.evaluate(() => document.getElementById("splash")?.remove());
  await page.evaluate(async (u) => ((await import(/* @vite-ignore */ u)) as typeof import("../src/ui/store.ts")).closeProject(), storeUrl);
  const choices = await tool(page, "project_open");
  expect(choices.body).toMatchObject({ code: "choose" });
  const folders = (choices.body.choices as { folders?: string[] }).folders ?? [];
  expect(folders.length).toBe(1);
  expect((await tool(page, "project_open", { folder: folders[0] })).body).toMatchObject({ opened: "Robot" });
  expect((await tool(page, "project_history", { document: "Bride" })).body).toMatchObject({ versions: [{ message: "v1" }] });
});
