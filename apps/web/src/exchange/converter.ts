import { invokeDesktop, isDesktop } from "../desktop.ts";

/**
 * External converter brought by the user (cadmpeg), run by the desktop app (apps/desktop/src-tauri/src/convert.rs):
 * it reads the formats of closed kernels and a few open ones the kernel does not, into STEP, and writes STEP to
 * Rhino and OpenUSD. Solidus does not ship it: without it, the import explains how to get a STEP out of the
 * original application.
 */

/**
 * Formats read through the converter when it does not list its own (`cadmpeg formats`), by extension: the
 * application that writes them. With a converter that lists them, every format it reads is offered.
 */
export const CONVERTER_INPUTS: Record<string, string> = {
  f3d: "Fusion",
  f3z: "Fusion",
  sldprt: "SolidWorks",
  sldasm: "SolidWorks",
  ipt: "Inventor",
  iam: "Inventor",
  catpart: "CATIA",
  prt: "Creo / NX",
  pvz: "Creo View",
  sat: "ACIS",
  sab: "ACIS",
  smt: "ShapeManager",
  smb: "ShapeManager",
  // Parasolid transmit files, text and binary (cadmpeg "xt" reader).
  x_t: "Parasolid",
  x_b: "Parasolid",
  "3dm": "Rhino",
  usd: "OpenUSD",
  usda: "OpenUSD",
  usdc: "OpenUSD",
  usdz: "OpenUSD",
};

/** Application name of each cadmpeg format id. */
const APP_OF_FORMAT: Record<string, string> = {
  f3d: "Fusion",
  sldprt: "SolidWorks",
  inventor: "Inventor",
  catia: "CATIA",
  creo: "Creo",
  nx: "NX",
  pvz: "Creo View",
  sat: "ACIS",
  xt: "Parasolid",
  rhino: "Rhino",
  usd: "OpenUSD",
  fcstd: "FreeCAD",
  step: "STEP",
  iges: "IGES",
  cadir: "CADIR",
  solidedge: "Solid Edge",
};

/** Read by Solidus itself (kernel, FreeCAD and SolidCraft readers): never sent to the converter. */
const NATIVE = new Set(["step", "stp", "igs", "iges", "fcstd", "sc", "solidcraft", "solvecraft"]);

export interface ConverterFormat {
  id: string;
  read: boolean;
  write: boolean;
  extensions: string[];
}

/**
 * Extensions read through the reader of another format (the desktop app names it, see VIA_FORMAT of convert.rs):
 * SolidWorks assemblies, read by the SolidWorks reader of cadmpeg, which lists only `.sldprt`.
 */
const VIA_FORMAT: Record<string, string> = { sldasm: "sldprt" };

/**
 * Assemblies read through the converter: their product structure (CADIR), whose components are files of their own
 * that the converter does not open. Solidus converts each component given with the assembly and places it
 * (exchange/assembly.ts).
 */
export const CONVERTER_ASSEMBLIES = new Set(["sldasm"]);

/**
 * Extensions read through the converter, with the application of each: those of the installed converter
 * (several formats can share one, e.g. "prt": Creo and NX), else the built-in list.
 */
export function converterInputs(formats: ConverterFormat[] | undefined): Record<string, string> {
  const listed = (formats ?? []).filter((f) => f.read);
  if (!listed.length) return CONVERTER_INPUTS;
  const out: Record<string, string> = {};
  for (const f of listed) {
    const app = APP_OF_FORMAT[f.id] ?? f.id.toUpperCase();
    for (const e of f.extensions) {
      if (NATIVE.has(e)) continue;
      out[e] = out[e] && out[e] !== app ? `${out[e]} / ${app}` : app;
    }
  }
  for (const [ext, id] of Object.entries(VIA_FORMAT)) {
    if (!out[ext] && listed.some((f) => f.id === id)) out[ext] = APP_OF_FORMAT[id] ?? id.toUpperCase();
  }
  return out;
}

/** Formats written through the converter (from the STEP of the kernel): output extension. */
export const CONVERTER_OUTPUTS = { "3dm": "3dm", usd: "usda" } as const;

export interface ConverterInfo {
  path: string;
  version: string;
  formats: ConverterFormat[];
}

let info: Promise<ConverterInfo | null> | undefined;
/** Last answer, for the file picker (built synchronously, inside the click). */
let known: ConverterInfo | null = null;

/**
 * The converter the desktop app found (settings or PATH), null if none or in the browser. Asked once when found;
 * asked again while none is, so that a converter installed meanwhile is picked up without restarting.
 */
export function converterInfo(): Promise<ConverterInfo | null> {
  if (!isDesktop) return Promise.resolve(null);
  if (info && !known) info = undefined;
  info ??= invokeDesktop<ConverterInfo | null>("converter_info")
    .catch(() => null)
    .then((i) => (known = i));
  return info;
}
/** Last answer of converterInfo, without waiting (inside a click, before a file picker). */
export const converterKnown = (): ConverterInfo | null => known;

// Desktop: asked at startup, so that the first import already offers the converter's formats.
if (isDesktop) void converterInfo();

/** Extensions offered by the import: those of the converter found, else the built-in list (explained on import). */
export const importableThroughConverter = (): Record<string, string> => converterInputs(known?.formats);

/** Extension of a file read through the converter (the converter's list, or the built-in one), lowercase. */
export function converterExtension(name: string, inputs: Record<string, string> = importableThroughConverter()): string | undefined {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext && !NATIVE.has(ext) && Object.hasOwn(inputs, ext) ? ext : undefined;
}

/** What one run of the converter did (Outcome of convert.rs). */
export interface ConversionOutcome {
  /** The converted file was written (`data` holds it). */
  ok: boolean;
  /** Exit code (cadmpeg: 1 = write refused by its check, 2 = operational error); null if stopped. */
  code: number | null;
  timed_out: boolean;
  /** Command arguments, file names relative to the work folder. */
  args: string[];
  /** Converter output (end). */
  log: string;
  /** Machine-readable report (`--report`, JSON text), when written. */
  report: string | null;
  ms: number;
}

export interface Conversion extends ConversionOutcome {
  data: Uint8Array;
}

/** Response of converter_run: u32 LE length of the outcome, the outcome (JSON), then the file. */
export function parseConversion(raw: Uint8Array): Conversion {
  if (raw.length < 4) throw new Error("réponse du convertisseur tronquée");
  const n = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
  if (4 + n > raw.length) throw new Error("réponse du convertisseur tronquée");
  const meta = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + n))) as ConversionOutcome;
  return { ...meta, data: raw.subarray(4 + n) };
}

/**
 * Converts a file with the external converter: `from` and `to` are extensions (without the dot), `name` the file
 * name (kept in the work folder, the converter names it in its messages). `allowErrors`: written even when the
 * check of the converter finds errors. A failed conversion is an outcome (`ok: false`), not an exception.
 */
export async function convertFile(data: Uint8Array, from: string, to: string, opts: { name?: string; allowErrors?: boolean } = {}): Promise<Conversion> {
  const headers: Record<string, string> = { "x-from": from, "x-to": to };
  if (opts.name) headers["x-name"] = encodeURIComponent(opts.name);
  if (opts.allowErrors) headers["x-allow-errors"] = "1";
  const raw = await invokeDesktop<ArrayBuffer>("converter_run", data, { headers });
  return parseConversion(new Uint8Array(raw));
}

/** The converter refused to write because its check found errors: a retry with `allowErrors` can write it. */
export const refusedByCheck = (c: ConversionOutcome): boolean => !c.ok && c.code === 1 && !c.timed_out && !c.args.includes("--allow-errors");

/** The converter reported a lossy conversion (decode or export): the message says so. */
export const isLossy = (log: string): boolean => /\blossy\b|\bloss\b|unsupported|opaque|approximat/i.test(log);
