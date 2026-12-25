import { CLEARANCE, GRADES, headOf, PITCH, SIZES, yieldStrength, type Grade, type ScrewStandard, type Size } from "./standards.ts";

/**
 * Tightening torque and preload, simplified VDI 2230 (published formulas), for a torque-controlled tightening that
 * uses `utilization` (ν, default 90 %) of the yield strength under the combined tension + torsion stress:
 *
 *   d2 = d − 0.6495·P,  d3 = d − 1.2269·P,  dS = (d2 + d3) / 2,  AS = π·dS² / 4
 *   FM = ν·Rp0.2·AS / √(1 + 3·[ 3/2 · d2/dS · (P / (π·d2) + 1.155·μG) ]²)
 *   MA = FM · (0.16·P + 0.58·d2·μG + μK·DKm / 2),  DKm = (dw + dh) / 2
 *
 * μG: friction in the thread, μK: under the head (both 0.12 by default: lightly oiled steel), dw: bearing diameter
 * of the head, dh: clearance hole (ISO 273 medium series).
 */

export interface TorqueInput {
  d: Size;
  grade: Grade;
  /** Friction coefficient in the thread (and under the head when `muK` is absent). */
  mu: number;
  muK?: number;
  head?: ScrewStandard;
  utilization?: number;
}

export interface TorqueResult {
  /** Stress area (mm²). */
  stressArea: number;
  /** Assembly preload (N). */
  preload: number;
  /** Tightening torque (N·m). */
  torque: number;
}

export function tightening({ d, grade, mu, muK = mu, head = "ISO 4017", utilization = 0.9 }: TorqueInput): TorqueResult {
  if (!(mu > 0 && mu < 1) || !(muK > 0 && muK < 1)) throw new Error("friction coefficient between 0 and 1");
  const P = PITCH[d];
  const d2 = d - 0.649519 * P;
  const d3 = d - 1.226869 * P;
  const ds = (d2 + d3) / 2;
  const As = (Math.PI * ds * ds) / 4;
  const k = 1.5 * (d2 / ds) * (P / (Math.PI * d2) + 1.155 * mu);
  const preload = (utilization * yieldStrength(grade, d) * As) / Math.sqrt(1 + 3 * k * k);
  const dKm = (headOf(head, d).dw + CLEARANCE[d][1]) / 2;
  const torque = (preload * (0.16 * P + 0.58 * d2 * mu + (muK * dKm) / 2)) / 1000;
  return { stressArea: As, preload, torque };
}

/** Table of torques (N·m) and preloads (kN): one row per size, one column per class. */
export function torqueTable(mu: number, head: ScrewStandard = "ISO 4017"): { d: Size; cells: { grade: Grade; torque: number; preload: number }[] }[] {
  return SIZES.map((d) => ({
    d,
    cells: GRADES.map((grade) => {
      const r = tightening({ d, grade, mu, head });
      return { grade, torque: r.torque, preload: r.preload / 1000 };
    }),
  }));
}
