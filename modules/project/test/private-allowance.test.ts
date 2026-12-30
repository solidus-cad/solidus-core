import { describe, expect, it } from "vitest";
import { defaultPublic, privateBlocked, privateNote, privateRefusalCode, subscriptionReason, type PrivateAllowance } from "../src/ui/private-allowance.ts";
import { createOnline, getAllowance, OnlineError, type ProjectApi } from "../src/ui/server-backend.ts";
import { PROJECT_KEYS, tt } from "../src/ui/texts.ts";

/** Private online projects (server private-quota.ts, 2026-12-29): Premium only, 5 at most without a subscription. */

const free: PrivateAllowance = { privateUsed: 0, privateLimit: 0, canPrivate: false, tier: "free" };
const premium = (used: number): PrivateAllowance => ({ privateUsed: used, privateLimit: 5, canPrivate: used < 5, tier: "premium" });
const subscriber: PrivateAllowance = { privateUsed: 12, privateLimit: null, canPrivate: true, tier: "subscription" };

describe("private-allowance (pure helpers)", () => {
  it("note next to « Private »: Premium badge (free), n / 5 (Premium), nothing (subscription, unknown)", () => {
    expect(privateNote(free)).toEqual({ kind: "premium" });
    expect(privateNote(premium(3))).toEqual({ kind: "count", used: 3, limit: 5 });
    expect(privateNote(subscriber)).toBeNull();
    expect(privateNote(null)).toBeNull();
  });

  it("visibility proposed: public for a free account or a full Premium, private otherwise (unknown: private)", () => {
    expect(defaultPublic(free)).toBe(true);
    expect(defaultPublic(premium(5))).toBe(true);
    expect(defaultPublic(premium(4))).toBe(false);
    expect(defaultPublic(subscriber)).toBe(false);
    expect(defaultPublic(null)).toBe(false);
  });

  it("switch to private blocked beforehand only when the server already says so", () => {
    expect(privateBlocked(free)).toBe("premium_required");
    expect(privateBlocked(premium(5))).toBe("private_limit");
    expect(privateBlocked(premium(2))).toBeNull();
    expect(privateBlocked(subscriber)).toBeNull();
    expect(privateBlocked(null)).toBeNull();
  });

  it("refusal codes of the server", () => {
    expect(privateRefusalCode(new OnlineError(402, "premium_required", "x"))).toBe("premium_required");
    expect(privateRefusalCode(new OnlineError(402, "private_limit", "x", { limit: 5 }))).toBe("private_limit");
    expect(privateRefusalCode(new OnlineError(403, "forbidden", "x"))).toBeNull();
    expect(privateRefusalCode(null)).toBeNull();
  });

  it("texts exist in French and English", () => {
    const keys = PROJECT_KEYS.filter((k) => k.startsWith("priv."));
    expect(keys).toEqual(expect.arrayContaining(["priv.premiumBadge", "priv.count", "priv.premiumRequired", "priv.limitReached", "priv.seePremium", "priv.seeSubscription"]));
    expect(tt("priv.count")).toContain("{limit}");
  });
});

describe("server requests", () => {
  const api = (answer: (path: string, init: RequestInit) => Response): ProjectApi => ({
    url: "http://server.test",
    token: () => "tok",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => answer(String(input), init ?? {})) as typeof fetch,
  });

  it("reads the allowance", async () => {
    const a = await getAllowance(api((path) => (path.endsWith("/projects/allowance") ? Response.json(premium(2)) : new Response("", { status: 404 }))));
    expect(a).toEqual(premium(2));
  });

  it("a refusal of a private project arrives as an OnlineError with its code and limit", async () => {
    const refusing = api((_path, init) => {
      const body = JSON.parse(String(init.body)) as { visibility: string };
      expect(body.visibility).toBe("private");
      return Response.json({ error: { code: "private_limit", message: "5", details: { limit: 5, used: 5, tier: "premium", upgrade: "subscription" } } }, { status: 402 });
    });
    const e = await createOnline(refusing, "P6", "private").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OnlineError);
    expect(e).toMatchObject({ status: 402, code: "private_limit", details: { limit: 5 } });
    expect(privateRefusalCode(e)).toBe("private_limit");
  });
});

describe("subscriptionReason", () => {
  const text = "Beyond {limit} private projects ({used}/{limit} used)";
  it("says how many private projects are used", () => {
    expect(subscriptionReason({ privateUsed: 5, privateLimit: 5, canPrivate: false, tier: "premium" }, text)).toBe("Beyond 5 private projects (5/5 used)");
    expect(subscriptionReason({ privateUsed: 6, privateLimit: 5, canPrivate: false, tier: "premium" }, text)).toBe("Beyond 5 private projects (6/5 used)");
  });
  it("assumes the limit is reached when the allowance is unknown", () => {
    expect(subscriptionReason(null, text)).toBe("Beyond 5 private projects (5/5 used)");
  });
});
