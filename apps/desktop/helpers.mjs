#!/usr/bin/env node
/**
 * Native helper programs of the modules built into the application (e.g. `topopt-native`, multi-core solver of the
 * topology optimisation), run by the `beforeBuildCommand` of the installers, after the web build.
 *
 * Modules: those of `CAD_EXTENSIONS` (entry points `…/ext/<name>/src/extension.tsx`, set by the release scripts).
 * A module has helpers when `ext/<name>/kernel/Cargo.toml` declares `[[bin]]` targets that require its `native`
 * feature; they are built (`cargo build --release --features native`, cargo-xwin for Windows from Linux) and copied
 * into src-tauri/binaries/helpers/, bundled as the `helpers/` resource folder (tauri.conf.json), where
 * src-tauri/src/helpers.rs finds them. The folder is emptied first: a module left out takes its helpers with it.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const out = join(here, "src-tauri/binaries/helpers");
const crossTarget = process.env.CAD_DESKTOP_TARGET || "";
const windows = process.platform === "win32" || crossTarget.includes("windows");
const target = windows && process.platform !== "win32" ? "x86_64-pc-windows-msvc" : crossTarget;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// Never empty: the resource folder of tauri.conf.json must exist and match something.
writeFileSync(join(out, "README.txt"), "Native helper programs of the modules (see apps/desktop/helpers.mjs).\n");

const modules = (process.env.CAD_EXTENSIONS || "")
  .split(",")
  .map((e) => /ext\/([^/]+)\/src\/extension\.tsx$/.exec(e.trim())?.[1])
  .filter(Boolean);

for (const name of modules) {
  const kernel = join(root, "ext", name, "kernel");
  const manifest = join(kernel, "Cargo.toml");
  if (!existsSync(manifest)) continue;
  // [[bin]] sections requiring the native feature: name = "…" … required-features = ["native"]
  const bins = readFileSync(manifest, "utf8")
    .split(/^\[\[bin\]\]\s*$/m)
    .slice(1)
    .map((s) => s.split(/^\[/m)[0])
    .filter((s) => /required-features\s*=\s*\[[^\]]*"native"/.test(s))
    .map((s) => /^name\s*=\s*"([^"]+)"/m.exec(s)?.[1])
    .filter(Boolean);
  if (!bins.length) continue;
  const args = [...(target ? ["xwin", "build", "--target", target] : ["build"]), "--release", "--features", "native"];
  for (const b of bins) args.push("--bin", b);
  if (process.platform === "win32" && target) args.splice(0, 1); // cargo-xwin is for cross builds only
  console.log(`[helpers] ext/${name}: ${bins.join(", ")}`);
  const r = spawnSync("cargo", args, { cwd: kernel, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
  const dir = join(kernel, "target", target, "release");
  for (const b of bins) {
    const exe = windows ? `${b}.exe` : b;
    copyFileSync(join(dir, exe), join(out, exe));
    if (!windows) chmodSync(join(out, exe), 0o755);
  }
}
console.log(`[helpers] ${readdirSync(out).filter((f) => f !== "README.txt").join(", ") || "none"}`);
