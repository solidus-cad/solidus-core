import { describe, expect, it } from "vitest";
import { kernelMessageEn } from "../src/kernelMessages.ts";

describe("kernel messages", () => {
  it("translates fixed messages", () => {
    expect(kernelMessageEn("Désignez au moins une arête de la tôle")).toBe("Select at least one edge of the sheet");
    expect(kernelMessageEn("Coin fermé : aucun coin ouvert trouvé entre deux parois")).toBe("Closed corner: no open corner found between two walls");
  });
  it("keeps the values of messages with parameters", () => {
    expect(kernelMessageEn("Segment 3 trop court pour les rayons de pliage")).toBe("Segment 3 too short for the bend radii");
    expect(kernelMessageEn("Fonction inconnue « foo »")).toBe("Unknown feature “foo”");
    expect(kernelMessageEn("Les surfaces ne ferment pas un volume : 4 bord(s) libre(s)")).toBe("The surfaces do not close a volume: 4 free edge(s)");
    expect(kernelMessageEn("Trop de triangles pour un solide (3500000, au plus 3 000 000) : simplifiez d'abord le maillage")).toBe(
      "Too many triangles for a solid (3500000, at most 3,000,000): simplify the mesh first",
    );
  });
  it("translates the mesh-to-solid messages", () => {
    expect(kernelMessageEn("Trop de faces planes pour un solide (plus de 20 000) : simplifiez d'abord le maillage")).toBe(
      "Too many planar faces for a solid (more than 20,000): simplify the mesh first",
    );
    expect(kernelMessageEn("La conversion en solide a échoué : région plane non conforme, réparez ou simplifiez le maillage")).toBe(
      "The conversion to a solid failed: non-conforming planar region, repair or simplify the mesh",
    );
    expect(kernelMessageEn("Le solide obtenu n'est pas valide : réparez ou simplifiez le maillage")).toBe("The resulting solid is not valid: repair or simplify the mesh");
  });
  it("leaves an unknown message unchanged", () => {
    expect(kernelMessageEn("Message inconnu")).toBe("Message inconnu");
  });
});
