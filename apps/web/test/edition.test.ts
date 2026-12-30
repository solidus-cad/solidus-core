import { describe, expect, it } from "vitest";
import { defaultProductName } from "../src/edition.ts";

describe("defaultProductName", () => {
  it("is cadycam on the desktop, whatever the version", () => {
    expect(defaultProductName("2026.3.1")).toBe("cadycam");
    expect(defaultProductName("2027.1.0-beta.2")).toBe("cadycam");
  });
  it("is cadycam on the web", () => {
    expect(defaultProductName(undefined)).toBe("cadycam");
  });
});
