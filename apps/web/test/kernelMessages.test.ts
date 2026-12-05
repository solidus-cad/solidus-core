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
  });
  it("leaves an unknown message unchanged", () => {
    expect(kernelMessageEn("Message inconnu")).toBe("Message inconnu");
  });
});
