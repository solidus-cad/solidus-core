import { strFromU8, strToU8, unzipSync } from "fflate";
import type { ImportedSource } from "@solidus-cad/sdk";

/**
 * SolidCraft designs (.sc, legacy .solidcraft): plain JSON, or a zip container (container.json, document.json,
 * blobs/<sha256>.<ext>). The document is tagged "format": "solidcraft/N" ("solvecraft/N" before 0.6); a feature
 * is one object, `type` tag and fields side by side (serde flatten, see crates/doc/src/document.rs upstream).
 *
 * Exchange is by geometry, through the STEP of an "import" feature: SolidCraft evaluates its parametric features
 * with its own kernel, and that result is not in the file (only a cache, which it may discard).
 */

const DESIGN_TAG = /^(solidcraft|solvecraft)\/\d+$/;
/** Features that make no geometry of their own: they are not counted as lost on import. */
const NO_GEOMETRY = new Set(["sketch", "construction_plane", "construction_axis", "construction_point"]);

export const isSolidcraftFile = (name: string): boolean => /\.(sc|solidcraft|solvecraft)$/i.test(name);

const isZip = (d: Uint8Array): boolean => d[0] === 0x50 && d[1] === 0x4b && d[2] === 0x03 && d[3] === 0x04;

export interface SolidcraftImport {
  name: string;
  /** Bodies imported into the design (STEP), in the order of the timeline. */
  sources: ImportedSource[];
  /** Parametric features (extrude, fillet…) whose result is not in the file: not imported. */
  parametric: number;
}

interface ScFeature {
  type?: string;
  name?: string;
  file?: string;
  step?: string;
  step_blob?: string;
  suppressed?: boolean;
}

export function readSolidcraft(data: Uint8Array, fileName: string): SolidcraftImport {
  let blobs: Record<string, Uint8Array> = {};
  let json: string;
  if (isZip(data)) {
    blobs = unzipSync(data);
    const doc = blobs["document.json"];
    if (!doc) throw new Error("document.json missing");
    json = strFromU8(doc);
  } else json = strFromU8(data);
  const doc = JSON.parse(json) as { format?: unknown; name?: unknown; features?: unknown };
  if (doc.format !== undefined && !(typeof doc.format === "string" && DESIGN_TAG.test(doc.format))) throw new Error("Not a SolidCraft design");
  if (!Array.isArray(doc.features)) throw new Error("Not a SolidCraft design");

  const sources: ImportedSource[] = [];
  let parametric = 0;
  for (const f of doc.features as ScFeature[]) {
    if (!f || typeof f !== "object" || f.suppressed) continue;
    if (f.type === "import") {
      const bytes = f.step ? strToU8(f.step) : f.step_blob ? blobs[f.step_blob] : undefined;
      // Empty STEP: B-rep records of a FreeCAD or Rhino file read by SolidCraft (records_blob), not readable here.
      if (bytes?.length) sources.push({ name: f.file || f.name || "import.step", format: "step", bytes });
      else parametric++;
    } else if (!NO_GEOMETRY.has(f.type ?? "")) parametric++;
  }
  const name = typeof doc.name === "string" && doc.name ? doc.name : fileName.replace(/\.[^.]+$/, "");
  return { name, sources, parametric };
}

/**
 * Format number written: 22 (Import `skip` field). The only later step that touches imports (v35) marks those
 * inside a component, and this design has none: any SolidCraft release since format 22 opens it, the current
 * one upgrades it as it opens.
 */
const WRITTEN_FORMAT = "solidcraft/22";

/** SolidCraft design (plain JSON) holding the part as one imported STEP body. */
export function writeSolidcraft(name: string, step: Uint8Array): Uint8Array {
  const doc = {
    format: WRITTEN_FORMAT,
    name,
    units: "mm",
    params: [],
    features: [{ id: 1, name, type: "import", file: `${name}.step`, step: strFromU8(step) }],
    next_id: 2,
  };
  return strToU8(JSON.stringify(doc));
}
