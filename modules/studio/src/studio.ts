import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { Viewer } from "@solidus-cad/viewer";
import { saveBlob } from "@app/files.ts";
import { getViewer } from "@app/store.ts";
import { composeFrame, PALETTES } from "./compose.ts";
import { canEncodeFilms, FilmEncoder, type EncodedFilm } from "./encode.ts";
import { FilmCancelled, FilmPlayer } from "./player.ts";
import type { FilmRecipe, StepKind } from "./recipe.ts";
import { AppStage } from "./stage.ts";

/**
 * Shooting of a film in the application: the player poses the stage, each frame is captured from the 3D viewer at the
 * output size, composited (background, overlays) into a 2D canvas, then shown in real time (preview) or encoded
 * (record). One film at a time; the state is observed by the panel and the preview overlay.
 */

export type ShootMode = "preview" | "record";

export interface ShootState {
  mode: ShootMode | null;
  /** Frames done / total. */
  frame: number;
  total: number;
  /** Step being played (-1: intro, end card). */
  step: number;
  kind: StepKind | null;
  error: string | null;
}

export const [shoot, setShoot] = createStore<ShootState>({ mode: null, frame: 0, total: 0, step: -1, kind: null, error: null });

/** Canvas of the frames being played (shown by the overlay). */
const [frameCanvas, setFrameCanvas] = createSignal<HTMLCanvasElement | null>(null);
export { frameCanvas };

/** Last recorded film (kept for "Save video"). */
const [lastFilm, setLastFilm] = createSignal<{ film: EncodedFilm; name: string } | null>(null);
export { lastFilm };

let controller: AbortController | null = null;

export function cancelShoot(): void {
  controller?.abort();
}

export interface ShootResult {
  frames: number;
  duration: number;
  film?: EncodedFilm;
  vars: Record<string, unknown>;
}

/** Longest side of the preview frames (the preview is rendered smaller than the film, in real time). */
const PREVIEW_MAX = 960;

/** Plays (preview) or records a film. Throws FilmError (step), FilmCancelled or an encoder error. */
export async function shootFilm(recipe: FilmRecipe, mode: ShootMode): Promise<ShootResult> {
  if (shoot.mode) throw new Error("a film is already running");
  if (mode === "record" && !canEncodeFilms()) throw new Error("this browser cannot encode video (WebCodecs unavailable)");
  const ctl = (controller = new AbortController());
  const k = mode === "preview" ? Math.min(1, PREVIEW_MAX / Math.max(recipe.width, recipe.height)) : 1;
  const w = Math.max(2, Math.round((recipe.width * k) / 2) * 2);
  const h = Math.max(2, Math.round((recipe.height * k) / 2) * 2);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const stage = await AppStage.create(recipe);
  const player = new FilmPlayer(recipe, stage);
  const encoder = mode === "record" ? await FilmEncoder.create({ width: w, height: h, fps: recipe.fps }) : null;
  if (mode === "record" && !encoder) throw new Error("this browser cannot encode video (no H.264 nor VP9 encoder)");
  setShoot({ mode, frame: 0, total: player.timeline.totalFrames, step: -1, kind: null, error: null });
  setFrameCanvas(canvas);

  // Capture of the viewer, restarted when the view changes (new document, resized view).
  let cap: { v: Viewer; live: number } | null = null;
  const capture = (retry = true): HTMLCanvasElement | null => {
    const v = getViewer();
    if (cap && cap.v !== v) {
      cap.v.endCapture();
      cap = null;
    }
    if (!v) return null;
    if (!cap) {
      const live = Math.max(1, v.element.clientHeight);
      v.beginCapture(w, h);
      cap = { v, live };
    }
    stage.applyCamera(v, cap.live);
    const out = v.captureFrame();
    // Resized during the film (layout change): capture again at the output size.
    if (retry && (out.width !== w || out.height !== h)) {
      v.endCapture();
      cap = null;
      return capture(false);
    }
    return out;
  };

  const palette = PALETTES[recipe.theme];
  const composeOpts = { width: w, height: h, palette, brand: recipe.brand, afterView: (c: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) => stage.drawPreview(c, w, h) };
  const dt = 1000 / recipe.fps;
  let next = performance.now();
  try {
    const res = await player.play({
      signal: ctl.signal,
      onStep: (i, kind) => setShoot({ step: i, kind }),
      onFrame: async (f) => {
        composeFrame(ctx, capture(), f.overlay, composeOpts);
        setShoot("frame", f.frame + 1);
        if (encoder) {
          await encoder.add(canvas);
          // Let the page breathe (progress bar, cancel button).
          if (f.frame % 4 === 0) await new Promise((r) => setTimeout(r, 0));
        } else {
          // Real time: a frame every 1/fps; after a long tool call the clock restarts from now.
          next = Math.max(next + dt, performance.now() - dt);
          const wait = next - performance.now();
          await new Promise((r) => (wait > 1 ? setTimeout(r, wait) : requestAnimationFrame(() => r(undefined))));
        }
      },
    });
    const film = encoder ? await encoder.finish() : undefined;
    if (film) setLastFilm({ film, name: `${safeName(recipe.title || "film")}${film.ext}` });
    return { frames: res.frames, duration: res.duration, vars: res.vars, ...(film ? { film } : {}) };
  } catch (e) {
    encoder?.cancel();
    if (!(e instanceof FilmCancelled)) setShoot("error", (e as Error).message);
    throw e;
  } finally {
    (cap as { v: Viewer } | null)?.v.endCapture();
    stage.restore();
    controller = null;
    setShoot({ mode: null, step: -1, kind: null });
    setFrameCanvas(null);
  }
}

export const safeName = (s: string): string => s.replace(/[\\/:*?"<>|]+/g, "-").trim() || "film";

/** Saves the last recorded film (save dialog, or download): the file name, null if the user cancelled. */
export async function saveLastFilm(name?: string): Promise<string | null> {
  const last = lastFilm();
  if (!last) return null;
  const file = name ? `${safeName(name.replace(/\.(mp4|webm)$/i, ""))}${last.film.ext}` : last.name;
  try {
    await saveBlob(last.film.data, file, last.film.mime, last.film.ext);
    return file;
  } catch {
    return null;
  }
}
