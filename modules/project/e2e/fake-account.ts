import type { Page } from "@playwright/test";

/**
 * A signed-in account for the tests of local projects: creating a project needs one (store.ts, `accountToCreate`).
 * Its server is a path of the page's own origin answered here (empty lists), so nothing goes out and the console
 * stays clean. Tests against a real server sign in with their own tokens instead.
 */
export async function fakeAccount(page: Page): Promise<void> {
  await page.route("**/__e2e-account/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ invitations: [], projects: [], items: [] }) }));
  await page.evaluate(async () => {
    const host = await import("/src/host.ts");
    host.setLibraryAccess({ url: `${location.origin}/__e2e-account`, accessToken: () => "e2e-token" });
  });
}
