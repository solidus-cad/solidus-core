import type { PmiNote } from "@solidus-cad/sdk";
import type { StepColors } from "./stepAssembly.ts";

/**
 * STEP AP242 with the 3D dimensions (PMI) of the part or the assembly: the dimensions sent to the kernel (query
 * "stepPmi", core/io/pmi.hpp), measured again where the model is now, and their tolerances read from the text typed
 * after the value. Also the colors of an IGES file (query "igesColors"), in the form of the STEP import colors.
 */

type V3 = [number, number, number];

/** Tolerance of a dimension: signed deviations (mm or degrees), or an ISO fit ("H7", first of "H7/g6"). */
export type PmiTolerance = { plus: number; minus: number } | { fit: string };

/** Dimension of the "stepPmi" query (anchor points in the coordinates of the exported shape). */
export interface StepPmiDim {
  kind: PmiNote["kind"];
  points: V3[];
  value: number;
  dir?: V3;
  elements?: ("face" | "edge" | "axis")[];
  tol?: PmiTolerance;
  /** Graphic presentation (lines and label as in the 3D view), written as polylines in an annotation plane. */
  presentation?: PmiPresentation;
}

/** Lines of a dimension (extension and dimension lines, arrows, arcs) and its label (text and position). */
export interface PmiPresentation {
  segments: [V3, V3][];
  polylines: V3[][];
  label: V3;
  text: string;
}

const num = (s: string) => Number(s.replace(",", "."));
const NUM = "(\\d+(?:[.,]\\d+)?|[.,]\\d+)";

/**
 * Tolerance typed after a value: "±0.1", "+/-0.05", "+0.2/0", "+0.2/-0.1", "+0.1 -0.05", "0/-0.2", "H7", "g6", "H7/g6".
 * Undefined when the text is none of these (it stays in the drawings, not in the STEP).
 */
export function parseTolerance(text: string | undefined): PmiTolerance | undefined {
  const s = (text ?? "").trim().replace(/\s+/g, " ");
  if (!s) return undefined;
  let m = new RegExp(`^(?:±|\\+/-|\\+-) ?${NUM}$`).exec(s);
  if (m) return { plus: num(m[1]!), minus: -num(m[1]!) };
  m = new RegExp(`^([+-]?) ?${NUM} ?(?:/ ?| )([+-]?) ?${NUM}$`).exec(s);
  if (m) {
    const a = (m[1] === "-" ? -1 : 1) * num(m[2]!);
    const b = (m[3] === "-" ? -1 : 1) * num(m[4]!);
    return { plus: Math.max(a, b), minus: Math.min(a, b) };
  }
  if (/^[A-Za-z]{1,2}\d{1,2}(?: ?\/ ?[A-Za-z]{1,2}\d{1,2})?$/.test(s)) return { fit: s.replace(/ /g, "") };
  return undefined;
}

/** Geometry of a note measured again (pmi.ts `pmiGeometry`), reduced to what the export uses. */
export type MeasuredNote =
  | { kind: "distance"; a: V3; b: V3; dir?: V3 | null; value: number; lost: boolean }
  | { kind: "diameter" | "radius"; c: V3; e: V3; r: number; value: number; lost: boolean }
  | { kind: "angle"; a: V3; b: V3; value: number; lost: boolean };

/**
 * Dimensions of the query, from the notes and their geometry (null or lost: left out, counted in `left`), with their
 * graphic presentation when `drawings` gives it.
 */
export function stepPmiDims(notes: PmiNote[], measured: (MeasuredNote | null)[], drawings: (PmiPresentation | null)[] = []): { dims: StepPmiDim[]; left: number } {
  const dims: StepPmiDim[] = [];
  let left = 0;
  notes.forEach((n, i) => {
    const g = measured[i];
    if (!g || g.lost) {
      left++;
      return;
    }
    const tol = parseTolerance(n.tol);
    const d = drawings[i];
    const presentation = d ? { presentation: { segments: d.segments, polylines: d.polylines, label: d.label, text: d.text } } : {};
    const base = { value: g.value, ...(tol ? { tol } : {}), ...presentation };
    if (g.kind === "distance") dims.push({ kind: "distance", points: [g.a, g.b], ...(g.dir ? { dir: g.dir } : {}), ...base });
    else if (g.kind === "angle") dims.push({ kind: "angle", points: [g.a, g.b], elements: (n.elements ?? []).map((e) => e.kind), ...base });
    // Diameter, radius: a point of the circle, on the face of revolution.
    else dims.push({ kind: g.kind, points: [[g.c[0] + g.e[0] * g.r, g.c[1] + g.e[1] * g.r, g.c[2] + g.e[2] * g.r]], ...base });
  });
  return { dims, left };
}

/** Answer of the "stepPmi" query. */
export interface StepPmiResult {
  step: string;
  written: number;
  skipped: { index: number; reason: string }[];
}

/** Answer of the "igesColors" query. */
export interface IgesColors {
  count: number;
  faces: { face: number; color: string }[];
}

/**
 * Colors of an IGES file as those of a STEP import: when every face is colored, the most frequent color becomes the
 * color of the part and only the other faces are listed; otherwise the colored faces only.
 */
export function igesPartColors(r: IgesColors | null): StepColors | null {
  if (!r?.faces.length) return null;
  if (r.faces.length < r.count) return { faces: r.faces.map((f) => ({ rank: f.face, color: f.color })) };
  const counts = new Map<string, number>();
  for (const f of r.faces) counts.set(f.color, (counts.get(f.color) ?? 0) + 1);
  const color = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
  return { color, faces: r.faces.filter((f) => f.color !== color).map((f) => ({ rank: f.face, color: f.color })) };
}
