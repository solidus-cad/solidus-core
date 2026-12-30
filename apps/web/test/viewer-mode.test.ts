import { describe, expect, it } from "vitest";
import { detectViewerMode, type ViewerEnv } from "../src/viewer/mode.ts";
import { AUTHOR_KEY, makeViewerComment, phoneCommentOf, readAuthor, writeAuthor } from "../src/viewer/commentPayload.ts";
import { isolateMap, showAllMap, toggledMap } from "../src/viewer/visibility.ts";
import { decryptComment, encryptComment, newShareKey } from "../src/share/format.ts";

const env = (over: Partial<ViewerEnv> = {}): ViewerEnv => ({ host: "app.cadycam.com", pathname: "/", search: "", capacitor: false, ...over });

describe("viewer mode detection", () => {
  it("is off for the application", () => {
    expect(detectViewerMode(env())).toBe(false);
    expect(detectViewerMode(env({ pathname: "/s" }))).toBe(false);
    expect(detectViewerMode(env({ search: "?model=abc" }))).toBe(false);
  });
  it("is on for viewer.cadycam.com, ?viewer=1, share links and the Capacitor app", () => {
    expect(detectViewerMode(env({ host: "viewer.cadycam.com" }))).toBe(true);
    expect(detectViewerMode(env({ host: "VIEWER.cadycam.com" }))).toBe(true);
    expect(detectViewerMode(env({ search: "?viewer=1" }))).toBe(true);
    expect(detectViewerMode(env({ search: "?a=2&viewer" }))).toBe(true);
    expect(detectViewerMode(env({ pathname: "/s/AbCdEfGhIjKlMnOpQrStUv" }))).toBe(true);
    expect(detectViewerMode(env({ host: "localhost", capacitor: true }))).toBe(true);
  });
  it("can be turned off by ?viewer=0 except on the viewer host and in the app", () => {
    expect(detectViewerMode(env({ search: "?viewer=0", pathname: "/s/AbCdEfGhIjKlMnOpQrStUv" }))).toBe(false);
    expect(detectViewerMode(env({ search: "?viewer=false" }))).toBe(false);
    expect(detectViewerMode(env({ host: "viewer.cadycam.com", search: "?viewer=0" }))).toBe(true);
    expect(detectViewerMode(env({ capacitor: true, search: "?viewer=0" }))).toBe(true);
  });
});

describe("viewer comments", () => {
  const now = new Date("2026-12-29T10:00:00Z");
  it("cleans the text and the author, keeps the pin", () => {
    expect(makeViewerComment({ text: "   " }, now, "id1")).toBeNull();
    const c = makeViewerComment({ text: "  Jeu trop grand ici  ", author: "  Léa ", anchor: { p: [1, 2, 3], occ: "c1" } }, now, "id1")!;
    expect(c).toEqual({ id: "id1", text: "Jeu trop grand ici", author: "Léa", at: "2026-12-29T10:00:00.000Z", anchor: { p: [1, 2, 3], occ: "c1" } });
    expect(makeViewerComment({ text: "x".repeat(5000), author: "" }, now, "i")!.text).toHaveLength(4000);
    expect(makeViewerComment({ text: "a", author: "y".repeat(200) }, now, "i")!.author).toHaveLength(80);
  });
  it("names the document of the package only when it is not the head", () => {
    const c = makeViewerComment({ text: "ok", anchor: { p: [0, 0, 1] } }, now, "id2")!;
    expect(phoneCommentOf(c, "Plateau.vasm", true).doc).toBeUndefined();
    expect(phoneCommentOf(c, "pieces/Axe.vpart", false).doc).toBe("pieces/Axe.vpart");
    expect(phoneCommentOf(c, "pieces/Axe.vpart", false).anchor).toEqual({ p: [0, 0, 1] });
  });
  it("goes through the share encryption and back", async () => {
    const key = newShareKey();
    const c = makeViewerComment({ text: "Vérifier ce perçage", author: "Tom", anchor: { p: [5, 6, 7], ref: { p: [5, 6, 7] } as never } }, now, "id3")!;
    const back = await decryptComment(key, await encryptComment(key, phoneCommentOf(c, "Bride.vpart", true)));
    expect(back).toEqual({ id: "id3", text: "Vérifier ce perçage", author: "Tom", at: "2026-12-29T10:00:00.000Z", anchor: { p: [5, 6, 7], ref: { p: [5, 6, 7] } } });
  });
  it("remembers the author on the device", () => {
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(readAuthor(storage)).toBe("");
    writeAuthor("  Marie  ", storage);
    expect(m.get(AUTHOR_KEY)).toBe("Marie");
    expect(readAuthor(storage)).toBe("Marie");
  });
});

describe("viewer visibility", () => {
  it("toggles, isolates and shows all", () => {
    expect([...toggledMap(new Map(), "a", false)]).toEqual([["a", true]]);
    expect([...toggledMap(new Map([["a", true]]), "a", true)]).toEqual([["a", false]]);
    expect([...isolateMap(["a", "b", "c"], "b")]).toEqual([["a", true], ["b", false], ["c", true]]);
    expect([...showAllMap(["a", "b"])]).toEqual([["a", false], ["b", false]]);
  });
});
