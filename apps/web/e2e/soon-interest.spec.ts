import { expect, test } from "@playwright/test";

/** Greyed "Coming soon" tabs and tools: bubble, "I'm interested" with its count, "Notify me by e-mail" (server stubbed). */
test("fonctions à venir : bulle, vote, compteur, e-mail", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const votes: unknown[] = [];
  const mails: unknown[] = [];
  await page.route("https://api.test/feature-interest", async (route) => {
    if (route.request().method() === "POST") {
      votes.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { ok: true, count: 13 } });
    }
    return route.fulfill({ json: { counts: { mesh: 12, gears: 3 } } });
  });
  await page.route("https://api.test/early-access", async (route) => {
    mails.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { ok: true } });
  });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  await expect(page.locator(".statusbar")).toContainText("Prêt", { timeout: 30_000 });

  // Open source build: no server, the bubble points to GitHub.
  await page.locator('.ribbon-tabs [data-tab="soon:mesh"]').click();
  await expect(page.locator(".soon-bubble")).toContainText("Le demander sur GitHub");
  await page.keyboard.press("Escape");
  await expect(page.locator(".soon-bubble")).toHaveCount(0);

  // Official build: server of the account module.
  await page.evaluate(async () => {
    const host = (await import(/* @vite-ignore */ "/src/host.ts")) as typeof import("../src/host.ts");
    host.setLibraryAccess({ url: "https://api.test", accessToken: () => null });
  });
  await page.locator('.ribbon-tabs [data-tab="soon:mesh"]').click();
  const bubble = page.locator(".soon-bubble");
  await expect(bubble).toContainText("Maillage");
  await expect(bubble).toContainText("Intéressés : 12");
  await page.screenshot({ path: process.env.SHOT_SOON ?? "test-results/soon-bubble.png" });
  await bubble.getByRole("button", { name: "Ça m'intéresse" }).click();
  await expect(bubble.getByRole("button", { name: "✓ Intérêt noté" })).toBeDisabled();
  await expect(bubble).toContainText("Intéressés : 13");
  expect(votes).toEqual([expect.objectContaining({ feature: "mesh", source: "web", locale: "fr" })]);

  await bubble.getByRole("button", { name: "Être prévenu par e-mail" }).click();
  await bubble.getByPlaceholder("Votre adresse e-mail").fill("camille@example.test");
  await bubble.getByRole("button", { name: "Me prévenir" }).click();
  await expect(bubble).toContainText("C'est noté");
  expect(mails).toEqual([{ email: "camille@example.test", locale: "fr", source: "app", feature: "mesh", featureLabel: "Maillage" }]);
  await page.screenshot({ path: process.env.SHOT_SOON2 ?? "test-results/soon-bubble-sent.png" });

  // Outside click closes; the tick stays after a reload.
  await page.mouse.click(700, 500);
  await expect(bubble).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("solidus.soonVotes"))).toBe('["mesh"]');
  expect(errors).toEqual([]);
});
