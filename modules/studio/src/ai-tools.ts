import type { AiToolOutcome, AiToolSpec } from "@app/host.ts";
import { buildTimeline } from "./player.ts";
import { FILM_FORMAT, formatError, parseRecipe, STEP_KINDS, type FilmRecipe } from "./recipe.ts";

/**
 * Tools of the AI assistants for the film studio. `film_validate` checks a recipe without touching the document;
 * `film_play` previews it in the application and `film_record` shoots and saves the video (they run the recipe's
 * design tools on the open documents). The shooting code is loaded on demand (DOM only).
 */

type Tool = { spec: AiToolSpec; run: (a: Record<string, unknown>) => Promise<AiToolOutcome> };

const text = (v: unknown, isError = false): AiToolOutcome => ({ content: [{ type: "text", text: JSON.stringify(v) }], ...(isError ? { isError } : {}) });

export const RECIPE_SCHEMA = {
  type: "object",
  description:
    `Film recipe (JSON, saved as .cyfilm): {"format": "${FILM_FORMAT}", "version": 1, "title": text, "size": "1920x1080" | "1080x1920" | "1080x1080", ` +
    '"fps": 30, "theme": "light" | "dark", "brand": true (cadycam title card at the start, logo, end card), "steps": [...]}. ' +
    `Steps play in order on a virtual clock; each step is an object with exactly one of the keys ${STEP_KINDS.join(", ")}, plus an optional "ms" (duration on screen). ` +
    'tool: {"tool": "<design tool name>", "args": {...}, "as": "name"} runs a design tool (new_document, create_sketch, add_feature, set_appearance, insert_component, add_mate…) while the clock is frozen, then holds the result; ' +
    'its JSON result is stored under "as" and later args may reference it as "$name.path" (e.g. "$sk.id"). ' +
    'camera: {"camera": {"target": [x,y,z] mm, "az": deg, "el": deg, "r": mm}, "ms", "ease": "linear"|"in"|"out"|"inOut"} animated move; az 0 looks from the front (-Y), 90 from the right (+X); el is the height angle (90 = top view); r is the radius framed in the smaller side of the frame (orthographic). Omitted fields keep their value. ' +
    'orbit: {"orbit": {"target", "from": deg, "to": deg, "el", "r"}, "ms"} turns around the target. fit: {"fit": true} frames the whole model (keeps az/el). ' +
    'caption: {"caption": text, "ms"} lower-third text; it plays over the following steps unless "hold": true. title: {"title": text, "subtitle": text, "ms"} full title card. ' +
    'display: {"display": "shaded"|"edges"|"wireframe"|"hiddenLines"}. section: {"section": {"plane": "XY"|"XZ"|"YZ", "offset": mm, "flip": bool}} or {"section": false}. ' +
    'explode: {"explode": 0..1, "ms"} animates the exploded view of the active assembly. ' +
    'sketchClicks: {"sketchClicks": {"plane": "XY"|"XZ"|"YZ", "offset": mm, "points": [[x,y],...], "closed": bool, "spline": bool}, "ms": per point, "as": "sk"} the cursor clicks each point in the view while the sketch grows, then the sketch is created in the active part (polygon/polyline, or a smooth spline through the points with "spline": true; closed spline = periodic); "$sk.id" is the sketch id for add_feature. Plane frames: XY (x→X, y→Y), XZ (x→X, y→Z), YZ (x→Y, y→Z). ' +
    'motion: {"motion": {"study": name, "from": s, "to": s}} plays a Motion study of the active assembly (duration = to - from unless "ms"). ' +
    'wait: {"wait": ms}. cursor: {"cursor": {"to": [x,y,z] | "hide"}, "ms"} moves or hides the pointer. ' +
    'Typical film: new_document part, a top camera (el 90) for sketchClicks, add_feature extrude with "$sk.id", fit, orbit, a caption or two.',
};

/** Recipe argument parsed, or an error outcome listing the problems with their step index. */
function recipeOf(a: Record<string, unknown>): { recipe: FilmRecipe } | { error: AiToolOutcome } {
  const r = parseRecipe(a.recipe);
  if (!r.ok) return { error: text({ ok: false, errors: r.errors.map(formatError), warnings: r.warnings.map(formatError) }, true) };
  return { recipe: r.recipe };
}

const failure = (e: unknown): AiToolOutcome => {
  const step = (e as { step?: number }).step;
  return text({ ok: false, ...(step !== undefined ? { step } : {}), error: (e as Error).message }, true);
};

export const studioAiTools: Tool[] = [
  {
    spec: {
      name: "film_validate",
      description:
        "Checks a film recipe of the studio (.cyfilm) without running it: errors with the step index and the JSON path, warnings, and the timeline (duration, frames, start of each step in seconds).",
      input_schema: { type: "object", properties: { recipe: RECIPE_SCHEMA }, required: ["recipe"] },
      annotations: { title: "Validate a film recipe", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async run(a) {
      const r = parseRecipe(a.recipe);
      if (!r.ok) return text({ ok: false, errors: r.errors.map(formatError), warnings: r.warnings.map(formatError) }, true);
      const tl = buildTimeline(r.recipe);
      return text({
        ok: true,
        warnings: r.warnings.map(formatError),
        size: r.recipe.size,
        fps: r.recipe.fps,
        duration: Math.round(tl.duration * 100) / 100,
        frames: tl.totalFrames,
        steps: tl.segments.filter((s) => s.index >= 0).map((s) => ({ step: s.index, kind: s.kind, at: Math.round((s.start / tl.fps) * 100) / 100 })),
      });
    },
  },
  {
    spec: {
      name: "film_play",
      description:
        "Plays a film recipe of the studio in the application, in real time and without recording (preview shown over the window). " +
        "The recipe's tool steps really run (they create or change documents, undoable). Returns the duration, the frame count and the values stored with \"as\"; on failure, the step index (0-based) and the error. " +
        "Validate first with film_validate.",
      input_schema: { type: "object", properties: { recipe: RECIPE_SCHEMA }, required: ["recipe"] },
      annotations: { title: "Preview a film", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async run(a) {
      const r = recipeOf(a);
      if ("error" in r) return r.error;
      try {
        const { shootFilm } = await import("./studio.ts");
        const res = await shootFilm(r.recipe, "preview");
        return text({ ok: true, duration: Math.round(res.duration * 100) / 100, frames: res.frames, vars: res.vars });
      } catch (e) {
        return failure(e);
      }
    },
  },
  {
    spec: {
      name: "film_record",
      description:
        "Shoots a film recipe of the studio: plays it frame by frame offline (deterministic, not real time), encodes the video (MP4 H.264, WebM VP9 if H.264 is unavailable) " +
        "and saves it (download in the browser, save dialog in the desktop application). The recipe's tool steps really run. " +
        "Returns the file name, its size in bytes, the duration in seconds, the frame count, the size and the codec; on failure, the step index (0-based) and the error.",
      input_schema: {
        type: "object",
        properties: { recipe: RECIPE_SCHEMA, file: { type: "string", description: "File name of the video (default: the recipe title); the extension is added." } },
        required: ["recipe"],
      },
      annotations: { title: "Record a film", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async run(a) {
      const r = recipeOf(a);
      if ("error" in r) return r.error;
      try {
        const { saveLastFilm, shootFilm } = await import("./studio.ts");
        const res = await shootFilm(r.recipe, "record");
        const film = res.film!;
        const name = await saveLastFilm(typeof a.file === "string" && a.file.trim() ? a.file.trim() : undefined);
        return text({
          ok: true,
          file: name,
          saved: name !== null,
          bytes: film.data.byteLength,
          duration: Math.round(film.duration * 100) / 100,
          frames: film.frames,
          size: r.recipe.size,
          codec: film.codec,
          mime: film.mime,
        });
      } catch (e) {
        return failure(e);
      }
    },
  },
];
