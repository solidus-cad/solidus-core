import { describe, expect, it } from "vitest";
import { scaleLabel, STANDARD_SCALES } from "../src/drawing.ts";

describe("scaleLabel", () => {
  it("writes the standard scales as before", () => {
    expect(STANDARD_SCALES.map(scaleLabel)).toEqual(["10:1", "5:1", "2:1", "1:1", "1:2", "1:5", "1:10", "1:20", "1:50", "1:100"]);
  });
  it("keeps non-integer ratios exact", () => {
    expect(scaleLabel(1.5)).toBe("3:2");
    expect(scaleLabel(0.4)).toBe("2:5");
    expect(scaleLabel(0.3)).toBe("3:10");
    expect(scaleLabel(1 / 3)).toBe("1:3");
    expect(scaleLabel(Math.PI)).toBe("3.14:1");
  });
});
