/**
 * Dimensions of the standard fasteners (mm), metric coarse thread M3 to M30. These are the published values of the
 * standards (nominal or maximum dimensions, as used for a CAD model):
 * - ISO 261 / ISO 724: pitch, pitch diameter d2 and minor diameter d3 of the external thread;
 * - ISO 273: clearance holes (fine, medium, coarse series); tap drills of the coarse thread;
 * - ISO 4762: hexagon socket head cap screw; ISO 4017: hexagon head screw (thread up to the head);
 * - ISO 4032: hexagon nut, style 1; ISO 7089: plain washer, normal series, 200 HV.
 */

export const SIZES = [3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 27, 30] as const;
export type Size = (typeof SIZES)[number];

export const isSize = (d: number): d is Size => (SIZES as readonly number[]).includes(d);

/** Pitch of the coarse thread (ISO 261). */
export const PITCH: Record<Size, number> = { 3: 0.5, 4: 0.7, 5: 0.8, 6: 1, 8: 1.25, 10: 1.5, 12: 1.75, 14: 2, 16: 2, 18: 2.5, 20: 2.5, 22: 2.5, 24: 3, 27: 3, 30: 3.5 };

/** Tap drill of the coarse thread. */
export const TAP_DRILL: Record<Size, number> = { 3: 2.5, 4: 3.3, 5: 4.2, 6: 5, 8: 6.8, 10: 8.5, 12: 10.2, 14: 12, 16: 14, 18: 15.5, 20: 17.5, 22: 19.5, 24: 21, 27: 24, 30: 26.5 };

/** Clearance holes ISO 273: [fine, medium, coarse]. */
export const CLEARANCE: Record<Size, [number, number, number]> = {
  3: [3.2, 3.4, 3.6],
  4: [4.3, 4.5, 4.8],
  5: [5.3, 5.5, 5.8],
  6: [6.4, 6.6, 7],
  8: [8.4, 9, 10],
  10: [10.5, 11, 12],
  12: [13, 13.5, 14.5],
  14: [15, 15.5, 16.5],
  16: [17, 17.5, 18.5],
  18: [19, 20, 21],
  20: [21, 22, 24],
  22: [23, 24, 26],
  24: [25, 26, 28],
  27: [28, 30, 32],
  30: [31, 33, 35],
};

/** ISO 4762: [dk head diameter, k head height, s socket across flats, t socket depth]. */
export const ISO_4762: Record<Size, [number, number, number, number]> = {
  3: [5.5, 3, 2.5, 1.3],
  4: [7, 4, 3, 2],
  5: [8.5, 5, 4, 2.5],
  6: [10, 6, 5, 3],
  8: [13, 8, 6, 4],
  10: [16, 10, 8, 5],
  12: [18, 12, 10, 6],
  14: [21, 14, 12, 7],
  16: [24, 16, 14, 8],
  18: [27, 18, 14, 9],
  20: [30, 20, 17, 10],
  22: [33, 22, 17, 11],
  24: [36, 24, 19, 12],
  27: [40, 27, 19, 13.5],
  30: [45, 30, 22, 15.5],
};

/** ISO 4017: [s across flats, k head height, dw bearing diameter (min)]. */
export const ISO_4017: Record<Size, [number, number, number]> = {
  3: [5.5, 2, 4.57],
  4: [7, 2.8, 5.88],
  5: [8, 3.5, 6.88],
  6: [10, 4, 8.88],
  8: [13, 5.3, 11.63],
  10: [16, 6.4, 14.63],
  12: [18, 7.5, 16.63],
  14: [21, 8.8, 19.64],
  16: [24, 10, 22.49],
  18: [27, 11.5, 25.34],
  20: [30, 12.5, 28.19],
  22: [34, 14, 31.71],
  24: [36, 15, 33.61],
  27: [41, 17, 38],
  30: [46, 18.7, 42.75],
};

/** ISO 4032: [s across flats, m height (max)]. */
export const ISO_4032: Record<Size, [number, number]> = {
  3: [5.5, 2.4],
  4: [7, 3.2],
  5: [8, 4.7],
  6: [10, 5.2],
  8: [13, 6.8],
  10: [16, 8.4],
  12: [18, 10.8],
  14: [21, 12.8],
  16: [24, 14.8],
  18: [27, 15.8],
  20: [30, 18],
  22: [34, 19.4],
  24: [36, 21.5],
  27: [41, 23.8],
  30: [46, 25.6],
};

/** ISO 7089: [d1 inner diameter, d2 outer diameter, h thickness]. */
export const ISO_7089: Record<Size, [number, number, number]> = {
  3: [3.2, 7, 0.5],
  4: [4.3, 9, 0.8],
  5: [5.3, 10, 1],
  6: [6.4, 12, 1.6],
  8: [8.4, 16, 1.6],
  10: [10.5, 20, 2],
  12: [13, 24, 2.5],
  14: [15, 28, 2.5],
  16: [17, 30, 3],
  18: [19, 34, 3],
  20: [21, 37, 3],
  22: [23, 39, 3],
  24: [25, 44, 4],
  27: [28, 50, 4],
  30: [31, 56, 4],
};

/** Preferred nominal lengths of the screws (ISO 4762 / ISO 4017 series). */
export const LENGTHS = [5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 180, 200] as const;

/** Range of nominal lengths of each standard, per size [min, max]. */
const RANGE_4762: Record<Size, [number, number]> = {
  3: [5, 30], 4: [6, 40], 5: [8, 50], 6: [8, 60], 8: [10, 80], 10: [12, 100], 12: [16, 120], 14: [20, 140], 16: [20, 160],
  18: [25, 180], 20: [25, 200], 22: [30, 200], 24: [30, 200], 27: [40, 200], 30: [40, 200],
};
const RANGE_4017: Record<Size, [number, number]> = {
  3: [6, 30], 4: [8, 40], 5: [10, 50], 6: [12, 60], 8: [16, 80], 10: [20, 100], 12: [25, 120], 14: [30, 140], 16: [30, 150],
  18: [35, 180], 20: [40, 200], 22: [45, 200], 24: [50, 200], 27: [55, 200], 30: [60, 200],
};

export type ScrewStandard = "ISO 4762" | "ISO 4017";
export const SCREW_STANDARDS: readonly ScrewStandard[] = ["ISO 4762", "ISO 4017"];

/** Standard lengths available for a screw. */
export function lengthsOf(std: ScrewStandard, d: Size): number[] {
  const [lo, hi] = (std === "ISO 4762" ? RANGE_4762 : RANGE_4017)[d];
  return LENGTHS.filter((l) => l >= lo && l <= hi);
}

/** Head of a screw: height above the bearing face and bearing diameter (torque). */
export function headOf(std: ScrewStandard, d: Size): { k: number; dw: number; outer: number } {
  if (std === "ISO 4762") {
    const [dk, k] = ISO_4762[d];
    return { k, dw: dk * 0.94, outer: dk };
  }
  const [s, k, dw] = ISO_4017[d];
  return { k, dw, outer: (2 * s) / Math.sqrt(3) };
}

/** Property classes: steel 8.8 / 10.9 / 12.9 (ISO 898-1), stainless steel A2-70 / A4-80 (ISO 3506-1). */
export const GRADES = ["8.8", "10.9", "12.9", "A2-70", "A4-80"] as const;
export type Grade = (typeof GRADES)[number];

/** Minimum yield strength Rp0.2 (MPa). */
export function yieldStrength(grade: Grade, d: number): number {
  switch (grade) {
    case "8.8":
      return d <= 16 ? 640 : 660;
    case "10.9":
      return 940;
    case "12.9":
      return 1100;
    case "A2-70":
      return 450;
    case "A4-80":
      return 600;
  }
}

/** Class of the matching nut, hardness / material of the washer. */
export const NUT_GRADE: Record<Grade, string> = { "8.8": "8", "10.9": "10", "12.9": "12", "A2-70": "A2-70", "A4-80": "A4-80" };
export const WASHER_GRADE: Record<Grade, string> = { "8.8": "200 HV", "10.9": "300 HV", "12.9": "300 HV", "A2-70": "A2", "A4-80": "A4" };
export const isStainless = (g: Grade): boolean => g.startsWith("A");
