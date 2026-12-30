import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GAP, mayOffer, placeBubble } from "../src/ui/tour-layout.ts";

const VW = 1440;
const VH = 900;
const area = { left: 240, top: 120, width: 820, height: 740 };
const inside = (p: { left: number; top: number }, w: number, h: number) => p.left >= 8 && p.top >= 8 && p.left + w <= VW - 8 && p.top + h <= VH - 8;

describe("guided tour « Working together »: bubble placement", () => {
  it("no target: centred in the central area", () => {
    const p = placeBubble(null, area, VW, VH, 340, 200);
    expect(p).toEqual({ left: 240 + 410 - 170, top: 120 + 370 - 100 });
  });

  it("target in the right band: to its left, never over it", () => {
    const t = { left: 1080, top: 300, width: 340, height: 28 };
    const p = placeBubble(t, area, VW, VH, 340, 200);
    expect(p.left + 340).toBeLessThanOrEqual(t.left - GAP);
    expect(p.top).toBe(300);
    // Near the bottom of the window: moved up, inside.
    const low = placeBubble({ ...t, top: 860 }, area, VW, VH, 340, 200);
    expect(inside(low, 340, 200)).toBe(true);
  });

  it("ribbon or menu target on the left: below; at the bottom of the window: above", () => {
    const menu = { left: 300, top: 0, width: 50, height: 28 };
    const p = placeBubble(menu, area, VW, VH, 340, 200);
    expect(p.top).toBe(28 + GAP);
    expect(p.left).toBeGreaterThanOrEqual(8);
    const low = { left: 400, top: 820, width: 120, height: 30 };
    const q = placeBubble(low, area, VW, VH, 340, 200);
    expect(q.top + 200).toBeLessThanOrEqual(820 - GAP);
  });

  it("tall target (Home tab section): stays inside the window", () => {
    const t = { left: 250, top: 40, width: 1100, height: 850 };
    const p = placeBubble(t, area, VW, VH, 340, 220);
    expect(inside(p, 340, 220)).toBe(true);
  });

  it("narrow window: inside", () => {
    const p = placeBubble({ left: 700, top: 200, width: 60, height: 20 }, { left: 0, top: 0, width: 800, height: 600 }, 800, 600, 340, 260);
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.left + 340).toBeLessThanOrEqual(792);
    expect(p.top + 260).toBeLessThanOrEqual(592);
  });
});

describe("guided tour « Working together »: offer", () => {
  const store = (v: Record<string, string>) => ({ getItem: (k: string) => v[k] ?? null });
  it("offered once to people, never to automated browsers unless a test asks", () => {
    expect(mayOffer(store({}), false, "seen", "test")).toBe(true);
    expect(mayOffer(store({ seen: "1" }), false, "seen", "test")).toBe(false);
    expect(mayOffer(store({}), true, "seen", "test")).toBe(false);
    expect(mayOffer(store({ test: "1" }), true, "seen", "test")).toBe(true);
    expect(mayOffer(null, false, "seen", "test")).toBe(true);
    expect(mayOffer({ getItem: () => { throw new Error("denied"); } }, false, "seen", "test")).toBe(false);
  });
});

describe("guided tour « Working together »: texts", () => {
  const src = readFileSync(path.join(import.meta.dirname, "../src/ui/texts.ts"), "utf8");
  const keys = [...src.matchAll(/^\s+"(tour\.[\w.]+)":/gm)].map((m) => m[1]);
  it("every step has a title and a text, in 15 languages", () => {
    for (const s of ["what", "join", "official", "propose", "send", "vote", "tasks", "discuss", "wiki", "invite", "help"]) {
      expect(keys).toContain(`tour.${s}.title`);
      expect(keys).toContain(`tour.${s}.text`);
    }
    const dir = path.join(import.meta.dirname, "../src/locales");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(13);
    for (const f of files) {
      const pack = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Record<string, string>;
      for (const k of keys) {
        expect(pack[k], `${f} ${k}`).toBeTruthy();
        if (k === "tour.count") for (const v of ["{n}", "{total}"]) expect(pack[k]).toContain(v);
      }
    }
  });
});
