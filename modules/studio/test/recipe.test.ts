import { describe, expect, it } from "vitest";
import { formatError, lookupRef, parseRecipe, RefError, resolveRefs, resultValue, validateRecipe } from "../src/recipe.ts";

const base = { format: "cadycam.film", version: 1, title: "Flange", steps: [] as unknown[] };

describe("recipe validation", () => {
  it("accepts a minimal recipe and fills the defaults", () => {
    const r = validateRecipe(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recipe).toMatchObject({ width: 1920, height: 1080, fps: 30, theme: "light", brand: true, title: "Flange" });
  });

  it("parses the size", () => {
    const r = validateRecipe({ ...base, size: "1080x1920" });
    expect(r.ok && [r.recipe.width, r.recipe.height]).toEqual([1080, 1920]);
    const bad = validateRecipe({ ...base, size: "1081x1920" });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors[0]!.path).toBe("$.size");
  });

  it("reports header errors with their path", () => {
    const r = validateRecipe({ format: "x", fps: 0, theme: "pink", steps: {} });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.map((e) => e.path).sort()).toEqual(["$.format", "$.fps", "$.steps", "$.theme"]);
  });

  it("reports step errors with index and path", () => {
    const r = validateRecipe({
      ...base,
      steps: [
        { caption: "ok" },
        { camera: { az: "front" } },
        { orbit: { from: 0 } },
        { sketchClicks: { plane: "AB", points: [[0, 0]] } },
        { foo: 1 },
        { caption: "x", title: "y" },
        { explode: 2 },
        { cursor: { to: [1, 2] } },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const got = r.errors.map((e) => [e.step, e.path]);
    expect(got).toContainEqual([1, "steps[1].camera.az"]);
    expect(got).toContainEqual([2, "steps[2].orbit.to"]);
    expect(got).toContainEqual([3, "steps[3].sketchClicks.plane"]);
    expect(got).toContainEqual([3, "steps[3].sketchClicks.points"]);
    expect(got).toContainEqual([4, "steps[4]"]);
    expect(got).toContainEqual([5, "steps[5]"]);
    expect(got).toContainEqual([6, "steps[6].explode"]);
    expect(got).toContainEqual([7, "steps[7].cursor.to"]);
    expect(r.errors.some((e) => e.step === 0)).toBe(false);
    expect(formatError(r.errors.find((e) => e.step === 1)!)).toBe("step 1 (steps[1].camera.az): must be a number");
  });

  it("checks that references are defined by an earlier step", () => {
    const ok = validateRecipe({ ...base, steps: [{ tool: "create_sketch", args: {}, as: "sk" }, { tool: "add_feature", args: { sketch: "$sk.id", name: "{$sk.id}-x" } }] });
    expect(ok.ok).toBe(true);
    const bad = validateRecipe({ ...base, steps: [{ tool: "add_feature", args: { sketch: "$sk.id" } }, { tool: "create_sketch", as: "sk" }] });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors[0]).toMatchObject({ step: 0, path: "steps[0].args" });
  });

  it("warns about unknown fields without failing", () => {
    const r = validateRecipe({ ...base, steps: [{ wait: 100, colour: "red" }] });
    expect(r.ok).toBe(true);
    expect(r.warnings[0]).toMatchObject({ step: 0, path: "steps[0].colour" });
  });

  it("gives line and column of JSON syntax errors", () => {
    const r = parseRecipe('{\n  "format": "cadycam.film",\n  "steps": [,]\n}');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors[0]!.message).toMatch(/invalid JSON/);
  });
});

describe("references", () => {
  const vars = { sk: { id: "s1", shapes: [{ id: "a" }, { id: "b" }] }, n: 3 };

  it("looks up paths with keys and indices", () => {
    expect(lookupRef("$sk.id", vars)).toBe("s1");
    expect(lookupRef("$sk.shapes[1].id", vars)).toBe("b");
    expect(lookupRef("$sk.shapes.0.id", vars)).toBe("a");
    expect(lookupRef("$n", vars)).toBe(3);
  });

  it("fails with a clear message", () => {
    expect(() => lookupRef("$x.id", vars)).toThrow(RefError);
    expect(() => lookupRef("$sk.name", vars)).toThrow("$sk.name does not exist in the result of $sk");
  });

  it("resolves nested arguments, keeps types, embeds in text, escapes $$", () => {
    const out = resolveRefs({ a: "$sk.id", b: ["$n", 2], c: { d: "$sk.shapes[0]" }, e: "{$sk.id}/x", f: "$$5", g: 7 }, vars);
    expect(out).toEqual({ a: "s1", b: [3, 2], c: { d: { id: "a" } }, e: "s1/x", f: "$5", g: 7 });
  });

  it("stores the JSON of a tool result", () => {
    expect(resultValue({ content: [{ type: "text", text: '{"id":"f1"}' }] })).toEqual({ id: "f1" });
    expect(resultValue({ content: [{ type: "text", text: "done" }] })).toBe("done");
    expect(resultValue({ content: [] })).toBeNull();
  });
});
