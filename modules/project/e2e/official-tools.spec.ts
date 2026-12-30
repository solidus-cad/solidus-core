import { readFileSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * Lot 10: Premium tools offered in the official projects of the team, against a real server (wt-server-collab,
 * migration 060, official projects made by scripts/seed-official-projects.ts): COLLAB_TOKENS names the JSON file
 * { url, tokens: { alice, bob, carol } } of that server; skipped without it.
 *
 * A free account (license that grants nothing, a Premium test button in the Tools tab): the button shows its lock and
 * does nothing. Carol joins « Pompe à canal latéral » (official) from the Home tab: the status bar says the Premium
 * tools are offered, the button has no lock and runs. The Home card says « Tous les outils offerts ». Then « Faire ma
 * copie du projet » (fork, Project tab): the copy is a project of its own, the message says so, the button is locked
 * again.
 */

const tokensFile = process.env.COLLAB_TOKENS;

async function open(browser: Browser, errors: string[]): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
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

/** Free account: a license that grants nothing paid; a Premium button « Outil premium e2e » in the Tools tab. */
async function freeAccountWithPremiumButton(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const L = await import("/src/license.ts");
    L.setLicenseBackend({
      provider: { kind: "closed", can: () => false, decide: () => ({ granted: false, reason: "no-license" }), require: () => undefined, onChange: () => () => undefined },
      hasPremiumPlan: () => false,
    });
    const T = await import("/src/plugins/tools.ts");
    const w = window as unknown as { __premiumRuns: number };
    w.__premiumRuns = 0;
    T.toolRegistry.add({
      id: "e2e.premium",
      group: "calc",
      label: () => "Outil premium e2e",
      icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/></svg>',
      order: 999,
      needs: "e2e-premium",
      run: () => void w.__premiumRuns++,
    });
  });
}

const runs = (page: Page) => page.evaluate(() => (window as unknown as { __premiumRuns: number }).__premiumRuns);

async function premiumButton(page: Page) {
  await page.getByRole("tab", { name: "Outils", exact: true }).click();
  const b = page.locator("button.ribbon-btn", { hasText: "Outil premium e2e" });
  await expect(b).toBeVisible();
  return b;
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

test.describe("Premium tools offered in the official projects", () => {
  test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
  const env = () => JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string; carol?: string } };

  test("join an official project without subscription: Premium button usable; fork: locked again", async ({ browser }) => {
    const { url, tokens } = env();
    const token = tokens.carol ?? tokens.bob;
    const list = (await (await fetch(`${url}/projects/community?official=1&lang=fr`)).json()) as { projects: { id: string; name: string }[] };
    const pump = list.projects.find((p) => p.name === "Pompe à canal latéral");
    test.skip(!pump, "official projects not seeded (scripts/seed-official-projects.ts)");
    // The server says official in the project view (lot 10), for a reader too.
    const st = await api<{ official?: boolean; me: { name: string } | null; members: { userId?: string; name: string }[] }>(url, token, "GET", `/projects/${pump!.id}`);
    expect(st.official).toBe(true);
    const me = st.me ? st.members.find((m) => m.name === st.me!.name) : null;
    if (me?.userId) await api(url, token, "DELETE", `/projects/${pump!.id}/members/${me.userId}`);

    const errors: string[] = [];
    const page = await open(browser, errors);
    await freeAccountWithPremiumButton(page);
    await access(page, url, token);

    // Home card of an official project: « Tous les outils offerts ».
    const section = page.getByTestId("prj-community");
    const card = section.locator(`[data-project="${pump!.id}"]`);
    await expect(card.getByTestId("prj-community-tools")).toHaveText("Tous les outils offerts");
    await expect(card.getByTestId("prj-community-fork")).toHaveAttribute("title", /projet à part/);

    // Out of any project: locked, the click does nothing.
    await expect(page.getByTestId("prj-official-grant")).toHaveCount(0);
    expect(await page.evaluate(async () => (await import("/src/license.ts")).hasFeature("e2e-premium"))).toBe(false);

    // Join: the main assembly of the official project opens.
    await card.getByTestId("prj-community-join").click();
    await expect(page.getByTestId("prj-edit-banner")).toBeVisible({ timeout: 60_000 });
    const pill = page.getByTestId("prj-official-grant");
    await expect(pill).toBeVisible({ timeout: 15_000 });
    await expect(pill).toContainText("Outils Premium offerts");
    await expect(pill).toHaveAttribute("title", /projet officiel/);

    const b = await premiumButton(page);
    await expect(b).not.toContainText("🔒");
    await expect(b).not.toHaveClass(/locked/);
    await expect(b.locator(".feature-note")).toHaveAttribute("title", "Offert dans ce projet officiel");
    await b.click();
    expect(await runs(page)).toBe(1);
    // MCP: the project status says so too.
    const status = await page.evaluate(async () => {
      const host = await import("/src/host.ts");
      const tool = host.contributions("aiTools").find((t) => t.id === "project_status")!;
      const out = await tool.run({});
      return JSON.parse((out.content[0] as { text: string }).text) as { official?: boolean; premiumToolsOffered?: boolean };
    });
    expect(status).toMatchObject({ official: true, premiumToolsOffered: true });

    // Fork « Faire ma copie du projet »: a project of its own, not official; the message says so.
    await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
    const fork = page.getByTestId("prj-online-fork");
    await expect(fork).toHaveAttribute("title", /projet à part/);
    await fork.click();
    await expect(page.locator(".statusbar")).toContainText("les outils Premium offerts dans le projet officiel ne s'y appliquent pas", { timeout: 30_000 });
    await expect(pill).toHaveCount(0, { timeout: 15_000 });
    const locked = await premiumButton(page);
    await expect(locked).toContainText("🔒");
    await locked.click();
    expect(await runs(page)).toBe(1);

    // Clean-up: the fork, and Carol leaves the official project (the next run starts from a newcomer).
    const mine = await api<{ projects: { id: string; forkedFrom: string | null; role: string | null }[] }>(url, token, "GET", "/projects?scope=mine");
    for (const p of mine.projects.filter((x) => x.forkedFrom === pump!.id && x.role === "owner")) await api(url, token, "DELETE", `/projects/${p.id}`);
    const after = await api<{ me: { name: string } | null; members: { userId?: string; name: string }[] }>(url, token, "GET", `/projects/${pump!.id}`);
    const m = after.me ? after.members.find((x) => x.name === after.me!.name) : null;
    if (m?.userId) await api(url, token, "DELETE", `/projects/${pump!.id}/members/${m.userId}`);
    expect(errors).toEqual([]);
  });
});
