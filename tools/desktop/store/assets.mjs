/**
 * Visual assets of the Microsoft Store package, drawn from apps/desktop/icon.svg (the source of the application icons)
 * at build time; nothing is committed. Rasterizer: `rsvg-convert` (librsvg2-bin), otherwise ImageMagick (`magick` or
 * `convert`), see tools/desktop/store/install-tools.sh.
 *
 * Without resources.pri (default, see docs/STORE.md), Windows only reads the unqualified files named in the manifest
 * (Assets\Square44x44Logo.png…): they are drawn at the scale-200 size. With `pri: true`, the qualified variants
 * (scale-100/200/400, targetsize-16…256 and altform-unplated) are written instead, for makepri.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Logos of the manifest: size at scale 100, part of the height taken by the icon. */
const LOGOS = [
  { name: "Square44x44Logo", w: 44, h: 44, fill: 1, targetsizes: true },
  { name: "Square150x150Logo", w: 150, h: 150, fill: 0.66 },
  { name: "Wide310x150Logo", w: 310, h: 150, fill: 0.66 },
  { name: "LargeTile", w: 310, h: 310, fill: 0.5 },
  { name: "SmallTile", w: 71, h: 71, fill: 0.8 },
  { name: "StoreLogo", w: 50, h: 50, fill: 1 },
  { name: "SplashScreen", w: 620, h: 300, fill: 0.5 },
];
const SCALES = [100, 200, 400];
const TARGET_SIZES = [16, 24, 32, 48, 256];
/** Icon of the associated documents (uap:FileTypeAssociation/uap:Logo): target sizes only. */
const FILE_ICON = "FileIcon";

/**
 * Images to draw: [{ file, w, h, icon }] (icon = side of the square icon, centred).
 * @param {{ pri?: boolean }} [o]
 */
export function assetPlan({ pri = false } = {}) {
  const plan = [];
  const add = (file, w, h, fill) => plan.push({ file, w, h, icon: Math.max(1, Math.round(Math.min(w, h) * fill)) });
  for (const l of LOGOS) {
    if (!pri) {
      add(`${l.name}.png`, l.w * 2, l.h * 2, l.fill);
      continue;
    }
    for (const s of SCALES) add(`${l.name}.scale-${s}.png`, Math.round((l.w * s) / 100), Math.round((l.h * s) / 100), l.fill);
    if (l.targetsizes)
      for (const t of TARGET_SIZES) {
        add(`${l.name}.targetsize-${t}.png`, t, t, 1);
        add(`${l.name}.targetsize-${t}_altform-unplated.png`, t, t, 1);
      }
  }
  if (pri) for (const t of TARGET_SIZES) add(`${FILE_ICON}.targetsize-${t}.png`, t, t, 1);
  else add(`${FILE_ICON}.png`, 256, 256, 1);
  return plan;
}

/** SVG of one asset: the icon (root viewBox kept) centred on a transparent w × h canvas. */
export function assetSvg(iconSvg, { w, h, icon }) {
  const root = /<svg\b([^>]*)>/i.exec(iconSvg);
  const end = iconSvg.lastIndexOf("</svg>");
  if (!root || end < 0) throw new Error("icône SVG illisible");
  const viewBox = /viewBox="([^"]+)"/.exec(root[1])?.[1];
  if (!viewBox) throw new Error("icône SVG sans viewBox");
  const inner = iconSvg.slice(root.index + root[0].length, end);
  const x = Math.round((w - icon) / 2);
  const y = Math.round((h - icon) / 2);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<svg x="${x}" y="${y}" width="${icon}" height="${icon}" viewBox="${viewBox}">${inner}</svg></svg>\n`
  );
}

function has(cmd) {
  return spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
}

/** Rasterizer found on this machine, or an error naming the packages to install. */
export function findRasterizer() {
  if (has("rsvg-convert")) return (svg, out, w, h) => spawnSync("rsvg-convert", ["-w", String(w), "-h", String(h), "-o", out], { input: svg });
  for (const im of ["magick", "convert"])
    if (has(im)) return (svg, out) => spawnSync(im, ["-background", "none", "svg:-", `png32:${out}`], { input: svg });
  throw new Error("ni rsvg-convert ni ImageMagick : apt-get install librsvg2-bin (ou imagemagick), voir tools/desktop/store/install-tools.sh");
}

/** Draws the assets of the plan into `dir` (Assets/ of the package). */
export function writeAssets(iconSvg, dir, o = {}) {
  const raster = findRasterizer();
  mkdirSync(dir, { recursive: true });
  const plan = assetPlan(o);
  for (const a of plan) {
    const svg = assetSvg(iconSvg, a);
    const out = join(dir, a.file);
    const r = raster(svg, out, a.w, a.h);
    if (r.status !== 0) {
      writeFileSync(`${out}.svg`, svg);
      throw new Error(`échec du rendu de ${a.file} (${r.stderr?.toString().trim() ?? r.error})`);
    }
  }
  return plan;
}
