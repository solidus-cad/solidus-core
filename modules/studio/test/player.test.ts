import { describe, expect, it } from "vitest";
import { ease, lerpCamera, planePoint, projectPoint, shortestAz, viewToCamera, cameraToView } from "../src/camera.ts";
import { buildTimeline, FilmError, FilmPlayer, INTRO_MS, OUTRO_MS, spanAlpha, textOverlayAt, type FrameInfo, type Stage, type ToolOutcome } from "../src/player.ts";
import { validateRecipe, type FilmCamera, type FilmRecipe } from "../src/recipe.ts";

function recipe(steps: unknown[], extra: Record<string, unknown> = {}): FilmRecipe {
  const r = validateRecipe({ format: "cadycam.film", version: 1, title: "", brand: false, fps: 10, steps, ...extra });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.recipe;
}

class MockStage implements Stage {
  cam: FilmCamera = { target: [0, 0, 0], az: 0, el: 0, r: 100 };
  calls: { name: string; args: Record<string, unknown> }[] = [];
  previews: unknown[] = [];
  exploded = 0;
  display = "";
  section: unknown = undefined;
  motionTimes: number[] = [];
  results: Record<string, ToolOutcome> = {};
  async runTool(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    this.calls.push({ name, args });
    return this.results[name] ?? { content: [{ type: "text", text: JSON.stringify({ id: `${name}-${this.calls.length}` }) }] };
  }
  camera() {
    return this.cam;
  }
  setCamera(c: FilmCamera) {
    this.cam = c;
  }
  fitCamera(from: FilmCamera): FilmCamera {
    return { ...from, target: [10, 0, 0], r: 50 };
  }
  setDisplay(d: string) {
    this.display = d;
  }
  setSection(s: unknown) {
    this.section = s;
  }
  explode() {
    return this.exploded;
  }
  setExplode(f: number) {
    this.exploded = f;
  }
  motion(_s: string | undefined, t: number) {
    this.motionTimes.push(t);
  }
  motionDuration() {
    return 2;
  }
  sketchPreview(s: unknown) {
    this.previews.push(s);
  }
}

async function play(r: FilmRecipe, stage = new MockStage()) {
  const frames: FrameInfo[] = [];
  const res = await new FilmPlayer(r, stage).play({ onFrame: (f) => void frames.push(structuredClone(f)) });
  return { frames, res, stage };
}

describe("easing and camera math", () => {
  it("eases from 0 to 1", () => {
    for (const k of ["linear", "in", "out", "inOut"] as const) {
      expect(ease(k, 0)).toBe(0);
      expect(ease(k, 1)).toBe(1);
    }
    expect(ease("inOut", 0.5)).toBeCloseTo(0.5);
    expect(ease("in", 0.5)).toBeLessThan(0.5);
    expect(ease("out", 0.5)).toBeGreaterThan(0.5);
  });

  it("turns the shortest way between azimuths", () => {
    expect(shortestAz(350, 10)).toBe(370);
    expect(shortestAz(10, 350)).toBe(-10);
    const c = lerpCamera({ target: [0, 0, 0], az: 350, el: 0, r: 10 }, { target: [10, 0, 0], az: 10, el: 20, r: 40 }, 0.5);
    expect(c.az).toBe(360);
    expect(c.el).toBe(10);
    expect(c.target).toEqual([5, 0, 0]);
    expect(c.r).toBeCloseTo(20); // geometric zoom
  });

  it("converts the film camera to a view state and back", () => {
    const iso = (Math.atan(1 / Math.SQRT2) * 180) / Math.PI;
    const c: FilmCamera = { target: [1, 2, 3], az: 45, el: iso, r: 80 };
    const v = cameraToView(c, 500, 1000);
    // Iso view of the viewer: eye toward (1, -1, 1).
    const d = v.position.map((x, i) => x - c.target[i]!);
    expect(d[0]).toBeCloseTo(-d[1]!, 6);
    expect(d[0]).toBeCloseTo(d[2]!, 6);
    expect(v.zoom).toBeCloseTo(500 / 80);
    const back = viewToCamera(v, 500);
    expect(back.az).toBeCloseTo(45);
    expect(back.el).toBeCloseTo(iso);
    expect(back.r).toBeCloseTo(80);
  });

  it("projects into the output frame, r filling the smaller side", () => {
    const c: FilmCamera = { target: [0, 0, 0], az: 0, el: 0, r: 100 };
    expect(projectPoint(c, [0, 50, 0], 1920, 1080)).toEqual([0.5, 0.5]);
    const [x, y] = projectPoint(c, [100, 0, 100], 1080, 1920);
    expect(x).toBeCloseTo(1);
    expect(y).toBeCloseTo(0.5 - 0.5 * (1080 / 1920));
    expect(planePoint("XZ", 5, [1, 2])).toEqual([1, -5, 2]);
    expect(planePoint("YZ", 5, [1, 2])).toEqual([5, 1, 2]);
  });
});

describe("timeline", () => {
  it("adds intro, steps and end card", () => {
    const r = recipe([{ camera: { az: 30 }, ms: 1000 }, { wait: 500 }, { tool: "x" }], { brand: true, title: "T" });
    const tl = buildTimeline(r);
    const intro = (INTRO_MS * 10) / 1000;
    expect(tl.segments.map((s) => [s.kind, s.start, s.frames])).toEqual([
      ["intro", 0, intro],
      ["camera", intro, 10],
      ["wait", intro + 10, 5],
      ["tool", intro + 15, 6],
      ["outro", intro + 21, (OUTRO_MS * 10) / 1000],
    ]);
    expect(tl.totalFrames).toBe(intro + 21 + 18);
    expect(tl.duration).toBeCloseTo(tl.totalFrames / 10);
  });

  it("plays captions over the next steps and holds the end", () => {
    const tl = buildTimeline(recipe([{ caption: "a", ms: 2000 }, { wait: 500 }, { caption: "b", ms: 300, hold: true }]));
    expect(tl.spans.map((s) => [s.text, s.start, s.frames])).toEqual([
      ["a", 0, 5],
      ["b", 5, 3],
    ]);
    // Caption "a" cut by "b"; nothing pending after the last step.
    expect(tl.totalFrames).toBe(8);
    const tl2 = buildTimeline(recipe([{ caption: "a", ms: 2000 }, { wait: 500 }]));
    expect(tl2.segments.at(-1)).toMatchObject({ kind: "tail", start: 5, frames: 15 });
    expect(tl2.totalFrames).toBe(20);
  });

  it("times sketch clicks per point and motion from the study", () => {
    const tl = buildTimeline(recipe([{ sketchClicks: { plane: "XY", points: [[0, 0], [10, 0], [10, 10]] }, ms: 400 }, { motion: { from: 1 } }]), () => 3);
    expect(tl.segments[0]!.frames).toBe(3 * 4 + 5);
    expect(tl.segments[1]!.frames).toBe(20);
  });

  it("fades spans in and out", () => {
    const span = { start: 10, frames: 20 };
    expect(spanAlpha(span, 9, 10)).toBe(0);
    expect(spanAlpha(span, 10, 10)).toBeCloseTo(1 / 3);
    expect(spanAlpha(span, 20, 10)).toBe(1);
    expect(spanAlpha(span, 29, 10)).toBeCloseTo(1 / 3);
    expect(spanAlpha(span, 30, 10)).toBe(0);
  });

  it("shows the title card and the end card", () => {
    const tl = buildTimeline(recipe([{ title: "Hello", subtitle: "World", ms: 1000 }], { brand: true }));
    expect(textOverlayAt(tl, 5).title).toMatchObject({ text: "Hello", subtitle: "World", alpha: 1 });
    expect(textOverlayAt(tl, 5).endCard).toBe(0);
    expect(textOverlayAt(tl, tl.totalFrames - 1).endCard).toBe(1);
  });
});

describe("player", () => {
  it("emits every frame of the timeline in order", async () => {
    const r = recipe([{ camera: { az: 90, r: 50 }, ms: 1000 }, { caption: "x", ms: 500 }, { orbit: { from: 0, to: 180 }, ms: 1000 }], { brand: true, title: "T" });
    const { frames, res } = await play(r);
    const tl = buildTimeline(r);
    expect(res.frames).toBe(tl.totalFrames);
    expect(frames.map((f) => f.frame)).toEqual([...Array(tl.totalFrames).keys()]);
    expect(frames[0]!.time).toBe(0);
  });

  it("animates the camera with easing and reaches the target", async () => {
    const { frames, stage } = await play(recipe([{ camera: { az: 90, target: [10, 0, 0] }, ms: 1000 }]));
    expect(frames).toHaveLength(10);
    expect(stage.cam).toMatchObject({ az: 90, target: [10, 0, 0], r: 100 });
    // inOut: slow at the start.
    expect(frames[0]!.camera.az).toBeLessThan(9);
    expect(frames[4]!.camera.az).toBeCloseTo(45);
  });

  it("orbits linearly from the given azimuth", async () => {
    const { frames } = await play(recipe([{ orbit: { from: 0, to: 360, el: 20 }, ms: 1000 }]));
    expect(frames.map((f) => Math.round(f.camera.az))).toEqual([36, 72, 108, 144, 180, 216, 252, 288, 324, 360]);
    expect(frames[0]!.camera.el).toBe(20);
  });

  it("runs tools with references and stores results", async () => {
    const { stage, res } = await play(recipe([{ tool: "create_sketch", args: { plane: "XY" }, as: "sk" }, { tool: "add_feature", args: { sketch: "$sk.id" }, as: "f" }]));
    expect(stage.calls).toEqual([
      { name: "create_sketch", args: { plane: "XY" } },
      { name: "add_feature", args: { sketch: "create_sketch-1" } },
    ]);
    expect(res.vars.f).toEqual({ id: "add_feature-2" });
  });

  it("stops at a failing tool with the step index", async () => {
    const stage = new MockStage();
    stage.results.bad = { content: [{ type: "text", text: "Erreur : nope" }], isError: true };
    const p = play(recipe([{ wait: 100 }, { tool: "bad" }]), stage);
    await expect(p).rejects.toBeInstanceOf(FilmError);
    await expect(play(recipe([{ wait: 100 }, { tool: "bad" }]), stage)).rejects.toMatchObject({ step: 1 });
  });

  it("creates a real spline sketch through the stage, or a polyline without it", async () => {
    const steps = [{ sketchClicks: { plane: "XZ", offset: 5, points: [[0, 0], [20, 10], [40, 0]], spline: true }, as: "sk" }, { tool: "add_feature", args: { sketch: "$sk.id" } }];
    const plain = await play(recipe(steps));
    expect(plain.stage.calls[0]).toEqual({ name: "create_sketch", args: { plane: "XZ", offset: 5, shapes: [{ kind: "polyline", points: [[0, 0], [20, 10], [40, 0]] }] } });
    const splines: unknown[] = [];
    const stage = Object.assign(new MockStage(), {
      async splineSketch(s: unknown): Promise<ToolOutcome> {
        splines.push(s);
        return { content: [{ type: "text", text: JSON.stringify({ id: "spline-1" }) }] };
      },
    });
    const { stage: st } = await play(recipe(steps), stage);
    expect(splines).toEqual([{ plane: "XZ", offset: 5, points: [[0, 0], [20, 10], [40, 0]], closed: false }]);
    expect(st.calls).toEqual([{ name: "add_feature", args: { sketch: "spline-1" } }]);
    expect((st.previews.filter(Boolean) as { spline?: boolean }[]).every((p) => p.spline)).toBe(true);
  });

  it("clicks the sketch points then creates the sketch", async () => {
    const { frames, stage } = await play(recipe([{ sketchClicks: { plane: "XY", points: [[0, 0], [50, 0], [50, 50]], closed: true }, ms: 500, as: "sk" }]));
    expect(frames).toHaveLength(3 * 5 + 5);
    const previews = stage.previews.filter(Boolean) as { points: unknown[]; closed: boolean }[];
    expect(previews.map((p) => p.points.length)).toEqual([1, 2, 3]);
    expect(previews.at(-1)!.closed).toBe(true);
    expect(stage.previews.at(-1)).toBeNull();
    expect(stage.calls[0]).toEqual({ name: "create_sketch", args: { plane: "XY", offset: 0, shapes: [{ kind: "polygon", points: [[0, 0], [50, 0], [50, 50]] }] } });
    // The cursor ends on the last point (projected), with a ripple after each click.
    const last = frames[3 * 5 - 1]!.overlay.cursor!;
    expect(last.pos[0]).toBeCloseTo(0.5 + 50 / (2 * 100 * (1920 / 1080)));
    expect(frames.some((f) => f.overlay.cursor?.ripple !== null)).toBe(true);
  });

  it("drives display, section, explode, motion and cursor", async () => {
    const { stage, frames } = await play(
      recipe([
        { display: "wireframe" },
        { section: { plane: "XZ", offset: 3 } },
        { explode: 1, ms: 500 },
        { motion: { to: 1 } },
        { cursor: { to: [0, 0, 0] }, ms: 300 },
        { cursor: { to: "hide" }, ms: 200 },
        { fit: true, ms: 300 },
      ]),
    );
    expect(stage.display).toBe("wireframe");
    expect(stage.section).toEqual({ plane: "XZ", offset: 3, flip: false });
    expect(stage.exploded).toBe(1);
    expect(stage.motionTimes[0]).toBe(0);
    expect(stage.motionTimes.at(-1)).toBe(1);
    expect(stage.cam).toMatchObject({ target: [10, 0, 0], r: 50 });
    expect(frames.at(-1)!.overlay.cursor).toBeNull();
  });

  it("can be cancelled", async () => {
    const ac = new AbortController();
    const p = new FilmPlayer(recipe([{ wait: 1000 }]), new MockStage()).play({ onFrame: (f) => void (f.frame === 3 && ac.abort()), signal: ac.signal });
    await expect(p).rejects.toThrow("cancelled");
  });
});
