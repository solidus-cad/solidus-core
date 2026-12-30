#!/usr/bin/env node
/**
 * Microsoft Store package (MSIX, unsigned: the Store signs it) of the desktop application, from a Windows build made
 * with `tauri build --no-bundle` (see docs/STORE.md).
 *
 *   node tools/desktop/store.mjs layout --target-dir <cargo release dir> --out <dir> [--config <tauri --config JSON file>…]
 *        [--version 2026.3.2] [--pri] [--no-thumbnails]
 *        package folder: executables, resources of the Tauri configuration, Assets/, AppxManifest.xml
 *   node tools/desktop/store.mjs manifest --version 2026.3.2 [--no-thumbnails]       AppxManifest.xml on stdout
 *   node tools/desktop/store.mjs pack --layout <dir> --out <file.msix> [--makemsix <path>]
 *        MSIX with Microsoft's makemsix (github.com/microsoft/msix-packaging, tools/desktop/store/install-tools.sh)
 *
 * Partner Center identity (docs/STORE.md): STORE_IDENTITY_NAME, STORE_PUBLISHER (CN=…), STORE_PUBLISHER_DISPLAY in the
 * environment; placeholders otherwise (local test package only).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeAssets } from "./store/assets.mjs";
import { copyFiles, packageFiles, windowsConfig } from "./store/layout.mjs";
import { renderManifest, usesPlaceholders } from "./store/manifest.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tauriDir = join(root, "apps/desktop/src-tauri");

const fail = (msg) => {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
};
const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i > 0 ? argv[i + 1] : undefined;
};
const args = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
const flag = (name) => argv.includes(`--${name}`);

function manifestParams() {
  const version = arg("version") ?? JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8")).version;
  return {
    version,
    identityName: process.env.STORE_IDENTITY_NAME || undefined,
    publisher: process.env.STORE_PUBLISHER || undefined,
    publisherDisplayName: process.env.STORE_PUBLISHER_DISPLAY || undefined,
    thumbnails: !flag("no-thumbnails"),
  };
}

function manifest() {
  const p = manifestParams();
  const xml = renderManifest(p);
  if (usesPlaceholders(p)) console.warn("⚠ identité Partner Center absente : valeurs provisoires (paquet de test seulement)");
  return xml;
}

function layout() {
  const targetDir = arg("target-dir");
  const out = arg("out");
  if (!targetDir || !out) fail("--target-dir <dossier cargo release> et --out <dossier> requis");
  if (existsSync(out)) fail(`${out} existe déjà : le supprimer d'abord (dossier du paquet construit de zéro)`);
  const extra = args("config").map((f) => JSON.parse(readFileSync(f, "utf8")));
  const conf = windowsConfig(tauriDir, extra);
  const files = packageFiles(conf, tauriDir, targetDir);
  if (!flag("no-thumbnails") && !files.some((f) => f.to.toLowerCase() === "solidus_thumbnail.dll"))
    fail("solidus_thumbnail.dll absente des ressources (tauri.windows.conf.json) : relancer avec --no-thumbnails ?");
  copyFiles(files, out);
  const plan = writeAssets(readFileSync(join(root, "apps/desktop/icon.svg"), "utf8"), join(out, "Assets"), { pri: flag("pri") });
  writeFileSync(join(out, "AppxManifest.xml"), manifest());
  console.log(`✔ ${out} : ${files.length} fichiers, ${plan.length} images, AppxManifest.xml`);
  if (flag("pri")) console.log("  --pri : produire resources.pri sous Windows (makepri, docs/STORE.md) avant `pack`.");
}

function pack() {
  const dir = arg("layout");
  const out = arg("out");
  if (!dir || !out) fail("--layout <dossier> et --out <fichier.msix> requis");
  if (!existsSync(join(dir, "AppxManifest.xml"))) fail(`${dir}/AppxManifest.xml absent : lancer layout d'abord`);
  const makemsix = arg("makemsix") ?? process.env.MAKEMSIX ?? "makemsix";
  rmSync(out, { force: true });
  const r = spawnSync(makemsix, ["pack", "-d", dir, "-p", out], { stdio: "inherit" });
  if (r.error) fail(`${makemsix} introuvable (tools/desktop/store/install-tools.sh) : ${r.error.message}`);
  if (r.status !== 0) fail(`échec de makemsix pack (code ${r.status})`);
  console.log(`✔ ${out}`);
}

switch (argv[0]) {
  case "layout":
    layout();
    break;
  case "manifest":
    process.stdout.write(manifest());
    break;
  case "pack":
    pack();
    break;
  default:
    fail("commande attendue : layout | manifest | pack (voir l'en-tête de tools/desktop/store.mjs)");
}
