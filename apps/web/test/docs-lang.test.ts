import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { userDocs } from "../src/help/docs.ts";

// The user documentation (docs/user) is not part of the open source repository.
const hasDocs = existsSync(new URL("../../../docs/user/README.md", import.meta.url));

describe.skipIf(!hasDocs)("user documentation", () => {
  it("French by default for a language without translation, every chapter present", async () => {
    const fr = await userDocs("fr");
    const xx = await userDocs("xx");
    expect(fr.length).toBeGreaterThanOrEqual(17);
    expect(xx.map((c) => [c.file, c.text])).toEqual(fr.map((c) => [c.file, c.text]));
  });
  it("a translated language keeps the same chapters, in the same order", async () => {
    const fr = await userDocs("fr");
    const en = await userDocs("en");
    expect(en.map((c) => c.file)).toEqual(fr.map((c) => c.file));
  });
});
