import { describe, expect, it } from "vitest";
import { openLicenseProvider } from "@solidus-cad/sdk";
import { offerSubscription, setLicenseBackend } from "../src/license.ts";

describe("offerSubscription", () => {
  it("is false without a license module", async () => {
    expect(await offerSubscription({ reason: "x" })).toBe(false);
  });
  it("is false when the backend has no offer (older module)", async () => {
    setLicenseBackend({ provider: openLicenseProvider });
    expect(await offerSubscription()).toBe(false);
  });
  it("passes the reason and the continuation to the backend", async () => {
    let seen: { reason?: string; then?: () => void } | null = null;
    setLicenseBackend({ provider: openLicenseProvider, offerSubscription: async (o) => ((seen = o), true) });
    const then = () => undefined;
    expect(await offerSubscription({ reason: "5/5", then })).toBe(true);
    expect(seen).toEqual({ reason: "5/5", then });
  });
  it("is false when the backend refuses or fails", async () => {
    setLicenseBackend({ provider: openLicenseProvider, offerSubscription: () => false });
    expect(await offerSubscription()).toBe(false);
    setLicenseBackend({ provider: openLicenseProvider, offerSubscription: async () => Promise.reject(new Error("down")) });
    expect(await offerSubscription()).toBe(false);
  });
});
