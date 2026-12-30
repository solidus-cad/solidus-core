import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { currentDevice, isOutOfMemory, memoryLimits, memoryRisk, packLoad, zipEntries } from "../src/viewer/memoryGuard.ts";
import { installHint, isIosSafari, type InstallEnv } from "../src/viewer/install.ts";
import { parseAppLink } from "../src/viewer/deepLink.ts";
import { shouldRegisterSw, type SwEnv } from "../src/viewer/pwa.ts";
import { newShareKey } from "../src/share/format.ts";
import { buildVersion, precacheList, routeRequest, swSource } from "../vite-viewer-pwa.js";

const MB = 1024 * 1024;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const CHROME_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

/** Part file as the application writes it: mesh.bin + shape.brp of the given sizes. */
const part = (mesh: number, shape: number) => zipSync({ "part.json": strToU8("{}"), "mesh.bin": new Uint8Array(mesh), "shape.brp": new Uint8Array(shape) }, { level: 6 });
/** Pack & Export zip: documents stored, as docfiles/pack.ts writes them. */
const pack = (docs: Record<string, Uint8Array>) => zipSync({ "pack.json": strToU8('{"format":"cad.pack","root":"a.vasm"}'), ...docs }, { level: 0 });

describe("memory guard", () => {
  it("has limits on iPhone and on Android phones short of memory only", () => {
    expect(memoryLimits({ ios: true })).toEqual({ bytes: 150 * MB, parts: 400 });
    expect(memoryLimits({ ios: false, deviceMemory: 2 })?.bytes).toBe(100 * MB);
    expect(memoryLimits({ ios: false, deviceMemory: 4 })?.parts).toBe(800);
    expect(memoryLimits({ ios: false, deviceMemory: 8 })).toBeNull();
    expect(memoryLimits({ ios: false })).toBeNull();
  });
  it("warns past the size first, then past the number of parts", () => {
    expect(memoryRisk({ ios: true }, { bytes: 151 * MB, parts: 1000 })).toBe("bytes");
    expect(memoryRisk({ ios: true }, { bytes: 10 * MB, parts: 401 })).toBe("parts");
    expect(memoryRisk({ ios: true }, { bytes: 150 * MB, parts: 400 })).toBeNull();
    expect(memoryRisk({ ios: false, deviceMemory: 16 }, { bytes: 900 * MB, parts: 5000 })).toBeNull();
  });
  it("recognizes iPhone, iPad presented as a Mac, and reads deviceMemory", () => {
    expect(currentDevice({ userAgent: IPHONE })).toEqual({ ios: true });
    expect(currentDevice({ userAgent: IPAD_AS_MAC, maxTouchPoints: 5 }).ios).toBe(true);
    expect(currentDevice({ userAgent: IPAD_AS_MAC, maxTouchPoints: 0 }).ios).toBe(false);
    expect(currentDevice({ userAgent: ANDROID, deviceMemory: 4 })).toEqual({ ios: false, deviceMemory: 4 });
  });
  it("reads the central directory of a zip without decompressing it", () => {
    const z = zipSync({ "a.txt": strToU8("x".repeat(5000)), "dir/b.bin": new Uint8Array(10) }, { level: 9 });
    const e = zipEntries(z)!;
    expect(e.map((x) => [x.name, x.size])).toEqual([
      ["a.txt", 5000],
      ["dir/b.bin", 10],
    ]);
    expect(e[0]!.compressed).toBeLessThan(5000);
    expect(zipEntries(new Uint8Array(100))).toBeNull();
  });
  it("estimates a package from the meshes and shapes inside its documents, and counts its parts", () => {
    const p = pack({ "a.vasm": zipSync({ "assembly.json": strToU8("{}") }), "parts/b.vpart": part(3000, 2000), "parts/c.vpart": part(1000, 0), "readme.txt": strToU8("hi") });
    expect(packLoad(p)).toEqual({ bytes: 6000, parts: 2 });
    // A document compressed in the package: its own size counts.
    const q = zipSync({ "x.vpart": [part(4000, 0), { level: 9 }] as never }, { level: 9 });
    expect(packLoad(q).parts).toBe(1);
    expect(packLoad(q).bytes).toBeGreaterThan(0);
    expect(packLoad(new Uint8Array(0))).toEqual({ bytes: 0, parts: 0 });
  });
  it("tells an out-of-memory failure from other errors", () => {
    expect(isOutOfMemory(new Error("Aborted(OOM). Build with -sASSERTIONS for more info."))).toBe(true);
    expect(isOutOfMemory(new RangeError("WebAssembly.Memory.grow(): could not allocate memory"))).toBe(true);
    expect(isOutOfMemory(new RangeError("Array buffer allocation failed"))).toBe(true);
    expect(isOutOfMemory("Cannot enlarge memory arrays to size 2147483648 bytes")).toBe(true);
    expect(isOutOfMemory(new Error("pack"))).toBe(false);
    expect(isOutOfMemory(undefined)).toBe(false);
  });
});

describe("install banner", () => {
  const env = (over: Partial<InstallEnv> = {}): InstallEnv => ({ userAgent: IPHONE, standalone: false, capacitor: false, dismissed: false, canPrompt: false, ...over });
  it("shows the two iOS steps in Safari only", () => {
    expect(isIosSafari(IPHONE)).toBe(true);
    expect(isIosSafari(IPAD_AS_MAC, 5)).toBe(true);
    expect(isIosSafari(IPAD_AS_MAC, 0)).toBe(false);
    expect(isIosSafari(CHROME_IOS)).toBe(false);
    expect(installHint(env())).toBe("ios");
    expect(installHint(env({ userAgent: CHROME_IOS }))).toBeNull();
  });
  it("uses the browser's prompt when there is one (Android Chrome)", () => {
    expect(installHint(env({ userAgent: ANDROID, canPrompt: true }))).toBe("prompt");
    expect(installHint(env({ userAgent: ANDROID }))).toBeNull();
  });
  it("shows nothing once installed, closed, or in the mobile application", () => {
    expect(installHint(env({ standalone: true }))).toBeNull();
    expect(installHint(env({ dismissed: true }))).toBeNull();
    expect(installHint(env({ capacitor: true, canPrompt: true }))).toBeNull();
  });
});

describe("mobile application links", () => {
  const id = "AbCdEfGhIjKlMnOpQrStUv";
  const key = newShareKey();
  it("routes App Links and the custom scheme to the share, key kept", () => {
    expect(parseAppLink(`https://viewer.cadycam.com/s/${id}#k=${key}`)).toEqual({ kind: "share", id, key });
    expect(parseAppLink(`https://app.cadycam.com/s/${id}/#k=${key}`)).toEqual({ kind: "share", id, key });
    expect(parseAppLink(`cadycam-viewer://s/${id}#k=${key}`)).toEqual({ kind: "share", id, key });
  });
  it("refuses other hosts, missing keys and malformed links", () => {
    expect(parseAppLink(`https://evil.example/s/${id}#k=${key}`)).toBeNull();
    expect(parseAppLink(`http://viewer.cadycam.com/s/${id}#k=${key}`)).toBeNull();
    expect(parseAppLink(`https://viewer.cadycam.com/s/${id}`)).toBeNull();
    expect(parseAppLink(`cadycam-viewer://x/${id}#k=${key}`)).toBeNull();
    expect(parseAppLink("not a url")).toBeNull();
  });
  it("gives the query of a sign-in return", () => {
    expect(parseAppLink("cadycam-viewer://auth?code=abc&state=1")).toEqual({ kind: "auth", query: "code=abc&state=1" });
    expect(parseAppLink("cadycam-viewer://auth#error=access_denied")).toEqual({ kind: "auth", query: "error=access_denied" });
  });
});

describe("service worker", () => {
  const env = (over: Partial<SwEnv> = {}): SwEnv => ({ host: "viewer.cadycam.com", search: "", capacitor: false, desktop: false, supported: true, ...over });
  it("is registered on viewer.cadycam.com only (and a local build with ?sw=1)", () => {
    expect(shouldRegisterSw(env())).toBe(true);
    expect(shouldRegisterSw(env({ host: "app.cadycam.com", search: "?viewer=1" }))).toBe(false);
    expect(shouldRegisterSw(env({ capacitor: true }))).toBe(false);
    expect(shouldRegisterSw(env({ desktop: true }))).toBe(false);
    expect(shouldRegisterSw(env({ supported: false }))).toBe(false);
    expect(shouldRegisterSw(env({ host: "localhost", search: "?viewer=1&sw=1" }))).toBe(true);
    expect(shouldRegisterSw(env({ host: "localhost", search: "?viewer=1" }))).toBe(false);
  });
  it("caches application files, serves pages network first, never touches the API", () => {
    const o = "https://viewer.cadycam.com";
    expect(routeRequest(`${o}/assets/index.abc123.js`, "GET", o)).toBe("asset");
    expect(routeRequest(`${o}/assets/kernel.abc123.wasm`, "GET", o)).toBe("asset");
    expect(routeRequest(`${o}/pwa/icon-192.png`, "GET", o)).toBe("asset");
    expect(routeRequest(`${o}/s/AbCdEfGhIjKlMnOpQrStUv`, "GET", o, "navigate")).toBe("page");
    expect(routeRequest(`${o}/?viewer=1`, "GET", o, "navigate")).toBe("page");
    expect(routeRequest(`${o}/shares/abc`, "GET", o)).toBe("skip");
    expect(routeRequest(`${o}/shares/abc`, "GET", o, "navigate")).toBe("skip");
    expect(routeRequest("https://api.cadycam.com/shares/abc", "GET", o)).toBe("skip");
    expect(routeRequest(`${o}/assets/x.js`, "POST", o)).toBe("skip");
    expect(routeRequest(`${o}/viewer-sw.js`, "GET", o)).toBe("skip");
    expect(routeRequest(`${o}/examples/a.zip`, "GET", o)).toBe("skip");
  });
  it("precaches the entry, its imports and styles, the kernel and the solver", () => {
    const bundle = {
      "index.js": { type: "chunk", fileName: "assets/index.a1.js", isEntry: true, imports: ["dep.js"], code: 'fetch("planegcs.f6.wasm")', viteMetadata: { importedCss: new Set(["assets/index.c1.css"]) } },
      "dep.js": { type: "chunk", fileName: "assets/dep.b2.js", imports: ["index.js"] },
      "lazy.js": { type: "chunk", fileName: "assets/lazy.d4.js" },
      w: { type: "asset", fileName: "assets/worker-h8.js", source: 'new URL("kernel-e5.wasm", import.meta.url)' },
      k: { type: "asset", fileName: "assets/kernel-e5.wasm" },
      // Copy of the main build that nothing loads: not precached.
      k2: { type: "asset", fileName: "assets/kernel.e5.wasm" },
      g: { type: "asset", fileName: "assets/planegcs.f6.wasm" },
      o: { type: "asset", fileName: "assets/other.g7.wasm" },
    };
    const list = precacheList(bundle);
    expect(list).toEqual(expect.arrayContaining(["/assets/index.a1.js", "/assets/dep.b2.js", "/assets/index.c1.css", "/assets/kernel-e5.wasm", "/assets/planegcs.f6.wasm", "/viewer.webmanifest"]));
    expect(list).not.toContain("/assets/kernel.e5.wasm");
    expect(list).toContain("/assets/worker-h8.js");
    expect(list).not.toContain("/assets/lazy.d4.js");
    expect(list).not.toContain("/assets/other.g7.wasm");
  });
  it("changes its version with the files and writes a valid worker", () => {
    const a = buildVersion(["assets/a.1.js", "assets/b.2.js"], "core1");
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(buildVersion(["assets/b.2.js", "assets/a.1.js"], "core1")).toBe(a);
    expect(buildVersion(["assets/a.1.js", "assets/b.3.js"], "core1")).not.toBe(a);
    expect(buildVersion(["assets/a.1.js", "assets/b.2.js"], "core2")).not.toBe(a);
    const src = swSource({ version: a, precache: ["/assets/kernel.e5.wasm"] });
    expect(src).toContain(`"cadycam-viewer-${a}"`);
    expect(() => new Function(src)).not.toThrow();
  });
});
