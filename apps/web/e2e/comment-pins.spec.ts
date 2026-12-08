import { expect, test } from "@playwright/test";

test("comment pinned on a face: pin in the view, follows the model, links with the Comments tab", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("cad.lang", "fr");
  });
  await page.goto("/");
  const status = page.locator(".statusbar");
  await expect(status).toContainText("Prêt", { timeout: 30_000 });

  // Box whose width is the parameter P1 = 100.
  await page.locator(".tree-section-title", { hasText: "Paramètres" }).click();
  await page.getByRole("button", { name: "+ Ajouter un paramètre" }).click();
  await page.getByLabel("Expression").fill("100");
  await page.getByLabel("Expression").press("Enter");
  await page.getByRole("button", { name: "Boîte" }).click();
  await page.locator(".property-panel").getByLabel("Largeur (X)").fill("P1");
  await page.getByRole("button", { name: "✓ Valider" }).click();
  await expect(status).toContainText("Volume 240 cm³");

  // Comment pinned on the face at the center of the view.
  await page.getByRole("tab", { name: "Commentaires" }).click();
  await page.getByPlaceholder("Écrire un commentaire…").fill("Vérifier la planéité");
  await page.getByRole("button", { name: "Épingler", exact: true }).click();
  await expect(page.locator(".pin-hint")).toBeVisible();
  const view = (await page.locator(".viewport").boundingBox())!;
  await page.mouse.click(view.x + view.width / 2, view.y + view.height / 2);
  await expect(page.locator(".pin-hint")).toHaveCount(0);
  await expect(page.locator(".comment-pin-pending")).toContainText("Épinglé sur le modèle");
  await expect(page.locator(".comment-pin3d.pending")).toBeVisible();
  await page.getByRole("button", { name: "Ajouter" }).click();

  const pin = page.locator(".comment-pin3d");
  await expect(pin).toHaveCount(1);
  await expect(pin).toHaveText("1");
  await expect(pin).not.toHaveClass(/lost/);
  await expect(page.locator(".comment .comment-pin")).toContainText("1");

  // Width changed upstream: the pin follows its face (still found, not lost).
  await page.getByRole("tab", { name: "Arborescence" }).click();
  // The tree is mounted again: the Parameters section is folded.
  await page.locator(".tree-section-title", { hasText: "Paramètres" }).click();
  await page.getByLabel("Expression").fill("150");
  await page.getByLabel("Expression").press("Enter");
  await expect(status).toContainText("Volume 360 cm³");
  await expect(pin).toHaveCount(1);
  await expect(pin).not.toHaveClass(/lost/);

  // Click on the pin: the Comments tab opens on its comment.
  await pin.click();
  await expect(page.getByRole("tab", { name: "Commentaires" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".comment", { hasText: "Vérifier la planéité" })).toBeVisible();

  // Target of the comment: the pin blinks while the model is see-through, then back to normal.
  await page.getByRole("tab", { name: "Commentaires" }).click();
  await page.getByRole("button", { name: "Localiser dans la vue 3D" }).click();
  await expect(pin).toHaveClass(/locating/);
  await expect(pin).not.toHaveClass(/locating/, { timeout: 6000 });

  // Pins hidden then shown again from the view tools.
  const toggle = page.getByTitle("Afficher / masquer les commentaires épinglés");
  await toggle.click();
  await expect(pin).toHaveCount(0);
  await toggle.click();
  await expect(pin).toHaveCount(1);

  // Pin removed from the comment menu: the comment stays, without a pin.
  await page.locator(".comment", { hasText: "Vérifier la planéité" }).click({ button: "right" });
  await page.getByText("Retirer l'épingle").click();
  await expect(pin).toHaveCount(0);
  await expect(page.locator(".comment", { hasText: "Vérifier la planéité" })).toBeVisible();
  await expect(toggle).toHaveCount(0);

  await page.screenshot({ path: process.env.SHOT_PINS ?? "test-results/comment-pins.png" });
  expect(errors).toEqual([]);
});
