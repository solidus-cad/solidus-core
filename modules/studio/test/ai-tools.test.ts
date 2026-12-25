import { describe, expect, it } from "vitest";
import { studioAiTools } from "../src/ai-tools.ts";
import { EXAMPLE_RECIPE } from "../src/example.ts";

const tool = (name: string) => studioAiTools.find((t) => t.spec.name === name)!;
const json = (o: { content: { type: string; text?: string }[] }) => JSON.parse(o.content[0]!.text!);

describe("AI tools of the studio", () => {
  it("offers validate, play and record with the recipe schema", () => {
    expect(studioAiTools.map((t) => t.spec.name)).toEqual(["film_validate", "film_play", "film_record"]);
    for (const t of studioAiTools) expect((t.spec.input_schema as { required: string[] }).required).toContain("recipe");
  });

  it("validates the example recipe and reports errors with their step", async () => {
    const ok = json(await tool("film_validate").run({ recipe: EXAMPLE_RECIPE }));
    expect(ok.ok).toBe(true);
    expect(ok.warnings).toEqual([]);
    expect(ok.duration).toBeGreaterThan(8);
    const bad = await tool("film_validate").run({ recipe: { format: "cadycam.film", version: 1, steps: [{ wait: 10 }, { orbit: {} }] } });
    expect(bad.isError).toBe(true);
    expect(json(bad).errors.join(" ")).toMatch(/step 1/);
  });

  it("refuses to play or record an invalid recipe before touching the application", async () => {
    for (const name of ["film_play", "film_record"]) {
      const out = await tool(name).run({ recipe: "{" });
      expect(out.isError).toBe(true);
      expect(json(out).ok).toBe(false);
    }
  });
});
