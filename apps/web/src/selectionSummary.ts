/**
 * Summary of the current selection in the status bar: what the picked element measures (length of an edge, Ø of a
 * circle, l × L of a rectangular face, volume and mass of a part…). Pure functions: the geometry is read from the
 * display mesh (polylines, triangles) by the caller, no kernel call; the text is built with formatters given by the
 * caller (units, locale, translations).
 */

export type V3 = [number, number, number];

export type Measured =
  | { kind: "edge"; shape: "line" | "curve"; length: number }
  | { kind: "edge"; shape: "circle" | "arc"; length: number; r: number }
  | { kind: "face"; shape: "rect"; area: number; a: number; b: number }
  | { kind: "face"; shape: "disc" | "sphere"; area: number; r: number }
  | { kind: "face"; shape: "cylinder"; area: number; r: number; height: number | null }
  | { kind: "face"; shape: "other"; area: number }
  | { kind: "vertex"; p: V3 }
  /** Part or occurrences: volume (mm³), mass (kg, null without a material); `partial`: some parts lack a material. */
  | { kind: "body"; volume: number; mass: number | null; partial?: boolean };

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.sqrt(dot(a, a));
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** Length of a polyline. */
export function polylineLength(pts: V3[]): number {
  let l = 0;
  for (let i = 0; i + 1 < pts.length; i++) l += len(sub(pts[i + 1]!, pts[i]!));
  return l;
}

/** Circle carried by a polyline (full circle or arc): center, radius, covered angle; null if it is not circular. */
export function circleOf(pts: V3[]): { center: V3; r: number; closed: boolean; angle: number } | null {
  if (pts.length < 4) return null;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const closed = len(sub(first, last)) <= 1e-6 * (1 + len(first));
  const n = pts.length - 1;
  const a = first;
  const b = pts[Math.floor(n / (closed ? 3 : 2))]!;
  const c = pts[closed ? Math.floor((2 * n) / 3) : n]!;
  const ab = sub(b, a);
  const ac = sub(c, a);
  const nrm = cross(ab, ac);
  const d = 2 * dot(nrm, nrm);
  if (d < 1e-12) return null;
  const center = add(a, scale(add(scale(cross(nrm, ab), dot(ac, ac)), scale(cross(ac, nrm), dot(ab, ab))), 1 / d));
  const r0 = len(sub(a, center));
  const normal = scale(nrm, 1 / len(nrm));
  const tol = Math.max(r0 * 0.005, 1e-4);
  let sum = 0;
  for (const p of pts) {
    const q = sub(p, center);
    const l = len(q);
    if (Math.abs(l - r0) > tol || Math.abs(dot(q, normal)) > tol) return null;
    sum += l;
  }
  let angle = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const u = sub(pts[i]!, center);
    const v = sub(pts[i + 1]!, center);
    angle += Math.atan2(len(cross(u, v)), dot(u, v));
  }
  return { center, r: sum / pts.length, closed, angle: closed ? Math.PI * 2 : angle };
}

/** Edge from its polyline: straight line, full circle, arc, or any other curve. */
export function classifyEdge(pts: V3[]): Measured {
  const length = polylineLength(pts);
  if (pts.length >= 2) {
    const a = pts[0]!;
    const dir = sub(pts[pts.length - 1]!, a);
    const l = len(dir);
    const tol = Math.max(l * 1e-4, 1e-6);
    if (l > 1e-9 && pts.every((p) => len(cross(sub(p, a), dir)) / l <= tol)) return { kind: "edge", shape: "line", length: l };
  }
  const c = circleOf(pts);
  if (c) return c.closed ? { kind: "edge", shape: "circle", r: c.r, length: 2 * Math.PI * c.r } : { kind: "edge", shape: "arc", r: c.r, length: c.r * c.angle };
  return { kind: "edge", shape: "curve", length };
}

/** Area of a triangle list. */
export function trianglesArea(tris: [V3, V3, V3][]): number {
  let s = 0;
  for (const [a, b, c] of tris) s += len(cross(sub(b, a), sub(c, a))) / 2;
  return s;
}

/**
 * Planar face (normal `n`) from its triangles: rectangle (l × L, sides along a triangle side), disc, or another shape.
 * The rectangle is recognized when its area equals that of its bounding rectangle (a face with holes is not one).
 */
export function classifyPlanar(tris: [V3, V3, V3][], n: V3): Measured {
  const area = trianglesArea(tris);
  const other: Measured = { kind: "face", shape: "other", area };
  if (tris.length === 0 || area <= 0) return other;
  const nn = scale(n, 1 / (len(n) || 1));
  const u0: V3 = Math.abs(nn[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = cross(nn, u0);
  const ul = len(u);
  const ux = scale(u, 1 / ul);
  const vx = cross(nn, ux);
  const pts: [number, number][] = [];
  for (const t of tris) for (const p of t) pts.push([dot(p, ux), dot(p, vx)]);
  // Candidate directions: triangle sides (the longest first), angle modulo 90°.
  const sides: [number, number][] = [];
  for (let i = 0; i < pts.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const p = pts[i + k]!;
      const q = pts[i + ((k + 1) % 3)]!;
      sides.push([Math.atan2(q[1] - p[1], q[0] - p[0]), Math.hypot(q[0] - p[0], q[1] - p[1])]);
    }
  sides.sort((x, y) => y[1] - x[1]);
  const angles: number[] = [];
  for (const [ang, l] of sides) {
    if (l <= 0) continue;
    const m = ((ang % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (!angles.some((x) => Math.abs(x - m) < 1e-4 || Math.abs(Math.abs(x - m) - Math.PI / 2) < 1e-4)) angles.push(m);
    if (angles.length >= 32) break;
  }
  for (const ang of angles) {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
    for (const [x, y] of pts) {
      const a = x * c + y * s;
      const b = -x * s + y * c;
      minA = Math.min(minA, a);
      maxA = Math.max(maxA, a);
      minB = Math.min(minB, b);
      maxB = Math.max(maxB, b);
    }
    const w = maxA - minA;
    const h = maxB - minB;
    if (Math.abs(w * h - area) <= 1e-3 * area) return { kind: "face", shape: "rect", area, a: Math.min(w, h), b: Math.max(w, h) };
  }
  // Disc: area of the circle through the farthest point from the centroid (tessellated outline: a little smaller, down to 5 %).
  let cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i += 3) {
    const a = pts[i]!, b = pts[i + 1]!, d = pts[i + 2]!;
    const ta = Math.abs((b[0] - a[0]) * (d[1] - a[1]) - (d[0] - a[0]) * (b[1] - a[1])) / 2;
    cx += ((a[0] + b[0] + d[0]) / 3) * ta;
    cy += ((a[1] + b[1] + d[1]) / 3) * ta;
  }
  cx /= area;
  cy /= area;
  let r = 0;
  for (const [x, y] of pts) r = Math.max(r, Math.hypot(x - cx, y - cy));
  const disc = Math.PI * r * r;
  if (area <= disc * 1.001 && area >= disc * 0.95) return { kind: "face", shape: "disc", area, r };
  return other;
}

/** Extent of points along a direction (height of a cylinder along its axis). */
export function extentAlong(pts: V3[], d: V3): number {
  const k = 1 / (len(d) || 1);
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) {
    const x = dot(p, d) * k;
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return pts.length ? hi - lo : 0;
}

/** Sphere carried by points and their normals (q = c + r·n, least squares); null if they do not lie on one. */
export function sphereOf(pts: V3[], normals: V3[]): { center: V3; r: number } | null {
  if (pts.length < 6 || normals.length !== pts.length) return null;
  // Unknowns (cx, cy, cz, r): each point gives 3 rows [I | n] x = q.
  const A = Array.from({ length: 16 }, () => 0);
  const b = [0, 0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i]!;
    const nv = normals[i]!;
    const nl = len(nv) || 1;
    const nu = scale(nv, 1 / nl);
    for (let k = 0; k < 3; k++) {
      const row = [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0, nu[k]!];
      for (let ri = 0; ri < 4; ri++) {
        for (let c = 0; c < 4; c++) A[ri * 4 + c]! += row[ri]! * row[c]!;
        b[ri]! += row[ri]! * q[k]!;
      }
    }
  }
  const x = solve(A, b, 4);
  if (!x) return null;
  const center: V3 = [x[0]!, x[1]!, x[2]!];
  const r = Math.abs(x[3]!);
  if (r < 1e-6) return null;
  for (const p of pts) if (Math.abs(len(sub(p, center)) - r) > Math.max(r * 0.01, 1e-4)) return null;
  return { center, r };
}

function solve(A: number[], b: number[], n: number): number[] | null {
  const M = A.slice();
  const y = b.slice();
  let scaleMax = 0;
  for (const v of M) scaleMax = Math.max(scaleMax, Math.abs(v));
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r * n + i]!) > Math.abs(M[p * n + i]!)) p = r;
    if (Math.abs(M[p * n + i]!) <= 1e-9 * (scaleMax || 1)) return null;
    if (p !== i) {
      for (let c = 0; c < n; c++) [M[i * n + c], M[p * n + c]] = [M[p * n + c]!, M[i * n + c]!];
      [y[i], y[p]] = [y[p]!, y[i]!];
    }
    for (let r = i + 1; r < n; r++) {
      const f = M[r * n + i]! / M[i * n + i]!;
      for (let c = i; c < n; c++) M[r * n + c]! -= f * M[i * n + c]!;
      y[r]! -= f * y[i]!;
    }
  }
  const x = Array.from({ length: n }, () => 0);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let c = i + 1; c < n; c++) s -= M[i * n + c]! * x[c]!;
    x[i] = s / M[i * n + i]!;
  }
  return x;
}

/**
 * Selection of the part view (faces and edges, outside feature editing): a single element is measured in detail
 * (`detail`: rectangle, Ø, R…), several only by their size (`area` of a face, `length` of an edge), which is all the
 * summary of several elements shows.
 */
export function viewSelectionItems<F, E>(
  faces: F[],
  edges: E[],
  m: { faceDetail(f: F): Measured; faceArea(f: F): number; edgeDetail(e: E): Measured; edgeLength(e: E): number },
): Measured[] {
  if (faces.length + edges.length === 1) return faces.length ? [m.faceDetail(faces[0]!)] : [m.edgeDetail(edges[0]!)];
  return [
    ...faces.map((f): Measured => ({ kind: "face", shape: "other", area: m.faceArea(f) })),
    ...edges.map((e): Measured => ({ kind: "edge", shape: "curve", length: m.edgeLength(e) })),
  ];
}

export interface SummaryFormat {
  /** Length (mm) with its unit. */
  len(mm: number): string;
  /** Coordinate (mm) without unit; `unit`: the unit appended after the three coordinates. */
  num(mm: number): string;
  unit: string;
  area(mm2: number): string;
  vol(mm3: number): string;
  mass(kg: number): string;
  t(key: SummaryKey): string;
}

export type SummaryKey =
  | "status.length"
  | "status.area"
  | "status.height"
  | "status.totalLength"
  | "status.totalArea"
  | "status.circle"
  | "status.arc"
  | "status.rectangle"
  | "status.disc"
  | "status.cylinder"
  | "status.sphere"
  | "status.edges"
  | "status.faces"
  | "status.items"
  | "status.volume"
  | "status.mass";

/** Text of the status bar for the measured elements ("" when there is nothing). */
export function summaryText(items: Measured[], f: SummaryFormat): string {
  if (items.length === 0) return "";
  if (items.length > 1) {
    if (items.every((i) => i.kind === "edge")) {
      const sum = items.reduce((s, i) => s + (i.kind === "edge" ? i.length : 0), 0);
      return `${items.length} ${f.t("status.edges")} · ${f.t("status.totalLength")} ${f.len(sum)}`;
    }
    if (items.every((i) => i.kind === "face")) {
      const sum = items.reduce((s, i) => s + (i.kind === "face" ? i.area : 0), 0);
      return `${items.length} ${f.t("status.faces")} · ${f.t("status.totalArea")} ${f.area(sum)}`;
    }
    return `${items.length} ${f.t("status.items")}`;
  }
  const i = items[0]!;
  switch (i.kind) {
    case "vertex":
      return `X ${f.num(i.p[0])}  Y ${f.num(i.p[1])}  Z ${f.num(i.p[2])} ${f.unit}`;
    case "body": {
      const vol = `${f.t("status.volume")} ${f.vol(i.volume)}`;
      return i.mass === null ? vol : `${vol} · ${f.t("status.mass")} ${i.partial ? "≥ " : ""}${f.mass(i.mass)}`;
    }
    case "edge":
      if (i.shape === "circle") return `${f.t("status.circle")} Ø ${f.len(2 * i.r)}`;
      if (i.shape === "arc") return `${f.t("status.arc")} R ${f.len(i.r)} · ${f.t("status.length")} ${f.len(i.length)}`;
      return `${f.t("status.length")} ${f.len(i.length)}`;
    case "face":
      switch (i.shape) {
        case "rect":
          return `${f.t("status.rectangle")} ${f.len(i.a)} × ${f.len(i.b)} · ${f.t("status.area")} ${f.area(i.area)}`;
        case "disc":
          return `${f.t("status.disc")} Ø ${f.len(2 * i.r)}`;
        case "sphere":
          return `${f.t("status.sphere")} Ø ${f.len(2 * i.r)}`;
        case "cylinder":
          return `${f.t("status.cylinder")} Ø ${f.len(2 * i.r)}${i.height !== null ? ` · ${f.t("status.height")} ${f.len(i.height)}` : ""}`;
        default:
          return `${f.t("status.area")} ${f.area(i.area)}`;
      }
  }
}
