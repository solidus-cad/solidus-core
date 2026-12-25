/** Small vector and rotation helpers (millimeters, part coordinates; the build plate is the XY plane, Z up). */

export type V3 = [number, number, number];
/** 3×3 rotation, row-major: build = R · part. */
export type M3 = [number, number, number, number, number, number, number, number, number];

export const IDENTITY: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: V3): V3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export const apply = (r: M3, v: V3): V3 => [r[0] * v[0] + r[1] * v[1] + r[2] * v[2], r[3] * v[0] + r[4] * v[1] + r[5] * v[2], r[6] * v[0] + r[7] * v[1] + r[8] * v[2]];
/** Inverse of a rotation: its transpose. */
export const transpose = (r: M3): M3 => [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]];
export function mul(a: M3, b: M3): M3 {
  const o = [] as unknown as M3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  return o;
}

/** Rotation of `angle` radians about a unit axis (Rodrigues). */
export function axisAngle(axis: V3, angle: number): M3 {
  const [x, y, z] = norm(axis);
  const c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
}

/** Rotation about the vertical axis of the plate. */
export const rotZ = (deg: number): M3 => axisAngle([0, 0, 1], (deg * Math.PI) / 180);

/**
 * Smallest rotation that turns the part direction `n` (outward normal of the face laid on the plate) towards −Z.
 * Rounded to exact values for the axis directions, so that a box keeps exact coordinates.
 */
export function layDown(n: V3): M3 {
  const d = norm(n);
  const target: V3 = [0, 0, -1];
  const c = dot(d, target);
  if (c > 1 - 1e-12) return [...IDENTITY];
  if (c < -1 + 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1]; // upside down: half turn about X
  const r = axisAngle(cross(d, target), Math.acos(Math.max(-1, Math.min(1, c))));
  return r.map((v) => (Math.abs(v) < 1e-12 ? 0 : Math.abs(Math.abs(v) - 1) < 1e-12 ? Math.sign(v) : v)) as M3;
}

/** 4×4 column-major matrix (3MF build items, Three.js) of the rotation followed by a translation. */
export const matrix4 = (r: M3, t: V3): number[] => [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, t[0], t[1], t[2], 1];
