import type { OverlayState } from "./player.ts";
import type { FilmTheme } from "./recipe.ts";

/**
 * Compositing of a film frame into a 2D canvas of the output size: background gradient of the theme (the WebGL canvas
 * of the viewer is transparent), 3D view, caption (lower third), title card, cursor with its click ripple, small
 * cadycam logo and end card.
 */

export interface FilmPalette {
  top: string;
  bottom: string;
  /** Text of the overlays. */
  ink: string;
  /** Plate behind captions and title cards. */
  plate: string;
  accent: string;
}

export const PALETTES: Record<FilmTheme, FilmPalette> = {
  light: { top: "#fbfcfd", bottom: "#dfe5ec", ink: "#0f172a", plate: "rgba(255,255,255,0.86)", accent: "#ff5a1f" },
  dark: { top: "#2a303a", bottom: "#14171c", ink: "#f8fafc", plate: "rgba(15,23,42,0.82)", accent: "#ff5a1f" },
};

export interface ComposeOptions {
  width: number;
  height: number;
  palette: FilmPalette;
  brand: boolean;
  /** Font family of the overlays. */
  font?: string;
  /** Draws over the 3D view, under the overlays (sketch being clicked). */
  afterView?: (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) => void;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const FONT = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';

// Logo paths (viewBox 8 8 84 84) of apps/web/public/cadycam-favicon.svg.
const LOGO_FACE = "M50,50 L84.6,30 L84.6,70 L50,90 Z";
const LOGO_HATCH = "M54.2,55.6 L80.5,40.4 L80.5,48.4 L54.2,63.6 L54.2,71.6 L80.5,56.4 L80.5,64.4 L54.2,79.6";
const LOGO_CUBE = "M50,50 L84.6,30 L50,10 L15.4,30 L15.4,70 L50,90 L50,50 L15.4,30 M50,90 L84.6,70 L84.6,30";

/** Draws the cube logo with its top-left corner at (x, y), `size` px wide. */
export function drawLogo(ctx: Ctx, x: number, y: number, size: number, ink: string, accent: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 84, size / 84);
  ctx.translate(-8, -8);
  ctx.fillStyle = accent;
  ctx.fill(new Path2D(LOGO_FACE));
  // Machined face: grooves cut out of the orange face.
  ctx.globalCompositeOperation = "destination-out";
  ctx.lineWidth = 3.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(LOGO_HATCH));
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5;
  ctx.stroke(new Path2D(LOGO_CUBE));
  ctx.restore();
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Lines of `text` fitting `maxWidth` with the current font (explicit line breaks kept). */
export function wrapText(measure: (s: string) => number, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (line && measure(tryLine) > maxWidth) {
        out.push(line);
        line = word;
      } else line = tryLine;
    }
    out.push(line);
  }
  return out;
}

export function drawBackground(ctx: Ctx, o: ComposeOptions): void {
  const g = ctx.createLinearGradient(0, 0, 0, o.height);
  g.addColorStop(0, o.palette.top);
  g.addColorStop(1, o.palette.bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, o.width, o.height);
}

function drawCaption(ctx: Ctx, o: ComposeOptions, text: string, alpha: number): void {
  const m = Math.min(o.width, o.height);
  const size = Math.round(m * 0.042);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `600 ${size}px ${o.font ?? FONT}`;
  const lines = wrapText((s) => ctx.measureText(s).width, text, o.width * 0.8);
  const lh = size * 1.3;
  const padX = size * 0.9;
  const padY = size * 0.6;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
  const h = lines.length * lh + padY * 2;
  const x = (o.width - w) / 2;
  // Lower third; a little higher on vertical films (platform buttons at the bottom).
  const y = o.height * (o.height > o.width ? 0.78 : 0.84) - h / 2 + (1 - alpha) * size * 0.4;
  ctx.fillStyle = o.palette.plate;
  roundRect(ctx, x, y, w, h, size * 0.45);
  ctx.fill();
  ctx.fillStyle = o.palette.accent;
  roundRect(ctx, x, y, size * 0.22, h, size * 0.11);
  ctx.fill();
  ctx.fillStyle = o.palette.ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((l, k) => ctx.fillText(l, o.width / 2, y + padY + lh * (k + 0.5)));
  ctx.restore();
}

function drawTitle(ctx: Ctx, o: ComposeOptions, title: string, subtitle: string | undefined, alpha: number): void {
  const m = Math.min(o.width, o.height);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = o.palette.plate;
  ctx.fillRect(0, 0, o.width, o.height);
  const size = Math.round(m * 0.085);
  const sub = Math.round(m * 0.04);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `400 ${sub}px ${o.font ?? FONT}`;
  const subLines = subtitle ? wrapText((s) => ctx.measureText(s).width, subtitle, o.width * 0.8) : [];
  ctx.font = `700 ${size}px ${o.font ?? FONT}`;
  const lines = wrapText((s) => ctx.measureText(s).width, title, o.width * 0.84);
  const total = lines.length * size * 1.15 + (subLines.length ? sub * 0.9 + subLines.length * sub * 1.3 : 0);
  let y = o.height / 2 - total / 2 + (1 - alpha) * size * 0.3;
  ctx.fillStyle = o.palette.ink;
  ctx.font = `700 ${size}px ${o.font ?? FONT}`;
  for (const l of lines) {
    ctx.fillText(l, o.width / 2, y + size * 0.575);
    y += size * 1.15;
  }
  // Accent rule between title and subtitle.
  ctx.fillStyle = o.palette.accent;
  ctx.fillRect(o.width / 2 - m * 0.04, y + sub * 0.2, m * 0.08, Math.max(2, m * 0.006));
  if (subLines.length) {
    y += sub * 0.9;
    ctx.fillStyle = o.palette.ink;
    ctx.globalAlpha = alpha * 0.8;
    ctx.font = `400 ${sub}px ${o.font ?? FONT}`;
    for (const l of subLines) {
      ctx.fillText(l, o.width / 2, y + sub * 0.65);
      y += sub * 1.3;
    }
  }
  ctx.restore();
}

/** Arrow pointer (tip at 0,0), 24 units tall. */
const CURSOR_PATH = "M0,0 L0,19 L4.6,14.8 L7.8,22 L11,20.6 L7.9,13.6 L14,13.4 Z";

function drawCursor(ctx: Ctx, o: ComposeOptions, c: NonNullable<OverlayState["cursor"]>): void {
  const m = Math.min(o.width, o.height);
  const x = c.pos[0] * o.width;
  const y = c.pos[1] * o.height;
  ctx.save();
  if (c.ripple !== null) {
    const r = m * (0.012 + 0.045 * c.ripple);
    ctx.globalAlpha = c.alpha * (1 - c.ripple) * 0.9;
    ctx.strokeStyle = o.palette.accent;
    ctx.lineWidth = m * 0.006;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = c.alpha * (1 - c.ripple) * 0.35;
    ctx.fillStyle = o.palette.accent;
    ctx.fill();
  }
  ctx.globalAlpha = c.alpha;
  const k = (m * 0.045) / 24;
  ctx.translate(x, y);
  ctx.scale(k, k);
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  const p = new Path2D(CURSOR_PATH);
  ctx.fillStyle = "#ffffff";
  ctx.fill(p);
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 1.4;
  ctx.lineJoin = "round";
  ctx.stroke(p);
  ctx.restore();
}

function drawBrandMark(ctx: Ctx, o: ComposeOptions, alpha: number): void {
  const m = Math.min(o.width, o.height);
  const size = m * 0.05;
  const pad = m * 0.035;
  ctx.save();
  ctx.globalAlpha = alpha * 0.85;
  ctx.font = `700 ${Math.round(size * 0.5)}px ${o.font ?? FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  const x = o.width - pad;
  const y = o.height - pad - size / 2;
  ctx.fillStyle = o.palette.ink;
  ctx.fillText("cadycam", x, y);
  const tw = ctx.measureText("cadycam").width;
  drawLogo(ctx, x - tw - size * 1.1, y - size / 2, size, o.palette.ink, o.palette.accent);
  ctx.restore();
}

function drawEndCard(ctx: Ctx, o: ComposeOptions, alpha: number): void {
  const m = Math.min(o.width, o.height);
  ctx.save();
  ctx.globalAlpha = alpha;
  drawBackground(ctx, o);
  const size = m * 0.22;
  drawLogo(ctx, (o.width - size) / 2, o.height / 2 - size * 0.85, size, o.palette.ink, o.palette.accent);
  ctx.fillStyle = o.palette.ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(m * 0.075)}px ${o.font ?? FONT}`;
  ctx.fillText("cadycam", o.width / 2, o.height / 2 + size * 0.45);
  ctx.globalAlpha = alpha * 0.7;
  ctx.font = `400 ${Math.round(m * 0.032)}px ${o.font ?? FONT}`;
  ctx.fillText("cadycam.com", o.width / 2, o.height / 2 + size * 0.45 + m * 0.07);
  ctx.restore();
}

/**
 * Draws a frame: background, `view` (capture of the 3D view at the output size, transparent background; scaled to
 * cover the frame if its size differs), then the overlays.
 */
export function composeFrame(ctx: Ctx, view: CanvasImageSource | null, overlay: OverlayState, o: ComposeOptions): void {
  drawBackground(ctx, o);
  if (view) {
    const vw = (view as { width: number }).width || o.width;
    const vh = (view as { height: number }).height || o.height;
    const k = Math.max(o.width / vw, o.height / vh);
    const w = vw * k;
    const h = vh * k;
    ctx.drawImage(view, (o.width - w) / 2, (o.height - h) / 2, w, h);
  }
  o.afterView?.(ctx);
  if (overlay.title) drawTitle(ctx, o, overlay.title.text, overlay.title.subtitle, overlay.title.alpha);
  if (overlay.caption) drawCaption(ctx, o, overlay.caption.text, overlay.caption.alpha);
  if (overlay.cursor && overlay.cursor.alpha > 0) drawCursor(ctx, o, overlay.cursor);
  if (o.brand && overlay.endCard < 1) drawBrandMark(ctx, o, 1 - overlay.endCard);
  if (overlay.endCard > 0) drawEndCard(ctx, o, overlay.endCard);
}
