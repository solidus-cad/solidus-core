import { describe, expect, it } from "vitest";
import {
  decryptComment,
  decryptPackage,
  encryptComment,
  encryptPackage,
  fromBase64Url,
  newShareKey,
  parseShareLink,
  readRecent,
  RECENT_KEY,
  shareLink,
  toBase64Url,
  writeRecent,
  type RecentShare,
} from "../src/share/format.ts";
import { encodeQr, qrSvgPath } from "../src/share/qr.ts";

/** « Envoyer au téléphone »: package and comment encryption, links, recent shares, QR code (share/format.ts, qr.ts). */

const ID = "AbCdEfGhIjKlMnOpQrStUv";

describe("share encryption", () => {
  it("package: AES-256-GCM roundtrip, random IV, wrong key and tampering refused", async () => {
    const key = newShareKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fromBase64Url(key)).toHaveLength(32);
    const zip = new Uint8Array(5000).map((_, i) => i % 251);
    const a = await encryptPackage(key, zip);
    const b = await encryptPackage(key, zip);
    expect(String.fromCharCode(...a.subarray(0, 4))).toBe("CYS1");
    expect(a.length).toBe(zip.length + 4 + 12 + 16);
    expect(toBase64Url(a)).not.toBe(toBase64Url(b));
    expect(await decryptPackage(key, a)).toEqual(zip);
    await expect(decryptPackage(newShareKey(), a)).rejects.toThrow();
    const bad = a.slice();
    bad[40] = bad[40]! ^ 1;
    await expect(decryptPackage(key, bad)).rejects.toThrow();
    // A comment is not a package (other magic, other additional data).
    await expect(decryptPackage(key, await encryptComment(key, { id: "c", text: "x", at: "2026-12-29T10:00:00.000Z" }))).rejects.toThrow();
  });

  it("comments: roundtrip, unexpected fields dropped, wrong key → null", async () => {
    const key = newShareKey();
    const data = await encryptComment(key, { id: "c1", text: "Jeu trop grand ici", at: "2026-12-29T10:00:00.000Z", author: "Atelier", anchor: { p: [1, 2, 3], occ: "0/2" }, extra: 1 } as never);
    expect(await decryptComment(key, data)).toEqual({ id: "c1", text: "Jeu trop grand ici", at: "2026-12-29T10:00:00.000Z", author: "Atelier", anchor: { p: [1, 2, 3], occ: "0/2" } });
    expect(await decryptComment(newShareKey(), data)).toBeNull();
    const noPin = await decryptComment(key, await encryptComment(key, { id: "c2", text: "t", at: "x", anchor: { p: [1, Infinity as number, 3] } }));
    expect(noPin?.anchor).toBeUndefined();
  });
});

describe("share links", () => {
  it("the key is only in the fragment, never in the path or the query", () => {
    const key = newShareKey();
    const link = shareLink(ID, key);
    const u = new URL(link);
    expect(u.origin).toBe("https://viewer.cadycam.com");
    expect(u.pathname).toBe(`/s/${ID}`);
    expect(u.search).toBe("");
    expect(u.pathname).not.toContain(key);
    expect(u.hash).toBe(`#k=${key}`);
    expect(parseShareLink(link)).toEqual({ id: ID, key });
    // The same link on the web application.
    expect(parseShareLink(shareLink(ID, key, "https://app.cadycam.com/"))).toEqual({ id: ID, key });
  });

  it("refuses incomplete or foreign links", () => {
    const key = newShareKey();
    expect(parseShareLink(`https://viewer.cadycam.com/s/${ID}`)).toBeNull();
    expect(parseShareLink(`https://viewer.cadycam.com/s/${ID}?k=${key}`)).toBeNull();
    expect(parseShareLink(`https://viewer.cadycam.com/s/short#k=${key}`)).toBeNull();
    expect(parseShareLink(`https://viewer.cadycam.com/s/${ID}#k=abc`)).toBeNull();
    expect(parseShareLink("not a url")).toBeNull();
    expect(() => shareLink("../x", key)).toThrow();
    expect(() => shareLink(ID, "short")).toThrow();
  });
});

describe("recent shares (local storage)", () => {
  it("keeps the live ones only", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const now = Date.parse("2026-12-29T12:00:00Z");
    const s = (id: string, expiresAt: string): RecentShare => ({ id, key: newShareKey(), deleteToken: "t", name: id, docId: "d", createdAt: "2026-12-28T12:00:00Z", expiresAt });
    writeRecent([s("live", "2027-01-01T00:00:00Z"), s("old", "2026-12-29T11:00:00Z")], storage);
    expect(readRecent(storage, now).map((x) => x.id)).toEqual(["live"]);
    mem.set(RECENT_KEY, "{broken");
    expect(readRecent(storage, now)).toEqual([]);
  });
});

describe("QR code", () => {
  it("sizes, finder patterns, quiet zone in the SVG path", () => {
    const link = shareLink(ID, newShareKey());
    const m = encodeQr(link, "M");
    // ~100 bytes at level M: version 6 (41 modules).
    expect(m.length).toBe(41);
    expect(m.every((r) => r.length === 41)).toBe(true);
    // Finder pattern of the top-left corner: dark ring, light ring, dark 3×3 core.
    const row0 = m[0]!.slice(0, 7);
    expect(row0.every(Boolean)).toBe(true);
    expect(m[1]!.slice(0, 7)).toEqual([true, false, false, false, false, false, true]);
    expect(m[3]!.slice(0, 7)).toEqual([true, false, true, true, true, false, true]);
    expect(m[7]![7]).toBe(false);
    expect(encodeQr("hello").length).toBe(21);
    expect(encodeQr(link)).toEqual(m);
    expect(qrSvgPath([[true]], 4)).toBe("M4 4h1v1h-1z");
    expect(() => encodeQr("x".repeat(3000))).toThrow();
  });
});
