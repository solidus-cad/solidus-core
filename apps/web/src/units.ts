import { createSignal } from "solid-js";
import { evaluate, isConstantExpr, isPlainNumber, splitUnitNumber } from "@solidus-cad/sdk";

/**
 * Display unit for lengths (user preference, every document). Models, documents and exports stay in mm:
 * in inches, a typed value is stored with its suffix (`"2 in"`, evaluated in mm by the SDK evaluator),
 * and displayed values are converted.
 */
export type LengthUnit = "mm" | "in";

const KEY = "cad.units";
const FKEY = "cad.units.frac";
export const MM_PER_INCH = 25.4;

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
};

/** No choice yet: inches where the system language is US English (Liberia, Myanmar), mm elsewhere; never under automation. */
const systemUnit = (): LengthUnit => (!navigator.webdriver && /^(en-US|en-LR|my)\b/i.test(navigator.language) ? "in" : "mm");
const stored = read(KEY);
const [lengthUnit, setUnitSignal] = createSignal<LengthUnit>(stored === "in" || stored === "mm" ? stored : systemUnit());
const [inchFractions, setFracSignal] = createSignal(read(FKEY) === "1");
export { inchFractions, lengthUnit };

export function setLengthUnit(u: LengthUnit): void {
  setUnitSignal(u);
  write(KEY, u);
}
export const toggleLengthUnit = () => setLengthUnit(lengthUnit() === "mm" ? "in" : "mm");
export function setInchFractions(on: boolean): void {
  setFracSignal(on);
  write(FKEY, on ? "1" : "0");
}

export const isInch = () => lengthUnit() === "in";

/**
 * Drafting standard of new drawings (user preference, Settings › User): ISO or US (ASME Y14). Until chosen,
 * it follows the length unit (inches → ASME). An existing drawing changes standard in its own panel.
 */
export type DraftingStandard = "ISO" | "ASME";
const SKEY = "cad.drawing.standard";
const storedStd = read(SKEY);
const [draftingChoice, setStdSignal] = createSignal<DraftingStandard | null>(storedStd === "ASME" || storedStd === "ISO" ? storedStd : null);
export const draftingStandard = (): DraftingStandard => draftingChoice() ?? (isInch() ? "ASME" : "ISO");
export function setDraftingStandard(s: DraftingStandard): void {
  setStdSignal(s);
  write(SKEY, s);
}
/** Label of the length unit: "mm" or "in". */
export const unitLabel = () => lengthUnit();
/** Replaces "(mm)" in a label with the current unit. */
export const withUnit = (label: string) => label.replace("(mm)", `(${unitLabel()})`);

/** mm → current unit. */
export const toUnit = (mm: number) => (isInch() ? mm / MM_PER_INCH : mm);
/** current unit → mm. */
export const fromUnit = (v: number) => (isInch() ? v * MM_PER_INCH : v);
/** Default decimals of the current unit (2 in mm, 3 in inches). */
export const lenDigits = () => (isInch() ? 3 : 2);
/** Arrow step of a length field, in the current unit. */
export const lenStep = () => (isInch() ? 0.1 : 1);

const roundTo = (v: number, digits: number) => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Fraction of an inch to the 1/64 (`1 1/4`), or null if `inches` does not fall on a 1/64. */
export function inchFraction(inches: number): string | null {
  const k = Math.round(inches * 64);
  if (Math.abs(inches * 64 - k) > 64e-4) return null;
  const sign = k < 0 ? "-" : "";
  const a = Math.abs(k);
  const whole = Math.floor(a / 64);
  const num = a % 64;
  if (num === 0) return `${sign}${whole}`;
  const g = gcd(num, 64);
  const frac = `${num / g}/${64 / g}`;
  return whole ? `${sign}${whole} ${frac}` : `${sign}${frac}`;
}

export interface LenFormat {
  /** Decimals (default: lenDigits()). */
  digits?: number;
  /** Appends the unit (" mm", " in", or `"` after a fraction). */
  unit?: boolean;
  /** Keeps trailing zeros (drawings). */
  fixed?: boolean;
  /** Number formatting of the browser language (decimal comma…). */
  locale?: boolean;
  /** Allows inch fractions (default: the preference). */
  fractions?: boolean;
}

/** Formats a length given in mm in the current unit. */
export function fmtLen(mm: number, o: LenFormat = {}): string {
  const inch = isInch();
  const v = toUnit(mm);
  if (inch && (o.fractions ?? inchFractions())) {
    const f = inchFraction(v);
    if (f !== null) return o.unit ? `${f}"` : f;
  }
  const digits = o.digits ?? lenDigits();
  const r = roundTo(v, digits);
  const s = o.locale
    ? r.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: o.fixed ? digits : 0 })
    : o.fixed
      ? r.toFixed(digits)
      : String(r);
  return o.unit ? `${s} ${lengthUnit()}` : s;
}

/** Area (mm²) in cm² or in². */
export function fmtArea(mm2: number, digits = 2): string {
  const v = isInch() ? mm2 / MM_PER_INCH ** 2 : mm2 / 100;
  return `${v.toLocaleString(undefined, { maximumFractionDigits: digits })} ${isInch() ? "in²" : "cm²"}`;
}

/** Volume (mm³) in cm³ or in³; `minDigits`: decimals always shown. */
export function fmtVol(mm3: number, digits = 2, minDigits = 0): string {
  const v = isInch() ? mm3 / MM_PER_INCH ** 3 : mm3 / 1000;
  return `${v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: minDigits })} ${isInch() ? "in³" : "cm³"}`;
}

/**
 * Display units of masses and inertias (user preference, cycled by a click on the unit wherever it is shown: status bar,
 * material panel, Measure panel). Values are always computed in kg and kg·mm².
 */
function unitChoice<U extends string>(key: string, all: readonly U[]) {
  const stored = read(key);
  const [get, set] = createSignal<U | null>((all as readonly string[]).includes(stored ?? "") ? (stored as U) : null);
  const choose = (u: U) => {
    set(() => u);
    write(key, u);
  };
  return [get, choose] as const;
}
const nextOf = <U,>(list: readonly U[], current: U) => list[(list.indexOf(current) + 1) % list.length]!;

export type MassUnit = "kg" | "g" | "mg";
const MASS_UNITS = ["kg", "g", "mg"] as const;
const MASS_FACTOR: Record<MassUnit, number> = { kg: 1, g: 1e3, mg: 1e6 };
const MASS_DIGITS: Record<MassUnit, number> = { kg: 3, g: 2, mg: 1 };
const [massChoice, chooseMass] = unitChoice<MassUnit>("cad.units.mass", MASS_UNITS);
export const massUnit = (): MassUnit => massChoice() ?? "kg";
export const cycleMassUnit = () => chooseMass(nextOf(MASS_UNITS, massUnit()));
/** kg → current mass unit. */
export const massValue = (kg: number) => kg * MASS_FACTOR[massUnit()];
/** Default decimals of the current mass unit (3 in kg, 2 in g, 1 in mg). */
export const massDigits = () => MASS_DIGITS[massUnit()];
/** Mass (kg) in the current unit, with its unit. */
export function fmtMass(kg: number, digits = massDigits(), minDigits = 0): string {
  return `${massValue(kg).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: Math.min(minDigits, digits) })} ${massUnit()}`;
}

export type InertiaUnit = "kg·mm²" | "kg·cm²" | "kg·m²" | "kg·in²";
const INERTIA_UNITS = ["kg·mm²", "kg·cm²", "kg·m²", "kg·in²"] as const;
const INERTIA_FACTOR: Record<InertiaUnit, number> = { "kg·mm²": 1, "kg·cm²": 1e-2, "kg·m²": 1e-6, "kg·in²": 1 / MM_PER_INCH ** 2 };
const [inertiaChoice, chooseInertia] = unitChoice<InertiaUnit>("cad.units.inertia", INERTIA_UNITS);
/** Inertia units offered: kg·in² only in inches (and first). */
const inertiaUnits = (): InertiaUnit[] => (isInch() ? ["kg·in²", "kg·mm²", "kg·cm²", "kg·m²"] : ["kg·mm²", "kg·cm²", "kg·m²"]);
export const inertiaUnit = (): InertiaUnit => {
  const c = inertiaChoice();
  return c && inertiaUnits().includes(c) ? c : inertiaUnits()[0]!;
};
export const cycleInertiaUnit = () => chooseInertia(nextOf(inertiaUnits(), inertiaUnit()));
/** kg·mm² → current inertia unit. */
export const inertiaValue = (kgmm2: number) => kgmm2 * INERTIA_FACTOR[inertiaUnit()];
/** Decimals giving about 4 significant digits on `largest` (in the display unit), at least 2. */
export const inertiaDigits = (largest: number) => (largest > 0 ? Math.min(10, Math.max(2, 3 - Math.floor(Math.log10(largest)))) : 2);
/** Inertia (kg·mm²) in the current unit, with its unit; decimals adapted to the value unless `digits` is given. */
export function fmtInertia(kgmm2: number, digits?: number): string {
  const v = inertiaValue(kgmm2);
  return `${v.toLocaleString(undefined, { maximumFractionDigits: digits ?? inertiaDigits(Math.abs(v)) })} ${inertiaUnit()}`;
}

const num = (s: string) => Number(s.trim().replace(",", "."));
const clean = (v: number) => String(roundTo(v, 6));

/**
 * Text shown in a length field for a stored expression: a bare number (mm) is converted to the current unit,
 * `"2 in"` is shown `2` in inches; any other expression is shown as is.
 */
export function decodeLen(expr: string): string {
  if (!isInch()) return expr;
  if (isPlainNumber(expr)) return clean(num(expr) / MM_PER_INCH);
  const u = splitUnitNumber(expr);
  if (u?.unit === "in") return clean(u.value);
  return expr;
}

const FRACTION_ONLY = /^\s*(\d+\s+)?\d+\s*\/\s*\d+\s*$/;

/**
 * Expression stored for a typed length: in inches, a bare number becomes `"n in"`, a fraction `"1 1/4 in"`
 * and a constant expression `"(1/2 + 1) in"`; an expression with a unit or a parameter is stored as is (mm).
 */
export function encodeLen(text: string): string {
  const t = text.trim();
  if (isPlainNumber(t)) {
    const v = clean(num(t));
    return isInch() ? `${v} in` : v;
  }
  if (!isInch() || t === "" || /mm|cm|in|ft|"|\dm\b|\d\s+m\b/.test(t)) return t;
  if (FRACTION_ONLY.test(t)) return `${t.replace(/\s*\/\s*/, "/")} in`;
  if (isConstantExpr(t)) return `(${t}) in`;
  return t;
}

/** Expression of a measured length (mm) rounded in the current unit, for a new dimension. */
export function lenExpr(mm: number): string {
  return isInch() ? `${roundTo(mm / MM_PER_INCH, 3)} in` : String(roundTo(mm, 3));
}

/** Evaluator for the arrows of a length field: value in the current unit. */
export const lenEvaluator =
  (scope: () => ReadonlyMap<string, number>) =>
  (expr: string): { value?: number; error?: string } => {
    try {
      return { value: toUnit(evaluate(encodeLen(expr), scope())) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  };
