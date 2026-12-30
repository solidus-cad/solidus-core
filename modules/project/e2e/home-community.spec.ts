import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Community projects on the Home tab (lot 6), against a real server (wt-server-collab, migration 060) where the
 * official projects were made by scripts/seed-official-projects.ts: COLLAB_TOKENS names the JSON file
 * { url, tokens: { alice, bob, carol } } of that server; skipped without it.
 *
 * Signed in, Carol sees the cards (official badge, progress, participants), joins « Side channel pump »: the project
 * opens in the default folder with its main assembly, « Propose a change » shown with a halo. Without account: the
 * cards and « Sign in to take part », no Join. Server out of reach: one short line, the rest of the Home tab intact.
 * « All public projects » opens the Project tab on the list of public projects. Screenshot: SHOTS (folder).
 */

const tokensFile = process.env.COLLAB_TOKENS;
const shots = process.env.SHOTS;

async function open(browser: Browser, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    // The Home tab is not shown to automated browsers unless asked.
    localStorage.setItem("cad.home.test", "1");
    const w = window as unknown as Record<string, unknown>;
    const granted = (h: FileSystemHandle) => Object.assign(h, { queryPermission: async () => "granted", requestPermission: async () => "granted" });
    w.showDirectoryPicker = async () => granted(await navigator.storage.getDirectory());
    w.showSaveFilePicker = async (o: { suggestedName?: string }) => (await navigator.storage.getDirectory()).getFileHandle(o.suggestedName ?? "doc", { create: true });
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const n of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(n, { recursive: true });
  });
  return page;
}

const access = (page: Page, url: string, token: string | null) =>
  page.evaluate(
    async ({ url, token }) => {
      const host = await import("/src/host.ts");
      host.setLibraryAccess({ url, accessToken: () => token });
    },
    { url, token },
  );

async function api<T>(url: string, token: string, method: string, p: string): Promise<T> {
  const r = await fetch(url + p, { method, headers: { authorization: `Bearer ${token}` } });
  return (await r.json().catch(() => ({}))) as T;
}

test.describe("community projects on the Home tab", () => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const env = () => JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string; carol?: string } };

  test("signed in: official cards, Join opens the project and its assembly, « Propose a change » in front", async ({ browser }) => {
    const { url, tokens } = env();
    const token = tokens.carol ?? tokens.bob;
    // Carol leaves the pump if an earlier run made her join (the test starts from a newcomer).
    const list = await (await fetch(`${url}/projects/community?official=1&lang=fr`)).json() as { projects: { id: string; name: string }[] };
    const pump = list.projects.find((p) => p.name === "Pompe à canal latéral");
    test.skip(!pump, "official projects not seeded (scripts/seed-official-projects.ts)");
    const st = await api<{ me: { name: string } | null; members: { userId?: string; name: string }[] }>(url, token, "GET", `/projects/${pump!.id}`);
    const me = st.me ? st.members.find((m) => m.name === st.me!.name) : null;
    if (me?.userId) await api(url, token, "DELETE", `/projects/${pump!.id}/members/${me.userId}`);

    const errors: string[] = [];
    const page = await open(browser, errors);
    await access(page, url, token);
    const section = page.getByTestId("prj-community");
    await expect(section).toBeVisible();
    await expect(section.locator(".prj-community-card")).toHaveCount(list.projects.length);
    await expect(section.getByTestId("prj-community-official").first()).toHaveText("officiel");
    const card = section.locator(`[data-project="${pump!.id}"]`);
    await expect(card).toContainText("participants : 1");
    await expect(card).toContainText("tâches ouvertes : 3");
    await expect(card.getByTestId("prj-community-join")).toBeVisible();
    await expect(card.getByTestId("prj-community-fork")).toBeVisible();
    await expect(section.getByTestId("prj-community-signin")).toHaveCount(0);
    await section.scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({ path: path.join(shots, "lot6-accueil.png") });

    await card.getByTestId("prj-community-join").click();
    // The Home tab gives way to the main assembly of the project, with « Propose a change » in front.
    await expect(page.getByTestId("prj-edit-banner")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("prj-edit-spotlight")).toBeVisible();
    await expect(page.getByTestId("prj-edit-propose")).toHaveClass(/home-halo/);
    // The parts of the assembly are rebuilt from the project (no mesh in a version) and shown.
    await expect(page.locator(".statusbar")).not.toContainText(" 0 k triangles", { timeout: 90_000 });
    await expect(page.locator(".statusbar")).toContainText(/[1-9][\d.,]* k triangles/, { timeout: 90_000 });
    if (shots) await page.screenshot({ path: path.join(shots, "lot6-rejoint.png") });
    const after = await api<{ me: { role: string } | null }>(url, token, "GET", `/projects/${pump!.id}`);
    expect(after.me?.role).toBe("contributor");
    // Counted by the server: one more participant.
    const again = await (await fetch(`${url}/projects/community?official=1`)).json() as { projects: { id: string; members: number }[] };
    expect(again.projects.find((p) => p.id === pump!.id)!.members).toBe(2);
    expect(errors).toEqual([]);
  });

  test("without account: the cards and « Sign in to take part », no Join; All public projects opens the Project tab", async ({ browser }) => {
    const { url, tokens } = env();
    const errors: string[] = [];
    const page = await open(browser, errors);
    const asked: string[] = [];
    await page.exposeFunction("__signIn", () => void asked.push("signIn"));
    await page.evaluate(async () => {
      const host = await import("/src/host.ts");
      host.registerModuleAction("account.signIn", () => (window as unknown as { __signIn(): void }).__signIn());
    });
    await access(page, url, null);
    const section = page.getByTestId("prj-community");
    await expect(section.locator(".prj-community-card").first()).toBeVisible();
    await expect(section.getByTestId("prj-community-join")).toHaveCount(0);
    const signIn = section.getByTestId("prj-community-signin");
    await expect(signIn).toContainText("Un compte gratuit suffit");
    await signIn.getByRole("button", { name: "Se connecter pour participer" }).click();
    expect(asked).toEqual(["signIn"]);

    // Signed in afterwards: All public projects → Project tab, list of public projects.
    await access(page, url, tokens.bob);
    await section.getByTestId("prj-community-all").click();
    // The list of the panel gives the names as their owner typed them.
    await expect(page.getByTestId("prj-online-list")).toContainText("Side channel pump", { timeout: 15_000 });
    expect(errors).toEqual([]);
  });

  test("server out of reach: one short line, the Home tab intact", async ({ browser }) => {
    const errors: string[] = [];
    const page = await open(browser, errors);
    await access(page, "http://127.0.0.1:9", "t");
    await expect(page.getByTestId("prj-community-offline")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".home-tiles")).toBeVisible();
    await expect(page.locator(".home-view")).toContainText("Pièce");
    expect(errors).toEqual([]);
  });
});
