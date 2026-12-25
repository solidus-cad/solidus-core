import { newId, type Feature, type SkGeometry } from "@solidus-cad/sdk";
import { interpolateBSpline } from "@solidus-cad/sketch";
import type { DisplayMode, Viewer } from "@solidus-cad/viewer";
import { contributions, toolRunner } from "@app/host.ts";
import { tx } from "@app/i18n.ts";
import { commit, confirmEdit, definitionOf, getViewer, setDisplayMode, state } from "@app/store.ts";
import { activeKind } from "@app/workspace.ts";
import { activeSection, sectionSettings } from "@app/section.ts";
import { explodeFraction, setExplodeFraction } from "@app/assembly/explode.ts";
import { cameraToView, planePoint, projectPoint, viewToCamera } from "./camera.ts";
import type { SectionSpec, SketchPreview, SketchSpec, Stage, ToolOutcome } from "./player.ts";
import type { DisplayKind, FilmCamera, FilmRecipe, Vec2 } from "./recipe.ts";

/**
 * Stage of the films over the running application: design tools through the host's tool runner (AI module) or the
 * tools contributed by modules, film camera applied to the 3D viewer before each captured frame, display modes,
 * section, exploded view, Motion studies, sketch being clicked (drawn over the view) and real spline sketches.
 */

const NORMALS: Record<"XY" | "XZ" | "YZ", [number, number, number]> = { XY: [0, 0, 1], XZ: [0, 1, 0], YZ: [1, 0, 0] };
const DISPLAY: Record<DisplayKind, DisplayMode> = { shaded: "shaded", edges: "shadedEdges", wireframe: "wireframe", hiddenLines: "hiddenLines" };

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Waits for the recalculation in progress (kernel idle), then one displayed frame. */
export async function settle(timeout = 60_000): Promise<void> {
  const t0 = performance.now();
  await frame();
  while ((state.kernel === "busy" || state.kernel === "loading") && performance.now() - t0 < timeout) await new Promise((r) => setTimeout(r, 40));
  await frame();
}

const text = (v: unknown, isError = false): ToolOutcome => ({ content: [{ type: "text", text: JSON.stringify(v) }], ...(isError ? { isError } : {}) });

/** Motion module (always built in): loaded on demand, absent from a build without it. */
type MotionSession = typeof import("../../motion/src/ui/session.ts");
type MotionEngine = typeof import("../../motion/src/ui/engine.ts");

export class AppStage implements Stage {
  private cam: FilmCamera;
  private preview: SketchPreview | null = null;
  private readonly saved: { display: DisplayMode; explode: number };
  private sectionTouched = false;

  private constructor(
    readonly recipe: FilmRecipe,
    private readonly motionApi: { session: MotionSession; engine: MotionEngine } | null,
  ) {
    const v = getViewer();
    const h = v?.element.clientHeight ?? 1;
    this.cam = v ? viewToCamera(v.cameraState(), this.pxPerMm(h)) : { target: [0, 0, 0], az: 30, el: 25, r: 100 };
    this.saved = { display: state.displayMode, explode: explodeFraction() };
  }

  static async create(recipe: FilmRecipe): Promise<AppStage> {
    let motionApi: { session: MotionSession; engine: MotionEngine } | null = null;
    try {
      const [session, engine] = await Promise.all([import("../../motion/src/ui/session.ts"), import("../../motion/src/ui/engine.ts")]);
      motionApi = { session, engine };
    } catch {
      motionApi = null;
    }
    return new AppStage(recipe, motionApi);
  }

  /** Viewer zoom per mm of framed radius, for a live view `h` px high (the capture keeps the vertical framing). */
  private pxPerMm(h: number): number {
    const { width: w, height: hh } = this.recipe;
    return (h * Math.min(w, hh)) / (2 * hh);
  }

  /** Places the viewer on the film camera (before each capture: tools and documents may move the view). */
  applyCamera(v: Viewer, liveHeight: number): void {
    const s = cameraToView(this.cam, this.pxPerMm(liveHeight), Math.max(2000, this.cam.r * 8));
    v.setCameraState(s);
  }

  // --- Stage ------------------------------------------------------------------------------------------

  async runTool(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    if (name.startsWith("film_")) return text({ error: `${name} cannot be called from a film` }, true);
    const runner = toolRunner();
    let out: ToolOutcome;
    if (runner) out = await runner(name, args);
    else {
      const tool = contributions("aiTools").find((t) => t.id === name);
      if (!tool) return text({ error: `unknown tool ${name} (design tools need the AI module)` }, true);
      out = await tool.run(args);
    }
    await settle();
    return out;
  }

  camera(): FilmCamera {
    return { ...this.cam, target: [...this.cam.target] };
  }

  setCamera(c: FilmCamera): void {
    this.cam = { ...c, target: [...c.target] };
  }

  fitCamera(from: FilmCamera): FilmCamera {
    const v = getViewer();
    if (!v) return from;
    const before = v.cameraState();
    v.fit();
    const s = v.cameraState();
    v.setCameraState(before);
    const w = Math.max(1, v.element.clientWidth);
    const h = Math.max(1, v.element.clientHeight);
    // fit() frames the bounding sphere (radius × 1.15) in the smaller side of the view.
    const r = Math.min(w, h) / (2 * (s.zoom ?? 1));
    return { target: [...s.target], az: from.az, el: from.el, r };
  }

  setDisplay(d: DisplayKind): void {
    setDisplayMode(DISPLAY[d]);
  }

  setSection(s: SectionSpec | null): void {
    this.sectionTouched = true;
    getViewer()?.setSection(s ? { normal: NORMALS[s.plane], offset: s.offset, flip: s.flip, cap: true } : null);
  }

  explode(): number {
    return explodeFraction();
  }

  setExplode(f: number): void {
    setExplodeFraction(f);
  }

  motion = async (study: string | undefined, time: number): Promise<void> => {
    const m = this.motionApi;
    if (!m) throw new Error("motion studies are not available (Motion module missing)");
    const { session } = m;
    if (activeKind() !== "assembly") throw new Error("motion: the active document is not an assembly");
    const s = this.findStudy(study);
    if (!s) throw new Error(study ? `motion: no study "${study}"` : "motion: the assembly has no study");
    if (!session.study()) session.startMotion();
    if (session.study()?.id !== s.id) session.selectStudy(s.id);
    // Frames baked in the background: wait until the requested one exists.
    const t0 = performance.now();
    while (!session.frameOf(time) && performance.now() - t0 < 120_000) await new Promise((r) => setTimeout(r, 50));
    if (!session.frameOf(time)) throw new Error("motion: the study could not be computed");
    session.seek(time);
  };

  motionDuration = (study: string | undefined): number => this.findStudy(study)?.duration ?? 5;

  private findStudy(key: string | undefined) {
    const list = this.motionApi?.session.studies() ?? [];
    if (!key) return list[0];
    return list.find((s) => s.id === key) ?? list.find((s) => s.name === key) ?? list.find((s) => s.name.toLowerCase() === key.toLowerCase());
  }

  sketchPreview(s: SketchPreview | null): void {
    this.preview = s ? { ...s, points: s.points.map((p) => [...p] as Vec2) } : null;
  }

  /** Spline sketch built like the spline tool of the sketch editor (interpolated poles), added to the active part. */
  async splineSketch(spec: SketchSpec): Promise<ToolOutcome> {
    if (activeKind() !== "part") return text({ error: "the active document is not a part (new_document first)" }, true);
    if (state.editing) confirmEdit();
    const through = spec.points.map(([x, y]) => ({ x, y }));
    const fit = interpolateBSpline(through, spec.closed);
    if (!fit) return text({ error: "no spline through these points" }, true);
    const geometry: SkGeometry[] = [];
    const n = fit.poles.length;
    const poles = fit.poles.map((p, i) => {
      const id = newId();
      // Open spline: its ends are its first and last points; the other poles are construction points.
      const end = !spec.closed && (i === 0 || i === n - 1);
      const at = end ? through[i === 0 ? 0 : through.length - 1]! : p;
      geometry.push({ id, type: "point", x: at.x, y: at.y, ...(end ? {} : { construction: true }) });
      return id;
    });
    const curve = newId();
    geometry.push({ id: curve, type: "bspline", poles, degree: fit.degree, ...(spec.closed ? { periodic: true } : {}) });
    const base = tx(definitionOf("sketch")!.label);
    let k = 1;
    while (state.doc.features.some((f) => f.name === `${base}${k}`)) k++;
    const feature: Feature = {
      id: newId(),
      type: "sketch",
      name: `${base}${k}`,
      params: {},
      sketch: { plane: { base: spec.plane, offset: String(spec.offset) }, geometry, constraints: [], dimensions: [] },
    };
    commit((d) => {
      d.features.splice(d.rollback, 0, feature);
      d.rollback++;
    });
    await settle();
    const status = state.statuses[feature.id];
    return status ? text({ id: feature.id, name: feature.name, error: status }, true) : text({ id: feature.id, name: feature.name, curve });
  }

  /** Draws the sketch being clicked over the 3D view (output frame of `w` × `h` px). */
  drawPreview(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, w: number, h: number): void {
    const s = this.preview;
    if (!s || s.points.length === 0) return;
    const px = s.points.map((p) => {
      const [u, v] = projectPoint(this.cam, planePoint(s.plane, s.offset, p), w, h);
      return [u * w, v * h] as Vec2;
    });
    const m = Math.min(w, h);
    ctx.save();
    ctx.strokeStyle = "#ff5a1f";
    ctx.fillStyle = "#ff5a1f";
    ctx.lineWidth = Math.max(2, m * 0.004);
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.beginPath();
    const pts = s.closed ? [...px, px[0]!] : px;
    if (s.spline && px.length > 2) catmullRom(ctx, px, s.closed);
    else pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    for (const [x, y] of px) {
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3, m * 0.006), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Display settings back to what they were before the film. */
  restore(): void {
    if (state.displayMode !== this.saved.display) setDisplayMode(this.saved.display);
    if (this.sectionTouched) getViewer()?.setSection(sectionSettings(activeSection()));
    if (explodeFraction() !== this.saved.explode) setExplodeFraction(this.saved.explode);
  }
}

/** Smooth curve through the points (Catmull-Rom as cubic Béziers). */
function catmullRom(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, p: Vec2[], closed: boolean): void {
  const n = p.length;
  const at = (i: number): Vec2 => (closed ? p[((i % n) + n) % n]! : p[Math.max(0, Math.min(n - 1, i))]!);
  ctx.moveTo(p[0]![0], p[0]![1]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
  }
}
