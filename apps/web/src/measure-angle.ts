/**
 * Angle measurement of the Tools workbench: angle between two straight edges, two planar faces, or an edge and a face
 * (the axis of a cylindrical face counts as an edge). Pure geometry, world coordinates.
 */

type V3 = [number, number, number];

/** Picked element (subset of the viewer's `DirectionPick`). */
export interface AngleElement {
  kind: "edge" | "face" | "axis";
  origin: V3;
  /** Edge / axis direction, or outward normal of a face. */
  dir: V3;
  ends?: [V3, V3];
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const deg = (rad: number) => (rad * 180) / Math.PI;
const acosDeg = (c: number) => deg(Math.acos(Math.max(-1, Math.min(1, c))));
/** Lines: straight edges and cylinder axes; planes: planar faces. */
const isLine = (d: AngleElement) => d.kind !== "face";

export interface AngleResult {
  /** Angle shown (degrees, 0–180): oriented from the common vertex of two edges that meet, otherwise acute (0–90). */
  angle: number;
  /** 180° − angle. */
  supplement: number;
  /** Two faces: angle between the outward normals (degrees, 0–180). */
  normals?: number;
  /** Parallel elements (within 0.01°): distance between them (mm), when it is defined (two lines, two planes). */
  parallelDistance?: number;
  parallel: boolean;
  perpendicular: boolean;
  /** Two edges meeting at a point: that point and the oriented directions (display of the arc). */
  vertex?: { at: V3; u: V3; v: V3; r: number };
}

const TOL_DEG = 0.01;

/** Angle between two picked elements (straight edges, cylinder axes, planar faces). */
export function angleBetween(a: AngleElement, b: AngleElement): AngleResult {
  const da = norm(a.dir);
  const db = norm(b.dir);
  const c = dot(da, db);
  const acute = acosDeg(Math.abs(c));
  let angle = acute;
  let normals: number | undefined;
  let parallelDistance: number | undefined;
  let vertex: AngleResult["vertex"];
  if (isLine(a) && isLine(b)) {
    // Two edges that share an end: angle oriented from that end (e.g. 120° inside a hexagon).
    if (a.ends && b.ends) {
      const size = Math.max(Math.hypot(...sub(a.ends[1], a.ends[0])), Math.hypot(...sub(b.ends[1], b.ends[0])));
      const tol = Math.max(size * 1e-5, 1e-6);
      for (const pa of [0, 1] as const)
        for (const pb of [0, 1] as const) {
          if (vertex || Math.hypot(...sub(a.ends[pa], b.ends[pb])) > tol) continue;
          const at = a.ends[pa];
          const u = norm(sub(a.ends[1 - pa]!, at));
          const v = norm(sub(b.ends[1 - pb]!, at));
          const r = 0.3 * Math.min(Math.hypot(...sub(a.ends[1 - pa]!, at)), Math.hypot(...sub(b.ends[1 - pb]!, at)));
          angle = acosDeg(dot(u, v));
          vertex = { at, u, v, r };
        }
    }
    if (acute < TOL_DEG) {
      const w = sub(b.origin, a.origin);
      parallelDistance = Math.hypot(...cross(w, da));
    }
  } else if (!isLine(a) && !isLine(b)) {
    normals = acosDeg(c);
    if (acute < TOL_DEG) parallelDistance = Math.abs(dot(sub(b.origin, a.origin), da));
  } else {
    // Line and plane: complement of the angle between the line and the normal.
    angle = 90 - acute;
  }
  const parallel = isLine(a) === isLine(b) ? acute < TOL_DEG : 90 - acute < TOL_DEG;
  const perpendicular = isLine(a) === isLine(b) ? 90 - acute < TOL_DEG : acute < TOL_DEG;
  return { angle, supplement: 180 - angle, normals, parallelDistance, parallel, perpendicular, vertex };
}

/** Points of the arc of the angle at the common vertex of two edges (display). */
export function anglePolyline(v: NonNullable<AngleResult["vertex"]>): V3[] {
  const th = Math.acos(Math.max(-1, Math.min(1, dot(v.u, v.v))));
  // Orthonormal basis (u, w) of the plane of the angle.
  const w0 = add(v.v, v.u, -dot(v.u, v.v));
  if (Math.hypot(...w0) < 1e-9) return [];
  const w = norm(w0);
  const n = Math.max(8, Math.ceil(deg(th) / 4));
  const out: V3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (th * i) / n;
    out.push(add(add(v.at, v.u, v.r * Math.cos(t)), w, v.r * Math.sin(t)));
  }
  return out;
}
