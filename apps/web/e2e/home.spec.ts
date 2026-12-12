import { expect, test, type Page } from "@playwright/test";

/** Home tab: shown at each opening (asked for under automation with `cad.home.test`), `openings` = previous openings. */
const open = async (page: Page, openings = 0, extra: Record<string, string> = {}) => {
  await page.addInitScript(
    ([n, more]) => {
      if (window !== window.top) return;
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.clear();
      localStorage.setItem("cad.lang", "fr");
      localStorage.setItem("cad.home.test", "1");
      if (n) localStorage.setItem("cad.home.openings", String(n));
      for (const [k, v] of Object.entries(more)) localStorage.setItem(k, v);
    },
    [openings, extra] as const,
  );
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
};

test("home: first opening, examples open, a new document leaves it, the icon brings it back", async ({ page }) => {
  await open(page);
  const home = page.locator(".home-view");
  await expect(home).toBeVisible();
  // No modal at the first opening, no question; examples unfolded (fewer than 5 recent files); first steps offered.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(home.locator(".home-question")).toHaveCount(0);
  await expect(home.locator(".home-examples")).toHaveAttribute("open", "");
  await expect(home.getByText("Premiers pas")).toBeVisible();
  await expect(home.getByText("STEP, STL, autres logiciels")).toBeVisible();

  // Open-source explanation.
  await home.locator(".home-os-chip").click();
  const os = page.getByRole("dialog", { name: "Solidus est open source" });
  await expect(os).toBeVisible();
  await os.getByRole("button", { name: "Compris" }).click();
  await expect(os).toHaveCount(0);

  await home.getByRole("button", { name: /Nouvel assemblage/ }).click();
  await expect(home).toHaveCount(0);
  await expect(page.locator(".doc-tab.active .doc-tab-name")).toHaveText(/Assemblage/);

  const homeTab = page.getByRole("tab", { name: "Accueil" });
  await homeTab.click();
  await expect(page.locator(".home-view")).toBeVisible();
  await expect(page.locator(".doc-tab.active")).toHaveCount(0); // no document tab looks active
  await page.locator(".doc-tab", { hasText: "Pièce" }).first().click();
  await expect(page.locator(".home-view")).toHaveCount(0);

  // File › Home.
  await page.getByRole("button", { name: "Fichier" }).click();
  await page.locator(".menu-popup").getByRole("button", { name: "Accueil", exact: true }).click();
  await expect(page.locator(".home-view")).toBeVisible();
});

test("home: the name is asked at the second opening, Later puts it off", async ({ page }) => {
  await open(page, 1);
  const q = page.locator(".home-question");
  await expect(q).toContainText("Comment vous appeler ?");
  await q.getByRole("button", { name: "Plus tard" }).click();
  await expect(q).toHaveCount(0);

  // Next opening: asked again, answered.
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await expect(q).toContainText("Comment vous appeler ?");
  await q.getByRole("textbox").fill("Ada Lovelace");
  await q.getByRole("button", { name: "OK" }).click();
  await expect(q).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await expect(page.locator(".home-view")).toBeVisible();
  await expect(q).toHaveCount(0);
});

test("home: from the sixth opening, a tip and no question", async ({ page }) => {
  await open(page, 5);
  const home = page.locator(".home-view");
  await expect(home.locator(".home-tip .tip-card")).toBeVisible();
  await expect(home.locator(".home-question")).toHaveCount(0);
  await expect(home.getByText("Premiers pas")).toHaveCount(0);
});

test("home: stays closed under automation unless asked", async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top || sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });
  await expect(page.locator(".home-view")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Accueil" })).toBeVisible();
});
