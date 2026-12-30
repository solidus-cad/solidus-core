import { describe, expect, it } from "vitest";
import { openLicenseProvider } from "@solidus-cad/sdk";
import { offerAiCredits, setLicenseBackend } from "../src/license.ts";

describe("offerAiCredits", () => {
  it("is false without a license module", async () => {
    expect(await offerAiCredits({ reason: "x" })).toBe(false);
  });
  it("is false when the backend has no packs to offer (older module)", async () => {
    setLicenseBackend({ provider: openLicenseProvider, offerSubscription: () => true });
    expect(await offerAiCredits()).toBe(false);
  });
  it("passes the reason and the continuation to the backend", async () => {
    let seen: { reason?: string; then?: () => void } | null = null;
    setLicenseBackend({ provider: openLicenseProvider, offerAiCredits: async (o) => ((seen = o), true) });
    const then = () => undefined;
    expect(await offerAiCredits({ reason: "0 credits left", then })).toBe(true);
    expect(seen).toEqual({ reason: "0 credits left", then });
  });
  it("is false when the backend refuses or fails", async () => {
    setLicenseBackend({ provider: openLicenseProvider, offerAiCredits: () => false });
    expect(await offerAiCredits()).toBe(false);
    setLicenseBackend({ provider: openLicenseProvider, offerAiCredits: async () => Promise.reject(new Error("down")) });
    expect(await offerAiCredits()).toBe(false);
  });
});
