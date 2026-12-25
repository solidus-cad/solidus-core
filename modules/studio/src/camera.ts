import type { Ease, FilmCamera, Vec2, Vec3 } from "./recipe.ts";

/**
 * Camera math of the films (pure): easing, interpolation, conversion between the film camera (target, azimuth,
 * elevation, framed radius) and the orthographic view state of the viewer, projection into the output frame.
 */

const RAD = Math.PI / 180;

export function ease(kind: Ease, p: number): number {
  const x = Math.min(1, Math.max(0, p));
  switch (kind) {
    case "linear":
      return x;
    case "in":
      return x * x * x;
    case "out":
      return 1 - (1 - x) ** 3;
    case "inOut":
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
  }
}

export const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;
export const lerp2 = (a: Vec2, b: Vec2, p: number): Vec2 => [lerp(a[0], b[0], p), lerp(a[1], b[1], p)];
export const lerp3 = (a: Vec3, b: Vec3, p: number): Vec3 => [lerp(a[0], b[0], p), lerp(a[1], b[1], p), lerp(a[2], b[2], p)];

/** Azimuth reached from `from` toward `to` by the shortest turn (camera moves). */
export function shortestAz(from: number, to: number): number {
  const d = ((((to - from) % 360) + 540) % 360) - 180;
  return from + d;
}

/** Interpolated camera; `shortest`: the azimuth takes the shortest turn. */
export function lerpCamera(a: FilmCamera, b: FilmCamera, p: number, shortest = true): FilmCamera {
  const az = shortest ? shortestAz(a.az, b.az) : b.az;
  // Framed radius interpolated geometrically: a zoom looks even.
  const r = a.r > 0 && b.r > 0 ? a.r * (b.r / a.r) ** p : lerp(a.r, b.r, p);
  return { target: lerp3(a.target, b.target, p), az: lerp(a.az, az, p), el: lerp(a.el, b.el, p), r };
}

/** Unit vectors of the view: `back` from the target toward the eye, `right` and `up` of the screen. */
export function viewAxes(az: number, el: number): { back: Vec3; right: Vec3; up: Vec3 } {
  const a = az * RAD;
  const e = el * RAD;
  const back: Vec3 = [Math.cos(e) * Math.sin(a), -Math.cos(e) * Math.cos(a), Math.sin(e)];
  const right: Vec3 = [Math.cos(a), Math.sin(a), 0];
  const up: Vec3 = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  return { back, right, up };
}

/** Orthographic view state of the viewer (`CameraState` of @solidus-cad/viewer). */
export interface ViewState {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  zoom: number;
}

/**
 * View state of a film camera. `pxPerMm` converts the framed radius into the viewer zoom: zoom = pxPerMm / r (the
 * stage computes it from the size of the view and of the output); `distance` places the eye (clipping only).
 */
export function cameraToView(c: FilmCamera, pxPerMm: number, distance: number): ViewState {
  const { back, up } = viewAxes(c.az, c.el);
  const t = c.target;
  return {
    position: [t[0] + back[0] * distance, t[1] + back[1] * distance, t[2] + back[2] * distance],
    target: [...t],
    up,
    zoom: pxPerMm / Math.max(c.r, 1e-6),
  };
}

/** Film camera of a view state (inverse of `cameraToView`). */
export function viewToCamera(v: { position: Vec3; target: Vec3; zoom?: number }, pxPerMm: number): FilmCamera {
  const d: Vec3 = [v.position[0] - v.target[0], v.position[1] - v.target[1], v.position[2] - v.target[2]];
  const n = Math.hypot(...d) || 1;
  const el = Math.asin(Math.max(-1, Math.min(1, d[2] / n))) / RAD;
  const az = Math.abs(d[0]) + Math.abs(d[1]) < 1e-9 * n ? 0 : Math.atan2(d[0], -d[1]) / RAD;
  return { target: [...v.target], az, el, r: pxPerMm / (v.zoom ?? 1) };
}

/**
 * Position of a 3D point in the output frame (0…1 from the top left corner): orthographic projection where the
 * radius `r` fills the smaller side of the frame.
 */
export function projectPoint(c: FilmCamera, p: Vec3, width: number, height: number): Vec2 {
  const { right, up } = viewAxes(c.az, c.el);
  const d: Vec3 = [p[0] - c.target[0], p[1] - c.target[1], p[2] - c.target[2]];
  const m = Math.min(width, height);
  const halfW = (c.r * width) / m;
  const halfH = (c.r * height) / m;
  const x = (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / halfW;
  const y = (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / halfH;
  return [(x + 1) / 2, (1 - y) / 2];
}

/** 3D point of a 2D point of a sketch plane (same frames as create_sketch: XZ normal -Y, YZ normal +X). */
export function planePoint(plane: "XY" | "XZ" | "YZ", offset: number, [x, y]: Vec2): Vec3 {
  switch (plane) {
    case "XY":
      return [x, y, offset];
    case "XZ":
      return [x, -offset, y];
    case "YZ":
      return [offset, x, y];
  }
}
