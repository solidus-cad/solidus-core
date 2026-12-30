/**
 * Content of the Microsoft Store package: the files the NSIS installer puts in the installation folder, taken from a
 * Windows build (`tauri build --no-bundle`, see docs/STORE.md): main executable, external binaries (cad-kernel.exe)
 * and `bundle.resources` of the Tauri configuration actually used (tauri.conf.json, then tauri.windows.conf.json, then
 * the `--config` JSON of the release script, merged as Tauri does: JSON Merge Patch, RFC 7396).
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve, sep } from "node:path";

/** RFC 7396: objects merged key by key, null removes, anything else replaces. */
export function mergePatch(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = target !== null && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

/** Tauri configuration of a Windows build: base, platform file, then the extra `--config` objects. */
export function windowsConfig(tauriDir, extra = []) {
  const read = (f) => JSON.parse(readFileSync(join(tauriDir, f), "utf8"));
  let conf = read("tauri.conf.json");
  if (existsSync(join(tauriDir, "tauri.windows.conf.json"))) conf = mergePatch(conf, read("tauri.windows.conf.json"));
  for (const e of extra) conf = mergePatch(conf, e);
  return conf;
}

/** Target path inside the package, refused if it leaves the package folder. */
function inside(target) {
  const t = normalize(target.replace(/\\/g, "/")).replace(/^[/\\]+/, "");
  if (!t || t === "." || t.split(/[/\\]/).includes("..")) throw new Error(`chemin de ressource hors du paquet : ${target}`);
  return t.split(sep).join("/");
}

/**
 * Files to copy: [{ from (absolute), to (relative to the package root) }].
 * @param {object} conf       merged Tauri configuration
 * @param {string} tauriDir   apps/desktop/src-tauri
 * @param {string} targetDir  cargo output (target/x86_64-pc-windows-msvc/release)
 * @param {string} triple
 */
export function packageFiles(conf, tauriDir, targetDir, triple = "x86_64-pc-windows-msvc") {
  const files = [];
  files.push({ from: join(targetDir, "cad-desktop.exe"), to: "cad-desktop.exe" });
  for (const bin of conf.bundle?.externalBin ?? []) {
    const name = bin.split("/").pop();
    files.push({ from: resolve(tauriDir, `${bin}-${triple}.exe`), to: `${name}.exe` });
  }
  const resources = conf.bundle?.resources ?? {};
  if (Array.isArray(resources)) throw new Error("bundle.resources en liste : non pris en charge (attendu : objet source → cible)");
  for (const [src, dest] of Object.entries(resources)) {
    if (dest === null || dest === undefined) continue;
    if (/[*?[]/.test(src)) throw new Error(`motif de ressource non pris en charge : ${src}`);
    const from = resolve(tauriDir, src);
    if (!existsSync(from)) throw new Error(`ressource introuvable : ${from}`);
    if (statSync(from).isDirectory()) {
      for (const rel of walk(from)) files.push({ from: join(from, rel), to: inside(`${dest.replace(/\/+$/, "")}/${rel}`) });
    } else files.push({ from, to: inside(dest) });
  }
  const seen = new Map();
  for (const f of files) {
    const key = f.to.toLowerCase(); // Windows: case-insensitive names
    if (seen.has(key) && seen.get(key) !== f.from) throw new Error(`deux fichiers pour ${f.to} : ${seen.get(key)}, ${f.from}`);
    seen.set(key, f.from);
  }
  return files.filter((f, i) => files.findIndex((g) => g.to.toLowerCase() === f.to.toLowerCase()) === i);
}

function walk(dir, prefix = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

export function copyFiles(files, outDir) {
  for (const f of files) {
    if (!existsSync(f.from)) throw new Error(`fichier introuvable : ${f.from}`);
    const dest = join(outDir, f.to);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(f.from, dest);
  }
}
