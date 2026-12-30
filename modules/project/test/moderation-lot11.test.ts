import { describe, expect, it } from "vitest";
import { newProject, emptyReservations } from "../src/engine/index.ts";
import { banDays, banText, commentIsHidden, pageIsHidden } from "../src/ui/moderation-text.ts";
import { banOnline, getModeration, OnlineError, reportOnline, resolveReportOnline, ServerProjectBackend, setHiddenOnline, unbanOnline, type OnlineModeration, type ProjectApi } from "../src/ui/server-backend.ts";
import { PROJECT_KEYS, tt } from "../src/ui/texts.ts";

/** Reports and bans in the online projects (lot 11): requests to the server, errors, what is hidden, the ban's words. */

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

/** fetch answering `answer(sent)` and keeping what was sent. */
function api(answer: (s: Sent) => { status?: number; body: unknown }): { api: ProjectApi; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const s = { method: init?.method ?? "GET", path: url.replace("http://server.test", ""), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(s);
    const r = answer(s);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { api: { url: "http://server.test", token: () => "tok", fetch: f }, sent };
}

const mod = (m: Partial<OnlineModeration> = {}): OnlineModeration => ({ canModerate: false, banned: null, hidden: { comments: [], pages: [], authors: [] }, ...m });

describe("moderation requests (server-backend.ts)", () => {
  it("report, list, resolve, ban, unban, hide: paths and bodies", async () => {
    const { api: a, sent } = api(() => ({ body: { ok: true } }));
    await reportOnline(a, "p1", { kind: "comment", target: "c1", reason: "spam", details: "ads" });
    await reportOnline(a, "p1", { kind: "project", reason: "illegal" });
    await getModeration(a, "p1");
    await resolveReportOnline(a, "p1", "r1", "dismissed");
    await banOnline(a, "p1", { userId: "u1", reason: "Spam", days: 7, hideContent: true, report: "r1" });
    await unbanOnline(a, "p1", "u1");
    await setHiddenOnline(a, "p1", "page", "pg1", true);
    expect(sent.map((s) => [s.method, s.path, s.body])).toEqual([
      ["POST", "/projects/p1/reports", { kind: "comment", target: "c1", reason: "spam", details: "ads" }],
      ["POST", "/projects/p1/reports", { kind: "project", reason: "illegal" }],
      ["GET", "/projects/p1/moderation", undefined],
      ["POST", "/projects/p1/reports/r1", { status: "dismissed" }],
      ["POST", "/projects/p1/bans", { userId: "u1", reason: "Spam", days: 7, hideContent: true, report: "r1" }],
      ["DELETE", "/projects/p1/bans/u1", undefined],
      ["POST", "/projects/p1/hidden", { kind: "page", key: "pg1", hidden: true }],
    ]);
  });

  it("a ban refused by the server: OnlineError with its code and details (end, reason)", async () => {
    const { api: a } = api(() => ({ status: 403, body: { error: { code: "banned", message: "Vous êtes banni de ce projet", details: { until: "2027-01-03T10:00:00Z", reason: "Spam" } } } }));
    const e = await reportOnline(a, "p1", { kind: "member", target: "dave", reason: "abuse" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OnlineError);
    expect(e).toMatchObject({ status: 403, code: "banned", details: { until: "2027-01-03T10:00:00Z", reason: "Spam" } });
  });

  it("the moderation of the view is kept by the backend (banner, hidden contents)", async () => {
    const project = newProject("p1", "Robot", { user: "bob", now: "2026-12-27T10:00:00Z" });
    const moderation = mod({ banned: { reason: "Spam", until: null }, hidden: { comments: ["c1"], pages: [], authors: ["bob"] } });
    const view = { id: "p1", name: "Robot", visibility: "public", forkedFrom: null, cursor: 3, me: null, members: [], project, reservations: emptyReservations(), refs: {}, moderation };
    const { api: a } = api((s) => ({ body: s.path.includes("/changes") ? { ...view, versions: [], more: false } : view }));
    const b = new ServerProjectBackend("/root", "p1", a);
    await b.load();
    expect(b.info?.moderation).toEqual(moderation);
  });
});

describe("what is hidden, the ban's words (moderation-text.ts)", () => {
  it("a comment is hidden by itself, by the ban of its author, or as the server marked it", () => {
    const m = mod({ hidden: { comments: ["c1"], pages: ["p1"], authors: ["bob"] } });
    expect(commentIsHidden(m, { id: "c1", author: "carol" })).toBe(true);
    expect(commentIsHidden(m, { id: "c2", author: "bob" })).toBe(true);
    expect(commentIsHidden(m, { id: "c3", author: "carol" })).toBe(false);
    expect(commentIsHidden(undefined, { id: "c3", author: "carol", hidden: true })).toBe(true);
    expect(commentIsHidden(undefined, { id: "c1", author: "bob" })).toBe(false);
  });

  it("a discussion page of a hidden author is hidden; a wiki page only by itself", () => {
    const m = mod({ hidden: { comments: [], pages: ["p1"], authors: ["bob"] } });
    expect(pageIsHidden(m, { id: "p1", author: "carol" })).toBe(true);
    expect(pageIsHidden(m, { id: "p2", author: "bob" })).toBe(true);
    expect(pageIsHidden(m, { id: "w1", author: "bob", doc: "arm" })).toBe(false);
    expect(pageIsHidden(m, { id: "p3", author: "carol" })).toBe(false);
  });

  it("the ban message says until when and why; the suspension has its own words", () => {
    expect(banText({ reason: "Spam", until: null })).toBe(`${tt("mod.bannedErr")}. ${tt("mod.reasonIs").replace("{reason}", "Spam")}`);
    expect(banText({ reason: "", until: "2027-01-03T10:00:00Z" })).toBe(`${tt("mod.bannedErr")} ${tt("mod.until").replace("{date}", "2027-01-03")}.`);
    expect(banText({ reason: "x", until: null, suspended: true })).toContain(tt("mod.suspendedErr"));
  });

  it("length of a ban: empty = for good, else days", () => {
    expect(banDays("")).toBeNull();
    expect(banDays("7")).toBe(7);
    expect(banDays("0")).toBeNull();
    expect(banDays("x")).toBeNull();
  });

  it("every text of the moderation exists, reasons, kinds and journal actions included", () => {
    const keys: string[] = PROJECT_KEYS.filter((k) => k.startsWith("mod."));
    expect(keys.length).toBeGreaterThan(60);
    for (const r of ["spam", "abuse", "illegal", "off_topic", "other"]) expect(keys).toContain(`mod.reason.${r}`);
    for (const k of ["member", "comment", "page", "request", "project"]) expect(keys).toContain(`mod.kind.${k}`);
    for (const a of ["report", "auto-hide", "hide", "unhide", "ban", "unban", "remove", "dismiss", "action", "moderator", "unmoderator"]) expect(keys).toContain(`mod.action.${a}`);
  });
});
