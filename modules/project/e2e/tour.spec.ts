import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { fakeAccount } from "./fake-account.ts";

/**
 * Guided tour « Working together » (lot 7), from end to end.
 * Without account nor server: Help › Guided tours › Working together, the ten steps (text in the middle when the element
 * is not on screen, « Show me » opens the Project tab), Back, the closing card and « Create my project ». Offered once
 * at the first opening of the Project tab (« Later »), never again.
 * With an account (COLLAB_TOKENS, server with the official projects): link of the Home tab section, first Join offers
 * the tour, the bubbles point at the real « Propose a change » banner, the sections of the Project tab and the Help
 * menu, never over their target nor out of the window. Screenshots: SHOTS (folder), lot7-*.png.
 */

const tokensFile = process.env.COLLAB_TOKENS;
const shots = process.env.SHOTS;

async function open(browser: Browser, errors: string[], opts: { home?: boolean } = {}): Promise<Page> {
  const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((home) => {
    if (sessionStorage.getItem("init")) return;
    sessionStorage.setItem("init", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
    // Offers of the tour are made to automated browsers only when asked.
    localStorage.setItem("cad.tour.test", "1");
    if (home) localStorage.setItem("cad.home.test", "1");
    const w = window as unknown as Record<string, unknown>;
    const granted = (h: FileSystemHandle) => Object.assign(h, { queryPermission: async () => "granted", requestPermission: async () => "granted" });
    w.showDirectoryPicker = async () => granted(await navigator.storage.getDirectory());
    w.showSaveFilePicker = async (o: { suggestedName?: string }) => (await navigator.storage.getDirectory()).getFileHandle(o.suggestedName ?? "doc", { create: true });
  }, !!opts.home);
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

/** The bubble is inside the window and does not cover its target (when there is one). */
async function checkBubble(page: Page, name?: string): Promise<boolean> {
  const bubble = page.getByTestId("prj-tour");
  await expect(bubble).toBeVisible();
  await page.waitForTimeout(250);
  const b = (await bubble.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(vp.width);
  expect(b.y + b.height).toBeLessThanOrEqual(vp.height);
  const spot = page.locator(".prj-tour .tour-spot");
  const has = (await spot.count()) > 0;
  if (has) {
    const s = (await spot.boundingBox())!;
    const overlap = Math.max(0, Math.min(b.x + b.width, s.x + s.width) - Math.max(b.x, s.x)) * Math.max(0, Math.min(b.y + b.height, s.y + s.height) - Math.max(b.y, s.y));
    // A tall target (a whole section) may be partly covered; a button never.
    if (s.height < 200) expect(overlap).toBe(0);
  }
  if (shots && name) await page.screenshot({ path: path.join(shots, `lot7-${name}.png`) });
  return has;
}

const next = (page: Page) => page.getByTestId("prj-tour-next").click();
const step = (page: Page) => page.getByTestId("prj-tour").getAttribute("data-step");

test.describe("guided tour « Working together »", () => {
  test("without account: Help menu, ten steps, Show me, Back, closing card, Create my project asks for an account; offered once", async ({ browser }) => {
    const errors: string[] = [];
    const page = await open(browser, errors);
    const bubble = page.getByTestId("prj-tour");

    // Offered at the first opening of the Project tab, « Later » puts it away for good.
    await page.getByRole("tab", { name: "Projet", exact: true }).last().click();
    await expect(bubble).toHaveAttribute("data-step", "intro");
    await expect(bubble).toContainText("Travailler à plusieurs");
    await checkBubble(page, "0-proposee");
    await bubble.getByRole("button", { name: "Plus tard" }).click();
    await expect(bubble).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("cad.tour.project"))).toBe("1");

    // Help › Guided tours › Working together.
    await page.locator('[data-menu="menu.help"]').click();
    await page.getByRole("button", { name: "Visites guidées" }).hover();
    await expect(page.getByRole("button", { name: "Première pièce" })).toBeVisible();
    await page.getByRole("button", { name: "Travailler à plusieurs" }).click();
    await expect(bubble).toHaveAttribute("data-step", "what");
    await expect(bubble).toContainText("Étape 1 sur 11");
    await expect(bubble).toContainText("Un projet, c'est quoi ?");
    expect(await checkBubble(page, "1-projet")).toBe(false);

    // Join: no server configured, the Project tab (New project) is the place.
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "join");
    await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(1); // the tab is open: « New project » pointed at
    await checkBubble(page, "2-rejoindre-sans-serveur");
    await page.getByTestId("prj-tour-back").click();
    await expect(bubble).toHaveAttribute("data-step", "what");
    await next(page);

    // No project: the steps on the document show their text in the middle with « Show me ».
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "official");
    await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(0);
    await expect(page.getByTestId("prj-tour-show")).toBeVisible();
    await page.getByTestId("prj-tour-show").click();
    for (const s of ["propose", "send", "vote", "tasks", "discuss", "wiki", "invite"]) {
      await next(page);
      expect(await step(page)).toBe(s);
      await checkBubble(page);
    }
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "help");
    await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(1); // the Help menu
    await checkBubble(page, "10-aide");
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "done");
    await expect(bubble).toContainText("Et maintenant ?");
    await expect(page.getByTestId("prj-tour-join")).toBeVisible();
    await checkBubble(page, "11-et-maintenant");

    // Create my project without an account: the tour closes, nothing is created, the account is asked for.
    await page.getByTestId("prj-tour-create").click();
    await expect(bubble).toHaveCount(0);
    await expect(page.locator(".statusbar")).toContainText("Créer un projet demande un compte cadycam");
    await expect(page.getByTestId("prj-new-account")).toBeVisible();
    // Signed in: the project is created (folder of the browser here).
    await fakeAccount(page);
    await page.getByTestId("prj-new").click();
    await expect(page.locator(".prj-pane .prj-title")).toContainText("Mon projet", { timeout: 15_000 });

    // Button of the Project tab: the tour again, from its first step; no new offer.
    await page.getByTestId("prj-tour-open").click();
    await expect(bubble).toHaveAttribute("data-step", "what");
    await bubble.getByRole("button", { name: "Quitter la visite" }).click();
    await expect(bubble).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("with an account: Home tab link, first Join offers the tour, bubbles on the real elements", async ({ browser }) => {
    test.skip(!tokensFile, "COLLAB_TOKENS: file of the collaborative e2e server");
    const { url, tokens } = JSON.parse(readFileSync(tokensFile!, "utf8")) as { url: string; tokens: { alice: string; bob: string } };
    const list = (await (await fetch(`${url}/projects/community?official=1&lang=fr`)).json()) as { projects: { id: string; name: string }[] };
    const cardan = list.projects.find((p) => p.name === "Double cardan");
    test.skip(!cardan, "official projects not seeded (scripts/seed-official-projects.ts)");
    // Alice leaves the project if an earlier run made her join (the test starts from a newcomer).
    const h = { authorization: `Bearer ${tokens.alice}` };
    const st = (await (await fetch(`${url}/projects/${cardan!.id}`, { headers: h })).json()) as { me: { name: string } | null; members: { userId?: string; name: string }[] };
    const me = st.me ? st.members.find((m) => m.name === st.me!.name) : null;
    if (me?.userId) await fetch(`${url}/projects/${cardan!.id}/members/${me.userId}`, { method: "DELETE", headers: h });

    const errors: string[] = [];
    const page = await open(browser, errors, { home: true });
    await access(page, url, tokens.alice);
    const bubble = page.getByTestId("prj-tour");
    const section = page.getByTestId("prj-community");
    await expect(section.locator(".prj-community-card").first()).toBeVisible({ timeout: 15_000 });

    // Link of the section: the tour starts; step 2 points at a Join button of the Home tab.
    await section.getByTestId("prj-community-tour").click();
    await expect(bubble).toHaveAttribute("data-step", "what");
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "join");
    await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(1);
    await checkBubble(page, "2-rejoindre");
    await bubble.getByRole("button", { name: "Quitter la visite" }).click();
    // Started once: the Join below does not offer it again; the offer is checked on a fresh profile.
    await page.evaluate(() => localStorage.removeItem("cad.tour.project"));

    // First Join: the project opens, the tour is offered once.
    await section.locator(`[data-project="${cardan!.id}"]`).getByTestId("prj-community-join").click();
    await expect(page.getByTestId("prj-edit-banner")).toBeVisible({ timeout: 90_000 });
    await expect(bubble).toHaveAttribute("data-step", "intro", { timeout: 15_000 });
    await bubble.getByRole("button", { name: "Commencer" }).click();
    await expect(bubble).toHaveAttribute("data-step", "what");
    await next(page);
    await next(page);
    // Official version / My working copy: the banner of the document.
    await expect(bubble).toHaveAttribute("data-step", "official");
    await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(1);
    await checkBubble(page, "3-version-officielle");
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "propose");
    await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(1);
    await checkBubble(page, "4-proposer");
    await next(page);
    // Send: the copy is not open yet, the Project tab has its own button.
    await expect(bubble).toHaveAttribute("data-step", "send");
    await checkBubble(page, "5-envoyer");
    for (const [s, shot] of [
      ["vote", "6-voter"],
      ["tasks", "7-taches"],
      ["discuss", "8-discussion"],
      ["wiki", "8b-wiki"],
      ["invite", "9-inviter"],
    ] as const) {
      await next(page);
      await expect(bubble).toHaveAttribute("data-step", s);
      if (!(await page.locator(".prj-tour .tour-spot").count()) && (await page.getByTestId("prj-tour-show").count())) await page.getByTestId("prj-tour-show").click();
      if (s !== "invite") await expect(page.locator(".prj-tour .tour-spot")).toHaveCount(1);
      await checkBubble(page, shot);
    }
    await next(page);
    await next(page);
    await expect(bubble).toHaveAttribute("data-step", "done");
    // Join an official project: back to the Home tab section.
    await page.getByTestId("prj-tour-join").click();
    await expect(bubble).toHaveCount(0);
    await expect(section).toBeInViewport({ timeout: 10_000 });
    expect(errors).toEqual([]);
  });
});
