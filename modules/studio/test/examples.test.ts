import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXAMPLE_RECIPE } from "../src/example.ts";
import { buildTimeline } from "../src/player.ts";
import { formatError, parseRecipe, STEP_KINDS, stepKind } from "../src/recipe.ts";

const dir = fileURLToPath(new URL("../examples/", import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith(".cyfilm"));

describe("example recipes", () => {
  it.each(files)("%s is valid, without warnings", (f) => {
    const r = parseRecipe(readFileSync(dir + f, "utf8"));
    if (!r.ok) throw new Error(r.errors.map(formatError).join("\n"));
    expect(r.warnings.map(formatError)).toEqual([]);
    const d = buildTimeline(r.recipe, () => 4).duration;
    expect(d).toBeGreaterThan(10);
    expect(d).toBeLessThan(60);
  });

  it("the main example uses every step kind and is the panel's example", () => {
    const text = readFileSync(dir + "flange.cyfilm", "utf8");
    expect(EXAMPLE_RECIPE).toBe(text);
    const r = parseRecipe(text);
    if (!r.ok) throw new Error("invalid");
    expect(new Set(r.recipe.steps.map(stepKind))).toEqual(new Set(STEP_KINDS));
  });
});
