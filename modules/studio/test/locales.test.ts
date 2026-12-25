import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, readFileSync as read } from "node:fs";

const dir = new URL("../src/locales/", import.meta.url);
const src = read(new URL("../src/texts.ts", import.meta.url), "utf8");
const keys = [...src.matchAll(/^\s*"(studio\.[^"]+)":/gm)].map((m) => m[1]);
const LANGS = ["ar", "cs", "de", "es", "it", "ja", "ko", "pl", "pt", "ru", "tr", "zh-TW", "zh"];

describe("studio locales", () => {
  it("has the 13 locale files", () => {
    expect(readdirSync(dir).map((f) => f.replace(".json", "")).sort()).toEqual([...LANGS].sort());
  });
  for (const l of LANGS) {
    it(`${l} covers every key and keeps placeholders`, () => {
      const j = JSON.parse(readFileSync(new URL(`${l}.json`, dir), "utf8")) as Record<string, string>;
      expect(Object.keys(j).sort()).toEqual([...keys].sort());
      for (const k of keys) {
        expect(j[k]!.length).toBeGreaterThan(0);
        for (const tok of src.match(new RegExp(`"${k}":[^\\n]*`))![0].match(/\{\w+\}/g) ?? []) expect(j[k]).toContain(tok);
      }
    });
  }
});
