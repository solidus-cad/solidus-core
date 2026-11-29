import { beforeAll, expect, test, vi } from "vitest";

// "I'm interested" of the announced features (src/soon/interest.ts): browser storage and server stubbed.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

type Interest = typeof import("../src/soon/interest.ts");
let m: Interest;
const calls: { url: string; body?: Record<string, unknown> }[] = [];
let fail = false;

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined });
    if (fail) return new Response("{}", { status: 500 });
    if (init?.method === "POST" && url.endsWith("/feature-interest")) return Response.json({ ok: true, count: 42 }, { status: 201 });
    if (url.endsWith("/feature-interest")) return Response.json({ counts: { cam: 7 } });
    return Response.json({ ok: true }, { status: 201 });
  });
  m = await import("../src/soon/interest.ts");
});

test("sans serveur (build open source) : rien n'est envoyé", async () => {
  expect(m.interestAvailable()).toBe(false);
  expect(await m.vote("cam")).toBe(false);
  expect(calls).toEqual([]);
});

test("comptes, vote unique par installation, identifiant gardé", async () => {
  const { setLibraryAccess } = await import("../src/host.ts");
  setLibraryAccess({ url: "https://api.test/", accessToken: () => null });
  expect(m.interestAvailable()).toBe(true);
  await m.refreshCounts();
  expect(m.interestCount("cam")).toBe(7);
  expect(m.interestCount("mesh")).toBe(0);

  expect(await m.vote("cam")).toBe(true);
  expect(m.voted("cam")).toBe(true);
  expect(m.interestCount("cam")).toBe(42);
  const sent = calls.at(-1)!;
  expect(sent.url).toBe("https://api.test/feature-interest");
  expect(sent.body).toMatchObject({ feature: "cam", source: "web" });
  expect(sent.body!.installId).toMatch(/^[A-Za-z0-9_-]{24}$/);
  expect(m.installId()).toBe(sent.body!.installId);
  expect(JSON.parse(store.get("solidus.soonVotes")!)).toEqual(["cam"]);

  const n = calls.length;
  expect(await m.vote("cam")).toBe(true);
  expect(calls.length).toBe(n);
});

test("échec d'envoi : la coche est retirée", async () => {
  fail = true;
  expect(await m.vote("mesh")).toBe(false);
  expect(m.voted("mesh")).toBe(false);
  expect(m.interestCount("mesh")).toBe(0);
  expect(await m.notifyByEmail("mesh", "Maillage", "a@b.test")).toBe(false);
  fail = false;
});

test("être prévenu par e-mail : liste d'accès anticipé avec la fonction", async () => {
  expect(await m.notifyByEmail("quote", "Chiffrage", "a@b.test")).toBe(true);
  expect(calls.at(-1)).toEqual({ url: "https://api.test/early-access", body: { email: "a@b.test", locale: "en", source: "app", feature: "quote", featureLabel: "Chiffrage" } });
});
