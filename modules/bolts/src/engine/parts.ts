import type { GeometryRecipe, Solid, V2 } from "@solidus-cad/sdk";
import { ISO_4017, ISO_4032, ISO_4762, ISO_7089, NUT_GRADE, WASHER_GRADE, type Grade, type ScrewStandard, type Size } from "./standards.ts";

/**
 * Simplified 3D models of the fasteners (thread not modeled), as geometric recipes of the kernel.
 * Local frames, axis Z:
 * - screw: bearing face of the head at z = 0, head toward +Z, shank toward −Z (to z = −L);
 * - washer and nut: bearing face at z = 0, toward +Z (to z = h or m).
 */

export type FastenerKind = "screw" | "nut" | "washer";

export interface FastenerSpec {
  kind: FastenerKind;
  /** Screw: ISO 4762 or ISO 4017; nut: ISO 4032; washer: ISO 7089. */
  standard: string;
  d: Size;
  /** Screw: nominal length. */
  length?: number;
  grade: Grade;
}

/** Hexagon with this width across flats, centered on the origin (two flats parallel to X). */
export function hexagon(s: number): V2[] {
  const R = s / Math.sqrt(3);
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i;
    return [R * Math.cos(a), R * Math.sin(a)] as V2;
  });
}

const at = (z: number) => ({ origin: [0, 0, z] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xDir: [1, 0, 0] as [number, number, number] });

export function screwRecipe(standard: ScrewStandard, d: Size, L: number): GeometryRecipe {
  if (!(L > 0)) throw new Error("length > 0");
  const shank: Solid = { op: "cylinder", r: d / 2, h: L, at: [0, 0, -L] };
  if (standard === "ISO 4762") {
    const [dk, k, s, t] = ISO_4762[d];
    const head: Solid = { op: "cylinder", r: dk / 2, h: k, at: [0, 0, 0] };
    const socket: Solid = { op: "extrude", profile: { outer: { kind: "polygon", points: hexagon(s) } }, h: t + 1, plane: at(k - t) };
    return { solid: { op: "union", solids: [{ op: "cut", from: head, tools: [socket] }, shank] }, mode: "replace" };
  }
  const [s, k] = ISO_4017[d];
  const head: Solid = { op: "extrude", profile: { outer: { kind: "polygon", points: hexagon(s) } }, h: k, plane: "XY" };
  return { solid: { op: "union", solids: [head, shank] }, mode: "replace" };
}

export function nutRecipe(d: Size): GeometryRecipe {
  const [s, m] = ISO_4032[d];
  return { solid: { op: "extrude", profile: { outer: { kind: "polygon", points: hexagon(s) }, holes: [{ kind: "circle", center: [0, 0], r: d / 2 }] }, h: m, plane: "XY" }, mode: "replace" };
}

export function washerRecipe(d: Size): GeometryRecipe {
  const [d1, d2, h] = ISO_7089[d];
  return { solid: { op: "extrude", profile: { outer: { kind: "circle", center: [0, 0], r: d2 / 2 }, holes: [{ kind: "circle", center: [0, 0], r: d1 / 2 }] }, h, plane: "XY" }, mode: "replace" };
}

export function recipeOf(f: FastenerSpec): GeometryRecipe {
  if (f.kind === "screw") return screwRecipe(f.standard as ScrewStandard, f.d, f.length ?? 0);
  return f.kind === "nut" ? nutRecipe(f.d) : washerRecipe(f.d);
}

/** Height of the part along its axis, from its bearing face (screw: the head). */
export function heightOf(f: FastenerSpec): number {
  if (f.kind === "nut") return ISO_4032[f.d][1];
  if (f.kind === "washer") return ISO_7089[f.d][2];
  return f.standard === "ISO 4762" ? ISO_4762[f.d][1] : ISO_4017[f.d][1];
}

/** Standard reference, language independent: "ISO 4762 M8×30 - 8.8", "ISO 4032 M8 - 8", "ISO 7089 8 - 200 HV". */
export function referenceOf(f: FastenerSpec): string {
  if (f.kind === "screw") return `${f.standard} M${f.d}×${f.length} - ${f.grade}`;
  if (f.kind === "nut") return `ISO 4032 M${f.d} - ${NUT_GRADE[f.grade]}`;
  return `ISO 7089 ${f.d} - ${WASHER_GRADE[f.grade]}`;
}

/** Fields of the designation templates ({d}, {L}, {g}). */
export function designationFields(f: FastenerSpec): Record<string, string> {
  const g = f.kind === "screw" ? f.grade : f.kind === "nut" ? NUT_GRADE[f.grade] : WASHER_GRADE[f.grade];
  return { d: String(f.d), L: String(f.length ?? ""), g };
}

/** Fills a template "Vis CHC ISO 4762 M{d}×{L} - {g}". */
export const fill = (template: string, fields: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (m, k: string) => fields[k] ?? m);
