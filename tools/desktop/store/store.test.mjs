// Microsoft Store package: manifest, assets and package content. Run: node --test tools/desktop/store/store.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assetPlan, assetSvg } from "./assets.mjs";
import { mergePatch, packageFiles, windowsConfig } from "./layout.mjs";
import { FILE_TYPES, THUMBNAIL_CLSID, msixVersion, renderManifest, usesPlaceholders, xmlEscape } from "./manifest.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tauriDir = join(root, "apps/desktop/src-tauri");

test("version YEAR.N.P → YEAR.N.P.0", () => {
  assert.equal(msixVersion("2026.3.2"), "2026.3.2.0");
  assert.equal(msixVersion("2027.1.0"), "2027.1.0.0");
  assert.equal(msixVersion("2026.3.2.0"), "2026.3.2.0");
  assert.throws(() => msixVersion("2026.3.2.1"), /4e partie/);
  assert.throws(() => msixVersion("2026.3.2-beta.1"));
  assert.throws(() => msixVersion("2026.3"));
  assert.throws(() => msixVersion("70000.1.0"), /65535/);
});

test("XML escaping", () => {
  assert.equal(xmlEscape(`a&b<c>"d"'e'`), "a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;");
  const xml = renderManifest({ version: "2026.3.2", publisher: 'CN=Copo & "Co"', publisherDisplayName: "Guillaume <Sion>" });
  assert.match(xml, /Publisher="CN=Copo &amp; &quot;Co&quot;"/);
  assert.match(xml, /<PublisherDisplayName>Guillaume &lt;Sion&gt;<\/PublisherDisplayName>/);
  assert.ok(!xml.includes("<Sion>"));
});

test("identity: placeholders until the Partner Center values are given", () => {
  const p = { version: "2026.3.2" };
  assert.ok(usesPlaceholders(p));
  const xml = renderManifest(p);
  assert.match(xml, /<Identity Name="STORE-IDENTITY-NAME" Publisher="CN=STORE-PUBLISHER" Version="2026.3.2.0" ProcessorArchitecture="x64"\/>/);
  const real = { version: "2026.3.2", identityName: "12345Copo.cadycam", publisher: "CN=1A2B3C4D-0000-1111-2222-333344445555", publisherDisplayName: "Copo Software" };
  assert.ok(!usesPlaceholders(real));
  assert.match(renderManifest(real), /<Identity Name="12345Copo.cadycam" Publisher="CN=1A2B3C4D-0000-1111-2222-333344445555"/);
  assert.throws(() => renderManifest({ ...real, identityName: "cady cam" }), /Identity Name/);
  assert.throws(() => renderManifest({ ...real, publisher: "Copo Software" }), /Publisher/);
});

test("Windows 10 1809+, desktop, full trust, languages", () => {
  const xml = renderManifest({ version: "2026.3.2" });
  assert.match(xml, /<TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0"/);
  assert.match(xml, /<Application Id="cadycam" Executable="cad-desktop.exe" EntryPoint="Windows.FullTrustApplication">/);
  assert.match(xml, /<rescap:Capability Name="runFullTrust"\/>/);
  assert.match(xml, /<Capability Name="internetClient"\/>/);
  assert.match(xml, /<Resource Language="fr-FR"\/>\s*<Resource Language="en-US"\/>/);
  // Foundation capabilities before the restricted ones.
  assert.ok(xml.indexOf("internetClient") < xml.indexOf("runFullTrust"));
  for (const asset of ["StoreLogo", "Square150x150Logo", "Square44x44Logo", "Wide310x150Logo", "LargeTile", "SmallTile", "SplashScreen"])
    assert.ok(xml.includes(`Assets\\${asset}.png`), asset);
});

test("file types, cadycam:// scheme and thumbnail handler", () => {
  const xml = renderManifest({ version: "2026.3.2" });
  for (const t of FILE_TYPES) {
    assert.match(xml, new RegExp(`<uap:FileTypeAssociation Name="${t.name}">`));
    assert.ok(xml.includes(`<uap:FileType ContentType="${t.mime}">${t.ext}</uap:FileType>`), t.ext);
  }
  assert.match(xml, /<uap3:Protocol Name="cadycam" Parameters="&quot;%1&quot;"\/>/);
  // Thumbnails: .vpart and .vasm only, one COM class in a surrogate (dllhost) server.
  assert.equal(xml.split(`<desktop2:ThumbnailHandler Clsid="${THUMBNAIL_CLSID}"/>`).length - 1, 2);
  assert.match(xml, new RegExp(`<com:Class Id="${THUMBNAIL_CLSID}" Path="solidus_thumbnail.dll" ThreadingModel="STA"/>`));
  const vdrw = xml.slice(xml.indexOf('Name="vdrw"'), xml.indexOf("</uap:FileTypeAssociation>", xml.indexOf('Name="vdrw"')));
  assert.ok(!vdrw.includes("ThumbnailHandler"));
  // Same CLSID as the NSIS installer.
  const hooks = readFileSync(join(tauriDir, "windows/hooks.nsh"), "utf8");
  assert.ok(hooks.includes(`{${THUMBNAIL_CLSID}}`));
  // Same file types as tauri.conf.json.
  const conf = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8"));
  assert.deepEqual(conf.bundle.fileAssociations.flatMap((a) => a.ext).sort(), FILE_TYPES.map((t) => t.name).sort());
  const off = renderManifest({ version: "2026.3.2", thumbnails: false });
  assert.ok(!off.includes("ThumbnailHandler") && !off.includes("windows.comServer"));
});

test("JSON Merge Patch as Tauri merges --config", () => {
  assert.deepEqual(mergePatch({ a: 1, b: { c: 2, d: 3 } }, { b: { c: null, e: 4 }, f: [1] }), { a: 1, b: { d: 3, e: 4 }, f: [1] });
  assert.deepEqual(mergePatch({ a: [1, 2] }, { a: [3] }), { a: [3] });
});

test("package content: executables and resources of the Windows configuration", () => {
  const tmp = mkdtempSync(join(tmpdir(), "store-"));
  try {
    const conf = windowsConfig(tauriDir, [{ bundle: { resources: { "../../../cad.config.toml": null } } }]);
    // The resource files must exist: missing build outputs replaced by empty files in a fake src-tauri.
    const fake = join(tmp, "apps/desktop/src-tauri");
    const res = conf.bundle.resources;
    mkdirSync(fake, { recursive: true });
    for (const src of Object.keys(res)) {
      const p = resolve(fake, src);
      if (src.endsWith("/")) {
        mkdirSync(join(p, "sub"), { recursive: true });
        writeFileSync(join(p, "sub", "tool.exe"), "");
      } else {
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, "");
      }
    }
    const files = packageFiles(conf, fake, join(tmp, "target"));
    const to = files.map((f) => f.to);
    assert.equal(to[0], "cad-desktop.exe");
    assert.ok(to.includes("cad-kernel.exe"));
    assert.ok(files.find((f) => f.to === "cad-kernel.exe").from.endsWith("binaries/cad-kernel-x86_64-pc-windows-msvc.exe"));
    assert.ok(to.includes("solidus_thumbnail.dll"));
    assert.ok(to.includes("licenses/LICENSE.txt"));
    assert.ok(to.includes("helpers/sub/tool.exe"));
    assert.ok(!to.includes("cad.config.default.toml"), "removed by the --config patch");
    assert.ok(to.every((t) => !t.startsWith("/") && !t.includes("..")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("assets: unqualified files at scale 200 without resources.pri, qualified variants with it", () => {
  const plain = assetPlan();
  const byName = Object.fromEntries(plain.map((a) => [a.file, a]));
  assert.deepEqual([byName["Square44x44Logo.png"].w, byName["Square44x44Logo.png"].h], [88, 88]);
  assert.deepEqual([byName["Wide310x150Logo.png"].w, byName["Wide310x150Logo.png"].h], [620, 300]);
  assert.ok(byName["SplashScreen.png"] && byName["StoreLogo.png"] && byName["FileIcon.png"]);
  assert.ok(plain.every((a) => !a.file.includes(".scale-")));
  const pri = assetPlan({ pri: true }).map((a) => a.file);
  for (const f of [
    "Square44x44Logo.scale-100.png",
    "Square44x44Logo.scale-400.png",
    "Square44x44Logo.targetsize-16.png",
    "Square44x44Logo.targetsize-256_altform-unplated.png",
    "Square150x150Logo.scale-200.png",
    "Wide310x150Logo.scale-400.png",
    "LargeTile.scale-100.png",
    "SmallTile.scale-200.png",
    "StoreLogo.scale-400.png",
    "SplashScreen.scale-400.png",
    "FileIcon.targetsize-48.png",
  ])
    assert.ok(pri.includes(f), f);
  const svg = assetSvg(readFileSync(join(root, "apps/desktop/icon.svg"), "utf8"), { w: 620, h: 300, icon: 198 });
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="620" height="300" viewBox="0 0 620 300"><svg x="211" y="51" width="198" height="198" viewBox="113 57 65 65">/);
});
