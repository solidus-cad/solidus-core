import { describe, expect, it } from "vitest";
import { keywordList, tourRegistry, tours } from "../src/plugins/tours.ts";

describe("guided tours registry", () => {
  it("lists the tours that can run, read again at each call", () => {
    let ok = false;
    const off = tourRegistry.add(
      { id: "t.a", title: () => "A", keywords: () => ["a b"], run: () => {} },
      { id: "t.b", title: () => "B", keywords: () => [], available: () => ok, run: () => {} },
    );
    expect(tours().map((t) => t.id)).toContain("t.a");
    expect(tours().map((t) => t.id)).not.toContain("t.b");
    ok = true;
    expect(tours().map((t) => t.id)).toContain("t.b");
    off();
    expect(tours().map((t) => t.id)).not.toContain("t.a");
  });
  it("splits a translated list of expressions", () => {
    expect(keywordList("cable chain| drag chain |")).toEqual(["cable chain", "drag chain"]);
  });
});
