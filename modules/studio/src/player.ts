import { ease, lerp, lerp2, lerpCamera, planePoint, projectPoint } from "./camera.ts";
import {
  DEFAULT_MS,
  resolveRefs,
  resultValue,
  stepKind,
  type DisplayKind,
  type Ease,
  type FilmCamera,
  type FilmRecipe,
  type FilmStep,
  type Plane,
  type StepKind,
  type Vec2,
  type Vec3,
} from "./recipe.ts";

/**
 * Film player: timeline on a virtual clock (`fps`), step executors and overlay state of each frame.
 * Pure timing logic: the 3D view, the document and the tools are reached through a `Stage` (DOM side), the frames are
 * handed to `onFrame` (compositing and encoding, or real-time preview). The clock does not advance while a tool
 * computes: the film shows its result after a short hold.
 */

/** Result of a design tool (same form as the AI tools). */
export interface ToolOutcome {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
}

export interface SectionSpec {
  plane: Plane;
  offset: number;
  flip: boolean;
}

export interface SketchPreview {
  plane: Plane;
  offset: number;
  /** Points clicked so far (2D, plane frame). */
  points: Vec2[];
  closed: boolean;
  /** Smooth curve through the points instead of straight segments. */
  spline?: boolean;
}

/** Sketch of a sketchClicks step (2D points in the plane frame). */
export interface SketchSpec {
  plane: Plane;
  offset: number;
  points: Vec2[];
  closed: boolean;
}

/** What the player drives: the 3D view and the document. Implemented by the studio over the viewer and the AI tools. */
export interface Stage {
  /** Runs a design tool (MCP tool name and arguments). */
  runTool(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  /** Current camera of the view. */
  camera(): FilmCamera;
  setCamera(c: FilmCamera): void;
  /** Camera framing the whole model, seen from the direction of `from`. */
  fitCamera(from: FilmCamera): FilmCamera;
  setDisplay(d: DisplayKind): void;
  setSection(s: SectionSpec | null): void;
  /** Exploded view of the active assembly (0 … 1 of its travel). */
  explode(): number;
  setExplode(f: number): void;
  /** Poses a motion study at `time` (s); absent when the Motion module is not there. */
  motion?(study: string | undefined, time: number): Promise<void> | void;
  /** Duration (s) of a motion study, for a motion step without `to`. */
  motionDuration?(study: string | undefined): number;
  /** Lines of the sketch being clicked (null: removed). */
  sketchPreview(s: SketchPreview | null): void;
  /** Creates a real spline sketch through the points (result like create_sketch's); absent: drawn as a polyline. */
  splineSketch?(s: SketchSpec): Promise<ToolOutcome>;
}

// --- Timeline ----------------------------------------------------------------------------------------

export const INTRO_MS = 2200;
export const OUTRO_MS = 1800;
export const FADE_MS = 300;
export const RIPPLE_MS = 400;
/** Hold after a sketch is created by clicks. */
export const SKETCH_HOLD_MS = 500;
/** Share of a click step spent moving the cursor; the click happens at its end. */
export const CLICK_MOVE = 0.6;

/** Part of the timeline: a recipe step (`index` ≥ 0), the intro (-1) or the end card (-2). */
export interface Segment {
  index: number;
  kind: StepKind | "intro" | "outro" | "tail";
  /** First frame. */
  start: number;
  /** Number of frames (0: instantaneous). */
  frames: number;
}

/** Text drawn over the frames during an interval (caption, title card). */
export interface TextSpan {
  index: number;
  kind: "caption" | "title";
  text: string;
  subtitle?: string;
  start: number;
  frames: number;
}

export interface Timeline {
  fps: number;
  segments: Segment[];
  spans: TextSpan[];
  totalFrames: number;
  /** Duration in seconds. */
  duration: number;
}

export const msToFrames = (ms: number, fps: number): number => Math.max(0, Math.round((ms * fps) / 1000));

/** Duration (ms) of a motion step, given the study duration when `to` is absent. */
function motionMs(s: Extract<FilmStep, { motion: unknown }>, studyDuration: (study?: string) => number): number {
  if (s.ms !== undefined) return s.ms;
  const from = s.motion.from ?? 0;
  const to = s.motion.to ?? studyDuration(s.motion.study);
  return Math.max(0, to - from) * 1000;
}

/** Number of frames a step takes on the timeline (a non-blocking caption takes none). */
export function stepFrames(s: FilmStep, fps: number, studyDuration: (study?: string) => number = () => 5): number {
  const kind = stepKind(s);
  switch (kind) {
    case "caption":
      return (s as { hold?: boolean }).hold ? msToFrames(s.ms ?? DEFAULT_MS.caption, fps) : 0;
    case "wait":
      return msToFrames(s.ms ?? (s as { wait: number }).wait, fps);
    case "motion":
      return msToFrames(motionMs(s as Extract<FilmStep, { motion: unknown }>, studyDuration), fps);
    case "sketchClicks": {
      const n = (s as { sketchClicks: { points: Vec2[] } }).sketchClicks.points.length;
      return n * clickFrames(s, fps) + msToFrames(SKETCH_HOLD_MS, fps);
    }
    default:
      return msToFrames(s.ms ?? DEFAULT_MS[kind], fps);
  }
}

/** Frames per clicked point of a sketchClicks step (`ms` is per point). */
const clickFrames = (s: FilmStep, fps: number): number => Math.max(2, msToFrames(s.ms ?? DEFAULT_MS.sketchClicks, fps));

/** Timeline of a recipe: segments, caption and title spans, total duration. */
export function buildTimeline(recipe: FilmRecipe, studyDuration?: (study?: string) => number): Timeline {
  const fps = recipe.fps;
  const segments: Segment[] = [];
  const spans: TextSpan[] = [];
  let f = 0;
  if (recipe.brand && recipe.title) {
    const n = msToFrames(INTRO_MS, fps);
    segments.push({ index: -1, kind: "intro", start: 0, frames: n });
    spans.push({ index: -1, kind: "title", text: recipe.title, start: 0, frames: n });
    f = n;
  }
  recipe.steps.forEach((s, index) => {
    const kind = stepKind(s);
    const frames = stepFrames(s, fps, studyDuration);
    segments.push({ index, kind, start: f, frames });
    if (kind === "caption") {
      const c = s as { caption: string; ms?: number };
      const n = msToFrames(c.ms ?? DEFAULT_MS.caption, fps);
      // A new caption replaces the one still shown.
      for (const sp of spans) if (sp.kind === "caption" && sp.start + sp.frames > f) sp.frames = f - sp.start;
      spans.push({ index, kind: "caption", text: c.caption, start: f, frames: n });
    }
    if (kind === "title") {
      const ti = s as { title: string; subtitle?: string };
      spans.push({ index, kind: "title", text: ti.title, ...(ti.subtitle ? { subtitle: ti.subtitle } : {}), start: f, frames });
    }
    f += frames;
  });
  const end = Math.max(f, ...spans.map((s) => s.start + s.frames));
  // Captions still shown after the last step: the last image is held.
  if (end > f) {
    segments.push({ index: -3, kind: "tail", start: f, frames: end - f });
    f = end;
  }
  if (recipe.brand) {
    const n = msToFrames(OUTRO_MS, fps);
    segments.push({ index: -2, kind: "outro", start: f, frames: n });
    f += n;
  }
  return { fps, segments, spans: spans.filter((s) => s.frames > 0), totalFrames: f, duration: f / fps };
}

// --- Overlays ---------------------------------------------------------------------------------------

export interface CursorState {
  /** Position in the output frame (0…1). */
  pos: Vec2;
  /** Opacity (0: hidden). */
  alpha: number;
  /** Progress (0…1) of the click ripple, null without click. */
  ripple: number | null;
}

export interface OverlayState {
  caption: { text: string; alpha: number } | null;
  title: { text: string; subtitle?: string; alpha: number } | null;
  /** End card (logo) opacity, 0 outside the outro. */
  endCard: number;
  cursor: CursorState | null;
}

/** Opacity of a span at frame `f`: fades in and out over FADE_MS (shortened for short spans). */
export function spanAlpha(span: { start: number; frames: number }, f: number, fps: number): number {
  if (f < span.start || f >= span.start + span.frames) return 0;
  const fade = Math.max(1, Math.min(msToFrames(FADE_MS, fps), Math.floor(span.frames / 3)));
  const k = f - span.start;
  const left = span.start + span.frames - 1 - f;
  return Math.min(1, (k + 1) / fade, (left + 1) / fade);
}

/** Caption, title and end card at frame `f` (cursor excluded: it depends on the played steps). */
export function textOverlayAt(tl: Timeline, f: number): Omit<OverlayState, "cursor"> {
  let caption: OverlayState["caption"] = null;
  let title: OverlayState["title"] = null;
  for (const s of tl.spans) {
    const a = spanAlpha(s, f, tl.fps);
    if (a <= 0) continue;
    if (s.kind === "caption") caption = { text: s.text, alpha: a };
    else title = { text: s.text, ...(s.subtitle ? { subtitle: s.subtitle } : {}), alpha: a };
  }
  const outro = tl.segments.find((s) => s.kind === "outro");
  const endCard = outro && f >= outro.start ? Math.min(1, (f - outro.start + 1) / Math.max(1, msToFrames(FADE_MS * 1.5, tl.fps))) : 0;
  return { caption, title, endCard };
}

// --- Player -----------------------------------------------------------------------------------------

export interface FrameInfo {
  /** Frame number (0-based). */
  frame: number;
  /** Time of the frame (s). */
  time: number;
  /** Step shown (-1 intro, -2 end card, -3 held tail). */
  step: number;
  overlay: OverlayState;
  /** Camera of the frame (for projections of overlays). */
  camera: FilmCamera;
}

export class FilmError extends Error {
  constructor(
    public step: number,
    message: string,
  ) {
    super(`step ${step}: ${message}`);
  }
}

export class FilmCancelled extends Error {
  constructor() {
    super("cancelled");
  }
}

export interface PlayOptions {
  /** Receives each frame once the stage is posed; awaited (encoding, real-time pacing). */
  onFrame(f: FrameInfo): Promise<void> | void;
  /** A step starts (before its tool runs). */
  onStep?(index: number, kind: StepKind): void;
  signal?: AbortSignal;
}

export interface PlayResult {
  frames: number;
  duration: number;
  /** Results stored with `as`. */
  vars: Record<string, unknown>;
}

/** Start position of the cursor when it first appears (bottom center). */
const CURSOR_HOME: Vec2 = [0.5, 0.92];

export class FilmPlayer {
  readonly timeline: Timeline;
  readonly vars: Record<string, unknown> = {};
  private cursor: CursorState | null = null;
  private rippleAt: number | null = null;
  private frame = 0;

  constructor(
    readonly recipe: FilmRecipe,
    private readonly stage: Stage,
  ) {
    this.timeline = buildTimeline(recipe, (s) => stage.motionDuration?.(s) ?? 5);
  }

  /** Plays the whole film: poses the stage frame after frame and hands each one to `onFrame`. */
  async play(opts: PlayOptions): Promise<PlayResult> {
    this.frame = 0;
    this.cursor = null;
    this.rippleAt = null;
    for (const seg of this.timeline.segments) {
      if (opts.signal?.aborted) throw new FilmCancelled();
      if (seg.index >= 0) opts.onStep?.(seg.index, seg.kind as StepKind);
      if (seg.index < 0) await this.hold(seg, opts);
      else await this.playStep(this.recipe.steps[seg.index]!, seg, opts);
    }
    return { frames: this.frame, duration: this.frame / this.recipe.fps, vars: this.vars };
  }

  /** Emits one frame with the overlays of the current frame number. */
  private async emit(step: number, opts: PlayOptions): Promise<void> {
    if (opts.signal?.aborted) throw new FilmCancelled();
    const f = this.frame;
    const rippleFrames = Math.max(1, msToFrames(RIPPLE_MS, this.recipe.fps));
    let cursor = this.cursor;
    if (cursor) {
      const r = this.rippleAt !== null && f >= this.rippleAt && f < this.rippleAt + rippleFrames ? (f - this.rippleAt) / rippleFrames : null;
      cursor = { ...cursor, ripple: r };
    }
    await opts.onFrame({ frame: f, time: f / this.recipe.fps, step, overlay: { ...textOverlayAt(this.timeline, f), cursor }, camera: this.stage.camera() });
    this.frame++;
  }

  private async hold(seg: Segment, opts: PlayOptions): Promise<void> {
    for (let k = 0; k < seg.frames; k++) await this.emit(seg.index, opts);
  }

  /** Runs `fn(p)` with p in (0, 1] for each frame of the segment, then emits the frame. */
  private async animate(seg: Segment, opts: PlayOptions, fn: (p: number) => Promise<void> | void): Promise<void> {
    for (let k = 0; k < seg.frames; k++) {
      await fn((k + 1) / seg.frames);
      await this.emit(seg.index, opts);
    }
  }

  private async tool(index: number, name: string, args: Record<string, unknown>, as?: string): Promise<void> {
    let resolved: Record<string, unknown>;
    try {
      resolved = resolveRefs(args, this.vars);
    } catch (e) {
      throw new FilmError(index, (e as Error).message);
    }
    await this.outcome(index, name, () => this.stage.runTool(name, resolved), as);
  }

  /** Runs a tool-like call and stores its result under `as`; a failure stops the film at step `index`. */
  private async outcome(index: number, name: string, run: () => Promise<ToolOutcome>, as?: string): Promise<void> {
    let out: ToolOutcome;
    try {
      out = await run();
    } catch (e) {
      throw new FilmError(index, `${name}: ${(e as Error).message}`);
    }
    if (out.isError) {
      const msg = out.content.map((c) => (c.type === "text" ? c.text : "")).join(" ").trim();
      throw new FilmError(index, `${name}: ${msg || "failed"}`);
    }
    if (as) this.vars[as] = resultValue(out);
  }

  private project(p: Vec3): Vec2 {
    return projectPoint(this.stage.camera(), p, this.recipe.width, this.recipe.height);
  }

  private async playStep(s: FilmStep, seg: Segment, opts: PlayOptions): Promise<void> {
    const i = seg.index;
    const st = this.stage;
    const easeOf = (def: Ease) => (p: number) => ease((s as { ease?: Ease }).ease ?? def, p);
    switch (seg.kind as StepKind) {
      case "tool": {
        const t = s as Extract<FilmStep, { tool: string }>;
        await this.tool(i, t.tool, t.args ?? {}, t.as);
        return this.hold(seg, opts);
      }
      case "camera": {
        const c = (s as Extract<FilmStep, { camera: unknown }>).camera;
        const from = st.camera();
        const to: FilmCamera = { target: c.target ?? from.target, az: c.az ?? from.az, el: c.el ?? from.el, r: c.r ?? from.r };
        const e = easeOf("inOut");
        if (seg.frames === 0) st.setCamera(lerpCamera(from, to, 1));
        return this.animate(seg, opts, (p) => st.setCamera(lerpCamera(from, to, e(p))));
      }
      case "orbit": {
        const o = (s as Extract<FilmStep, { orbit: unknown }>).orbit;
        const from = st.camera();
        const a0 = o.from ?? from.az;
        const start: FilmCamera = { target: o.target ?? from.target, az: a0, el: o.el ?? from.el, r: o.r ?? from.r };
        const e = easeOf("linear");
        // Jump to the start of the orbit (the recipe names it), then turn.
        st.setCamera(start);
        if (seg.frames === 0) st.setCamera({ ...start, az: o.to });
        return this.animate(seg, opts, (p) => st.setCamera({ ...start, az: lerp(a0, o.to, e(p)) }));
      }
      case "fit": {
        const from = st.camera();
        const to = st.fitCamera(from);
        const e = easeOf("inOut");
        if (seg.frames === 0) st.setCamera(to);
        return this.animate(seg, opts, (p) => st.setCamera(lerpCamera(from, to, e(p))));
      }
      case "caption":
      case "title":
      case "wait":
        return this.hold(seg, opts);
      case "display":
        st.setDisplay((s as Extract<FilmStep, { display: unknown }>).display);
        return this.hold(seg, opts);
      case "section": {
        const sec = (s as Extract<FilmStep, { section: unknown }>).section;
        st.setSection(sec === false ? null : { plane: sec.plane, offset: sec.offset ?? 0, flip: sec.flip ?? false });
        return this.hold(seg, opts);
      }
      case "explode": {
        const from = st.explode();
        const to = (s as Extract<FilmStep, { explode: number }>).explode;
        const e = easeOf("inOut");
        if (seg.frames === 0) st.setExplode(to);
        return this.animate(seg, opts, (p) => st.setExplode(lerp(from, to, e(p))));
      }
      case "motion": {
        const m = (s as Extract<FilmStep, { motion: unknown }>).motion;
        if (!st.motion) throw new FilmError(i, "motion studies are not available (Motion module missing)");
        const from = m.from ?? 0;
        const to = m.to ?? st.motionDuration?.(m.study) ?? 5;
        await st.motion(m.study, from);
        return this.animate(seg, opts, (p) => st.motion!(m.study, lerp(from, to, p)));
      }
      case "cursor": {
        const c = (s as Extract<FilmStep, { cursor: unknown }>).cursor;
        const e = easeOf("inOut");
        if (c.to === "hide") {
          const cur = this.cursor;
          if (!cur) return this.hold(seg, opts);
          await this.animate(seg, opts, (p) => void (this.cursor = { ...cur, alpha: cur.alpha * (1 - p) }));
          this.cursor = null;
          return;
        }
        const target = c.to;
        const start = this.cursor;
        const from = start?.pos ?? CURSOR_HOME;
        const a0 = start?.alpha ?? 0;
        if (seg.frames === 0) this.cursor = { pos: this.project(target), alpha: 1, ripple: null };
        return this.animate(seg, opts, (p) => {
          this.cursor = { pos: lerp2(from, this.project(target), e(p)), alpha: lerp(a0, 1, Math.min(1, p * 2)), ripple: null };
        });
      }
      case "sketchClicks":
        return this.sketchClicks(s as Extract<FilmStep, { sketchClicks: unknown }>, seg, opts);
    }
  }

  /** The cursor clicks each point in the view while the sketch lines grow; the sketch is then created by the tool. */
  private async sketchClicks(s: Extract<FilmStep, { sketchClicks: unknown }>, seg: Segment, opts: PlayOptions): Promise<void> {
    const sk = s.sketchClicks;
    const offset = sk.offset ?? 0;
    const per = clickFrames(s, this.recipe.fps);
    const clicked: Vec2[] = [];
    const st = this.stage;
    for (let k = 0; k < sk.points.length; k++) {
      const pt = sk.points[k]!;
      const p3 = planePoint(sk.plane, offset, pt);
      const start = this.cursor;
      const from = start?.pos ?? CURSOR_HOME;
      const a0 = start?.alpha ?? 0;
      const move = Math.max(1, Math.round(per * CLICK_MOVE));
      for (let j = 0; j < per; j++) {
        if (j < move) {
          const p = (j + 1) / move;
          this.cursor = { pos: lerp2(from, this.project(p3), ease("inOut", p)), alpha: lerp(a0, 1, Math.min(1, p * 2)), ripple: null };
        } else this.cursor = { pos: this.project(p3), alpha: 1, ripple: null };
        if (j === move - 1) {
          this.rippleAt = this.frame;
          clicked.push(pt);
          const last = k === sk.points.length - 1;
          st.sketchPreview({ plane: sk.plane, offset, points: [...clicked], closed: !!sk.closed && last, ...(sk.spline ? { spline: true } : {}) });
        }
        await this.emit(seg.index, opts);
      }
    }
    // The real sketch replaces the preview (frozen clock while it is created). Splines need the stage (sketch data
    // built in the application); otherwise the points are joined by straight lines.
    const shape = { kind: sk.closed ? "polygon" : "polyline", points: sk.points };
    try {
      if (sk.spline && st.splineSketch) {
        const spec: SketchSpec = { plane: sk.plane, offset, points: sk.points, closed: !!sk.closed };
        await this.outcome(seg.index, "sketch", () => st.splineSketch!(spec), s.as);
      } else await this.tool(seg.index, "create_sketch", { plane: sk.plane, offset, shapes: [shape] }, s.as);
    } finally {
      st.sketchPreview(null);
    }
    const rest = seg.frames - per * sk.points.length;
    for (let k = 0; k < rest; k++) await this.emit(seg.index, opts);
  }
}
