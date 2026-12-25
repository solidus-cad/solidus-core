/**
 * Film recipes (`.cyfilm`, JSON): types, parser and validator, `$name.path` references.
 * Pure module (no DOM): used by the player, the studio panel and the AI tools.
 */

export const FILM_FORMAT = "cadycam.film";
export const FILM_VERSION = 1;
export const FILM_EXTENSIONS = [".cyfilm", ".json"];

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];
export type Ease = "linear" | "in" | "out" | "inOut";
export type Plane = "XY" | "XZ" | "YZ";
export type DisplayKind = "shaded" | "wireframe" | "hiddenLines" | "edges";
export type FilmTheme = "light" | "dark";

/** Camera of a film: looks at `target` from azimuth `az` (0 = front, from -Y; 90 = right, from +X) and elevation `el`
 * (degrees above the XY plane); `r` is the radius framed around the target (mm, the view is orthographic). */
export interface FilmCamera {
  target: Vec3;
  az: number;
  el: number;
  r: number;
}

interface StepBase {
  /** Duration on screen (ms); a default per kind otherwise. */
  ms?: number;
}
export interface ToolStep extends StepBase {
  tool: string;
  args?: Record<string, unknown>;
  /** Name under which the result is stored, for `$name.path` references of later steps. */
  as?: string;
}
export interface CameraStep extends StepBase {
  camera: Partial<FilmCamera>;
  ease?: Ease;
}
export interface OrbitStep extends StepBase {
  orbit: { target?: Vec3; from?: number; to: number; el?: number; r?: number };
  ease?: Ease;
}
export interface FitStep extends StepBase {
  fit: true;
  ease?: Ease;
}
export interface CaptionStep extends StepBase {
  caption: string;
  /** Blocks the timeline while it is shown (by default the next steps play under the caption). */
  hold?: boolean;
}
export interface TitleStep extends StepBase {
  title: string;
  subtitle?: string;
}
export interface DisplayStep extends StepBase {
  display: DisplayKind;
}
export interface SectionStep extends StepBase {
  section: { plane: Plane; offset?: number; flip?: boolean } | false;
}
export interface ExplodeStep extends StepBase {
  explode: number;
  ease?: Ease;
}
export interface SketchClicksStep extends StepBase {
  sketchClicks: { plane: Plane; offset?: number; points: Vec2[]; closed?: boolean; spline?: boolean };
  /** Name of the created sketch result. */
  as?: string;
}
export interface MotionStep extends StepBase {
  motion: { study?: string; from?: number; to?: number };
}
export interface WaitStep extends StepBase {
  wait: number;
}
export interface CursorStep extends StepBase {
  cursor: { to: Vec3 | "hide" };
  ease?: Ease;
}

export type FilmStep =
  | ToolStep
  | CameraStep
  | OrbitStep
  | FitStep
  | CaptionStep
  | TitleStep
  | DisplayStep
  | SectionStep
  | ExplodeStep
  | SketchClicksStep
  | MotionStep
  | WaitStep
  | CursorStep;

export type StepKind = "tool" | "camera" | "orbit" | "fit" | "caption" | "title" | "display" | "section" | "explode" | "sketchClicks" | "motion" | "wait" | "cursor";
export const STEP_KINDS: readonly StepKind[] = ["tool", "camera", "orbit", "fit", "caption", "title", "display", "section", "explode", "sketchClicks", "motion", "wait", "cursor"];

export interface FilmRecipe {
  format: typeof FILM_FORMAT;
  version: number;
  title: string;
  /** Output size "WxH" (even values). */
  size: string;
  width: number;
  height: number;
  fps: number;
  theme: FilmTheme;
  /** Small cadycam logo, title card at the start and end card. */
  brand: boolean;
  steps: FilmStep[];
}

export interface RecipeError {
  /** Index of the step (0-based), absent for an error of the header. */
  step?: number;
  /** JSON path of the faulty value ("steps[3].camera.az"). */
  path: string;
  message: string;
}

export type ParseResult = { ok: true; recipe: FilmRecipe; warnings: RecipeError[] } | { ok: false; errors: RecipeError[]; warnings: RecipeError[] };

export const SIZES = ["1920x1080", "1080x1920", "1080x1080"] as const;

/** Default duration of each step kind (ms); `tool`: hold after the result is shown. */
export const DEFAULT_MS: Record<StepKind, number> = {
  tool: 600,
  camera: 1200,
  orbit: 3000,
  fit: 800,
  caption: 2000,
  title: 2500,
  display: 300,
  section: 400,
  explode: 1200,
  sketchClicks: 450,
  motion: 0,
  wait: 0,
  cursor: 600,
};

export function stepKind(s: FilmStep): StepKind {
  for (const k of STEP_KINDS) if (k in s) return k;
  throw new Error("unknown step");
}

/** One-line description of an error ("step 3 (steps[3].camera.az): …"). */
export function formatError(e: RecipeError): string {
  return `${e.step !== undefined ? `step ${e.step} ` : ""}(${e.path}): ${e.message}`;
}

// --- Validation -------------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVec = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every(isNum);
const EASES: readonly Ease[] = ["linear", "in", "out", "inOut"];
const PLANES: readonly Plane[] = ["XY", "XZ", "YZ"];
const DISPLAYS: readonly DisplayKind[] = ["shaded", "wireframe", "hiddenLines", "edges"];
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

class Checker {
  errors: RecipeError[] = [];
  warnings: RecipeError[] = [];
  constructor(public step?: number) {}
  err(path: string, message: string) {
    this.errors.push({ ...(this.step !== undefined ? { step: this.step } : {}), path, message });
  }
  warn(path: string, message: string) {
    this.warnings.push({ ...(this.step !== undefined ? { step: this.step } : {}), path, message });
  }
  num(o: Record<string, unknown>, key: string, path: string, opts: { min?: number; max?: number; required?: boolean } = {}) {
    const v = o[key];
    if (v === undefined) {
      if (opts.required) this.err(`${path}.${key}`, "required number");
      return;
    }
    if (!isNum(v)) return this.err(`${path}.${key}`, "must be a number");
    if (opts.min !== undefined && v < opts.min) this.err(`${path}.${key}`, `must be ≥ ${opts.min}`);
    if (opts.max !== undefined && v > opts.max) this.err(`${path}.${key}`, `must be ≤ ${opts.max}`);
  }
  vec(o: Record<string, unknown>, key: string, path: string, n: number, required = false) {
    const v = o[key];
    if (v === undefined) {
      if (required) this.err(`${path}.${key}`, `required [${n} numbers]`);
      return;
    }
    if (!isVec(v, n)) this.err(`${path}.${key}`, `must be an array of ${n} numbers`);
  }
  oneOf<T extends string>(v: unknown, list: readonly T[], path: string) {
    if (!list.includes(v as T)) this.err(path, `must be one of ${list.join(", ")}`);
  }
  allowed(o: Record<string, unknown>, keys: readonly string[], path: string) {
    for (const k of Object.keys(o)) if (!keys.includes(k)) this.warn(`${path}.${k}`, "unknown field (ignored)");
  }
}

/** References used in a value: names of `$name.path` strings. */
export function referencedNames(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") {
    if (v.startsWith("$$")) return out;
    const m = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(v);
    if (m) out.push(m[1]!);
    else for (const e of v.matchAll(/\{\$([A-Za-z_][A-Za-z0-9_]*)/g)) out.push(e[1]!);
  } else if (Array.isArray(v)) for (const x of v) referencedNames(x, out);
  else if (isObj(v)) for (const x of Object.values(v)) referencedNames(x, out);
  return out;
}

function checkStep(raw: unknown, i: number, defined: Set<string>): Checker {
  const c = new Checker(i);
  const p = `steps[${i}]`;
  if (!isObj(raw)) {
    c.err(p, "a step must be an object");
    return c;
  }
  const kinds = STEP_KINDS.filter((k) => k in raw);
  if (kinds.length === 0) {
    c.err(p, `unknown step: expected one of ${STEP_KINDS.join(", ")}`);
    return c;
  }
  if (kinds.length > 1) {
    c.err(p, `a step has one kind, found ${kinds.join(" and ")}`);
    return c;
  }
  const kind = kinds[0]!;
  if (raw.ms !== undefined && (!isNum(raw.ms) || raw.ms < 0 || raw.ms > 600_000)) c.err(`${p}.ms`, "must be a number of milliseconds between 0 and 600000");
  if (raw.ease !== undefined) c.oneOf(raw.ease, EASES, `${p}.ease`);
  const common = ["ms", kind];
  switch (kind) {
    case "tool": {
      c.allowed(raw, [...common, "args", "as"], p);
      if (typeof raw.tool !== "string" || !raw.tool.trim()) c.err(`${p}.tool`, "must be a tool name");
      if (raw.args !== undefined && !isObj(raw.args)) c.err(`${p}.args`, "must be an object");
      for (const n of referencedNames(raw.args)) if (!defined.has(n)) c.err(`${p}.args`, `reference $${n} is not defined by an earlier step ("as": "${n}")`);
      break;
    }
    case "camera": {
      c.allowed(raw, [...common, "ease"], p);
      const cam = raw.camera;
      if (!isObj(cam)) {
        c.err(`${p}.camera`, "must be an object {target, az, el, r}");
        break;
      }
      c.allowed(cam, ["target", "az", "el", "r"], `${p}.camera`);
      if (!["target", "az", "el", "r"].some((k) => k in cam)) c.err(`${p}.camera`, "needs at least one of target, az, el, r");
      c.vec(cam, "target", `${p}.camera`, 3);
      c.num(cam, "az", `${p}.camera`);
      c.num(cam, "el", `${p}.camera`, { min: -90, max: 90 });
      c.num(cam, "r", `${p}.camera`, { min: 1e-3 });
      break;
    }
    case "orbit": {
      c.allowed(raw, [...common, "ease"], p);
      const o = raw.orbit;
      if (!isObj(o)) {
        c.err(`${p}.orbit`, "must be an object {from, to, el, r, target}");
        break;
      }
      c.allowed(o, ["target", "from", "to", "el", "r"], `${p}.orbit`);
      c.vec(o, "target", `${p}.orbit`, 3);
      c.num(o, "from", `${p}.orbit`);
      c.num(o, "to", `${p}.orbit`, { required: true });
      c.num(o, "el", `${p}.orbit`, { min: -90, max: 90 });
      c.num(o, "r", `${p}.orbit`, { min: 1e-3 });
      break;
    }
    case "fit":
      c.allowed(raw, [...common, "ease"], p);
      if (raw.fit !== true) c.err(`${p}.fit`, "must be true");
      break;
    case "caption":
      c.allowed(raw, [...common, "hold"], p);
      if (typeof raw.caption !== "string") c.err(`${p}.caption`, "must be a text");
      if (raw.hold !== undefined && typeof raw.hold !== "boolean") c.err(`${p}.hold`, "must be true or false");
      break;
    case "title":
      c.allowed(raw, [...common, "subtitle"], p);
      if (typeof raw.title !== "string") c.err(`${p}.title`, "must be a text");
      if (raw.subtitle !== undefined && typeof raw.subtitle !== "string") c.err(`${p}.subtitle`, "must be a text");
      break;
    case "display":
      c.allowed(raw, common, p);
      c.oneOf(raw.display, DISPLAYS, `${p}.display`);
      break;
    case "section": {
      c.allowed(raw, common, p);
      const s = raw.section;
      if (s === false) break;
      if (!isObj(s)) {
        c.err(`${p}.section`, 'must be {"plane": "XY"|"XZ"|"YZ", "offset": mm} or false');
        break;
      }
      c.allowed(s, ["plane", "offset", "flip"], `${p}.section`);
      c.oneOf(s.plane, PLANES, `${p}.section.plane`);
      c.num(s, "offset", `${p}.section`);
      if (s.flip !== undefined && typeof s.flip !== "boolean") c.err(`${p}.section.flip`, "must be true or false");
      break;
    }
    case "explode":
      c.allowed(raw, [...common, "ease"], p);
      if (!isNum(raw.explode) || raw.explode < 0 || raw.explode > 1) c.err(`${p}.explode`, "must be a number between 0 and 1");
      break;
    case "sketchClicks": {
      c.allowed(raw, [...common, "as"], p);
      const s = raw.sketchClicks;
      if (!isObj(s)) {
        c.err(`${p}.sketchClicks`, "must be an object {plane, offset, points}");
        break;
      }
      c.allowed(s, ["plane", "offset", "points", "closed", "spline"], `${p}.sketchClicks`);
      c.oneOf(s.plane, PLANES, `${p}.sketchClicks.plane`);
      c.num(s, "offset", `${p}.sketchClicks`);
      if (!Array.isArray(s.points) || s.points.length < 2) c.err(`${p}.sketchClicks.points`, "needs at least 2 points [x, y]");
      else s.points.forEach((pt, k) => isVec(pt, 2) || c.err(`${p}.sketchClicks.points[${k}]`, "must be [x, y] (mm)"));
      if (s.closed === true && Array.isArray(s.points) && s.points.length < 3) c.err(`${p}.sketchClicks.points`, "a closed contour needs at least 3 points");
      break;
    }
    case "motion": {
      c.allowed(raw, common, p);
      const m = raw.motion;
      if (!isObj(m)) {
        c.err(`${p}.motion`, "must be an object {study, from, to}");
        break;
      }
      c.allowed(m, ["study", "from", "to"], `${p}.motion`);
      if (m.study !== undefined && typeof m.study !== "string") c.err(`${p}.motion.study`, "must be a study name or id");
      c.num(m, "from", `${p}.motion`, { min: 0 });
      c.num(m, "to", `${p}.motion`, { min: 0 });
      break;
    }
    case "wait":
      c.allowed(raw, common, p);
      if (!isNum(raw.wait) || raw.wait < 0 || raw.wait > 600_000) c.err(`${p}.wait`, "must be a number of milliseconds between 0 and 600000");
      break;
    case "cursor": {
      c.allowed(raw, [...common, "ease"], p);
      const o = raw.cursor;
      if (!isObj(o) || (o.to !== "hide" && !isVec(o.to, 3))) c.err(`${p}.cursor.to`, 'must be [x, y, z] (mm) or "hide"');
      break;
    }
  }
  if ((kind === "tool" || kind === "sketchClicks") && raw.as !== undefined) {
    if (typeof raw.as !== "string" || !NAME.test(raw.as)) c.err(`${p}.as`, "must be a name (letters, digits, _)");
    else {
      if (defined.has(raw.as)) c.warn(`${p}.as`, `$${raw.as} is redefined`);
      defined.add(raw.as);
    }
  }
  return c;
}

/** Checks a recipe object; returns it normalized (defaults filled) when it is valid. */
export function validateRecipe(raw: unknown): ParseResult {
  const c = new Checker();
  if (!isObj(raw)) {
    c.err("$", "a recipe is a JSON object");
    return { ok: false, errors: c.errors, warnings: [] };
  }
  c.allowed(raw, ["format", "version", "title", "size", "fps", "theme", "brand", "steps", "$schema", "description"], "$");
  if (raw.format !== FILM_FORMAT) c.err("$.format", `must be "${FILM_FORMAT}"`);
  if (raw.version !== undefined && raw.version !== FILM_VERSION) c.err("$.version", `unsupported version (expected ${FILM_VERSION})`);
  if (raw.title !== undefined && typeof raw.title !== "string") c.err("$.title", "must be a text");
  let width = 1920;
  let height = 1080;
  if (raw.size !== undefined) {
    const m = typeof raw.size === "string" ? /^(\d{2,4})x(\d{2,4})$/.exec(raw.size) : null;
    if (!m) c.err("$.size", `must be "WIDTHxHEIGHT", e.g. ${SIZES.join(", ")}`);
    else {
      width = Number(m[1]);
      height = Number(m[2]);
      if (width % 2 || height % 2) c.err("$.size", "width and height must be even");
      if (width < 64 || height < 64 || width > 3840 || height > 3840) c.err("$.size", "each side between 64 and 3840 px");
    }
  }
  if (raw.fps !== undefined && (!Number.isInteger(raw.fps) || (raw.fps as number) < 1 || (raw.fps as number) > 120)) c.err("$.fps", "must be an integer between 1 and 120");
  if (raw.theme !== undefined) c.oneOf(raw.theme, ["light", "dark"] as const, "$.theme");
  if (raw.brand !== undefined && typeof raw.brand !== "boolean") c.err("$.brand", "must be true or false");
  const errors = [...c.errors];
  const warnings = [...c.warnings];
  if (!Array.isArray(raw.steps)) errors.push({ path: "$.steps", message: "must be an array of steps" });
  else {
    const defined = new Set<string>();
    raw.steps.forEach((s, i) => {
      const r = checkStep(s, i, defined);
      errors.push(...r.errors);
      warnings.push(...r.warnings);
    });
  }
  if (errors.length) return { ok: false, errors, warnings };
  return {
    ok: true,
    warnings,
    recipe: {
      format: FILM_FORMAT,
      version: FILM_VERSION,
      title: (raw.title as string | undefined) ?? "",
      size: `${width}x${height}`,
      width,
      height,
      fps: (raw.fps as number | undefined) ?? 30,
      theme: (raw.theme as FilmTheme | undefined) ?? "light",
      brand: (raw.brand as boolean | undefined) ?? true,
      steps: raw.steps as FilmStep[],
    },
  };
}

/** Parses the text of a `.cyfilm` file (or a recipe object). JSON syntax errors give their line and column. */
export function parseRecipe(input: string | unknown): ParseResult {
  if (typeof input !== "string") return validateRecipe(input);
  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch (e) {
    const msg = (e as Error).message;
    const pos = /position (\d+)/.exec(msg);
    let where = "";
    if (pos) {
      const before = input.slice(0, Number(pos[1]));
      const line = before.split("\n").length;
      where = ` (line ${line}, column ${Number(pos[1]) - before.lastIndexOf("\n")})`;
    }
    return { ok: false, errors: [{ path: "$", message: `invalid JSON${where}: ${msg}` }], warnings: [] };
  }
  return validateRecipe(raw);
}

// --- References --------------------------------------------------------------------------------------

export class RefError extends Error {}

/**
 * Value of a reference "$name.path.to[0].value" in the stored results. Path segments: `.key`, `[index]` or `.index`.
 */
export function lookupRef(ref: string, vars: Readonly<Record<string, unknown>>): unknown {
  const m = /^\$([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(ref);
  if (!m) throw new RefError(`invalid reference ${ref}`);
  const name = m[1]!;
  if (!(name in vars)) throw new RefError(`$${name} is not defined (no earlier step with "as": "${name}")`);
  let v: unknown = vars[name];
  const rest = m[2]!;
  const seg = /\.([A-Za-z0-9_-]+)|\[(\d+)\]/y;
  let at = 0;
  let walked = `$${name}`;
  while (at < rest.length) {
    seg.lastIndex = at;
    const s = seg.exec(rest);
    if (!s) throw new RefError(`invalid reference ${ref} (at "${rest.slice(at)}")`);
    at = seg.lastIndex;
    const key = s[1] ?? s[2]!;
    if (Array.isArray(v) && /^\d+$/.test(key)) v = v[Number(key)];
    else if (isObj(v)) v = v[key];
    else v = undefined;
    walked += s[0];
    if (v === undefined) throw new RefError(`${walked} does not exist in the result of $${name}`);
  }
  return v;
}

/**
 * Replaces the references of a value (tool arguments): a string "$name.path" becomes the referenced value (any type),
 * "$$text" stays "$text". Strings embedding "{$name.path}" get the value as text.
 */
export function resolveRefs<T>(value: T, vars: Readonly<Record<string, unknown>>): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v.startsWith("$$")) return v.slice(1);
      if (/^\$[A-Za-z_]/.test(v)) return lookupRef(v, vars);
      if (v.includes("{$")) return v.replace(/\{(\$[A-Za-z_][^}]*)\}/g, (_, r: string) => String(lookupRef(r, vars)));
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** Stored value of a tool result: the JSON of its first text part when it parses, otherwise the text. */
export function resultValue(outcome: { content: ({ type: string; text?: string } | { type: string })[] }): unknown {
  const first = outcome.content.find((c): c is { type: "text"; text: string } => c.type === "text" && typeof (c as { text?: unknown }).text === "string");
  if (!first) return null;
  try {
    return JSON.parse(first.text);
  } catch {
    return first.text;
  }
}
