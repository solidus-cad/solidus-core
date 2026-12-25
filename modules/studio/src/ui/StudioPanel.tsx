import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { saveBlob } from "@app/files.ts";
import { toolRunner } from "@app/host.ts";
import { setMessage } from "@app/store.ts";
import { buildTimeline, FilmCancelled, FilmError } from "../player.ts";
import { parseRecipe, SIZES, type FilmRecipe, type RecipeError } from "../recipe.ts";
import { cancelShoot, frameCanvas, lastFilm, safeName, saveLastFilm, shoot, shootFilm, type ShootMode } from "../studio.ts";
import { st } from "../texts.ts";
import { EXAMPLE_RECIPE } from "../example.ts";
import "./studio.css";

/** Studio panel open (button of the Tools tab). */
const [studioOpen, setStudioOpen] = createSignal(false);
export { studioOpen, setStudioOpen };

const DRAFT_KEY = "cad.studio.recipe";
const [source, setSource] = createSignal<string>(readDraft());

function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) || EXAMPLE_RECIPE;
  } catch {
    return EXAMPLE_RECIPE;
  }
}

type SizeChoice = "recipe" | (typeof SIZES)[number];
const [size, setSize] = createSignal<SizeChoice>("recipe");

/** Recipe of the panel with the chosen output size. */
function withSize(r: FilmRecipe, s: SizeChoice): FilmRecipe {
  if (s === "recipe") return r;
  const [w, h] = s.split("x").map(Number) as [number, number];
  return { ...r, size: s, width: w, height: h };
}

const where = (e: RecipeError): string => (e.step !== undefined ? `${st("studio.step")} ${e.step + 1}` : st("studio.header"));

/** Plays or records the recipe of the panel; errors and cancellation reported in the status bar. */
async function run(recipe: FilmRecipe, mode: ShootMode): Promise<void> {
  try {
    const res = await shootFilm(recipe, mode);
    if (res.film) await saveLastFilm();
  } catch (e) {
    if (e instanceof FilmCancelled) setMessage(st("studio.cancelled"));
    else if (e instanceof FilmError) setMessage(`${st("studio.failed")} (${st("studio.step")} ${e.step + 1}): ${e.message.replace(/^step \d+: /, "")}`);
    else setMessage(`${st("studio.failed")}: ${(e as Error).message}`);
  }
}

export function StudioPanel() {
  createEffect(() => document.documentElement.style.setProperty("--right-w", "380px"));
  onCleanup(() => document.documentElement.style.removeProperty("--right-w"));
  createEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, source());
    } catch {
      /* storage full or disabled */
    }
  });

  const parsed = createMemo(() => parseRecipe(source()));
  const recipe = () => {
    const p = parsed();
    return p.ok ? withSize(p.recipe, size()) : null;
  };
  const duration = () => {
    const r = recipe();
    return r ? buildTimeline(r).duration : 0;
  };
  const busy = () => !!shoot.mode;
  const percent = () => (shoot.total ? Math.round((shoot.frame / shoot.total) * 100) : 0);
  let fileInput!: HTMLInputElement;

  const openFile = async (f: File | undefined) => {
    if (!f) return;
    setSource(await f.text());
  };
  const saveRecipe = () => {
    const r = recipe();
    void saveBlob(new TextEncoder().encode(source()), `${safeName(r?.title || "film")}.cyfilm`, "application/json", ".cyfilm").catch(() => {});
  };

  return (
    <aside class="side right studio-panel" aria-label={st("studio.title")}>
      <div class="side-body">
        <div class="property-panel">
          <div class="studio-head">
            <span class="side-subtitle">{st("studio.title")}</span>
            <button class="icon-btn" title={st("studio.close")} aria-label={st("studio.close")} disabled={busy()} onClick={() => setStudioOpen(false)}>
              ×
            </button>
          </div>
          <p class="studio-note">{st("studio.docs")}</p>
          <Show when={!toolRunner()}>
            <p class="studio-note studio-warn">{st("studio.noTools")}</p>
          </Show>
          <div class="studio-row">
            <button class="btn" disabled={busy()} onClick={() => fileInput.click()}>
              {st("studio.open")}
            </button>
            <button class="btn" disabled={busy()} onClick={saveRecipe}>
              {st("studio.saveRecipe")}
            </button>
            <button class="btn" disabled={busy()} onClick={() => setSource(EXAMPLE_RECIPE)}>
              {st("studio.example")}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".cyfilm,.json,application/json"
              hidden
              onChange={(e) => {
                void openFile(e.currentTarget.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
          </div>
          <label class="field studio-recipe">
            <span title={st("studio.recipeHint")}>{st("studio.recipe")}</span>
            <textarea spellcheck={false} rows={18} value={source()} disabled={busy()} onInput={(e) => setSource(e.currentTarget.value)} aria-label={st("studio.recipe")} />
          </label>
          <div class="studio-check" role="status">
            <Show
              when={parsed().ok}
              fallback={
                <ul class="studio-errors">
                  <For each={parsed().ok ? [] : (parsed() as { errors: RecipeError[] }).errors}>
                    {(e) => (
                      <li>
                        <b>{where(e)}</b> <code>{e.path}</code> : {e.message}
                      </li>
                    )}
                  </For>
                </ul>
              }
            >
              <span class="studio-ok">
                ✓ {st("studio.valid")} · {st("studio.duration")} {duration().toFixed(1)} s
              </span>
            </Show>
            <Show when={parsed().warnings.length > 0}>
              <ul class="studio-warnings" aria-label={st("studio.warnings")}>
                <For each={parsed().warnings}>
                  {(e) => (
                    <li>
                      <b>{where(e)}</b> : {e.message}
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
          <label class="field">
            <span>{st("studio.format")}</span>
            <select value={size()} disabled={busy()} onChange={(e) => setSize(e.currentTarget.value as SizeChoice)}>
              <option value="recipe">{st("studio.fromRecipe")}</option>
              <option value="1080x1920">{st("studio.vertical")}</option>
              <option value="1920x1080">{st("studio.landscape")}</option>
              <option value="1080x1080">{st("studio.square")}</option>
            </select>
          </label>
          <div class="studio-row">
            <button class="btn" disabled={busy() || !recipe()} onClick={() => void run(recipe()!, "preview")}>
              ▶ {st("studio.preview")}
            </button>
            <button class="btn primary" disabled={busy() || !recipe()} onClick={() => void run(recipe()!, "record")}>
              ● {st("studio.record")}
            </button>
          </div>
          <Show when={busy()}>
            <div class="studio-progress">
              <span>
                {st(shoot.mode === "record" ? "studio.recording" : "studio.playing")}
                <Show when={shoot.step >= 0}>
                  {" "}
                  · {st("studio.step")} {shoot.step + 1}
                </Show>
              </span>
              <progress max={100} value={percent()} aria-label={st(shoot.mode === "record" ? "studio.recording" : "studio.playing")} />
              <button class="btn" onClick={cancelShoot}>
                {st("studio.cancel")}
              </button>
            </div>
          </Show>
          <Show when={!busy() && lastFilm()}>
            {(l) => (
              <div class="studio-progress">
                <span>
                  {st("studio.done")}: {l().name} · {(l().film.data.byteLength / 1e6).toFixed(1)} {st("studio.mb")} · {l().film.duration.toFixed(1)} s
                </span>
                <button class="btn" onClick={() => void saveLastFilm()}>
                  {st("studio.saveVideo")}
                </button>
              </div>
            )}
          </Show>
        </div>
      </div>
    </aside>
  );
}

/** Frames of the film being played, over the application (cancel button). */
export function StudioOverlay() {
  return (
    <Show when={frameCanvas()}>
      {(c) => (
        <div class="studio-overlay" role="dialog" aria-label={st(shoot.mode === "record" ? "studio.recording" : "studio.playing")}>
          <div class="studio-screen" ref={(el) => el.replaceChildren(c())} />
          <div class="studio-overlay-bar">
            <span>
              {st(shoot.mode === "record" ? "studio.recording" : "studio.playing")} · {shoot.total ? Math.round((shoot.frame / shoot.total) * 100) : 0} %
            </span>
            <button class="btn" onClick={cancelShoot}>
              {st("studio.cancel")}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}
