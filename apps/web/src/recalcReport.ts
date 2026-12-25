import type { FeatureErrorDetails, FeatureStatus, PartDocument } from "@solidus-cad/sdk";

/**
 * Recompute report: the features in error with their cause (code and details sent by the kernel, core/CONCEPTION.md
 * « Recompute report »), the lost reference, and the corrections that can be applied in one click. Pure: no store, no
 * texts (the panel, components/RecalcReport.tsx, translates the codes and runs the corrections).
 */

/** Correction offered for a feature in error. */
export type ReportFix =
  /** Opens the feature with the lost reference removed, picking on its group: the user clicks the replacement. */
  | { kind: "reselect"; featureId: string; refKind: "edge" | "face" | "vertex"; index?: number; group?: string }
  /** Sets a parameter to a smaller value (fillet radius, chamfer distance). */
  | { kind: "reduce"; featureId: string; param: string; value: string }
  /** Opens the sketch of the feature (open contour). */
  | { kind: "editSketch"; sketchId: string }
  /** Upstream feature in error, cause of this one: selects it. */
  | { kind: "goTo"; featureId: string }
  /** Opens the feature (parameter to correct). */
  | { kind: "edit"; featureId: string; param?: string }
  | { kind: "suppress"; featureId: string }
  | { kind: "delete"; featureId: string }
  /** Moves the rollback bar just before the feature (index in the tree). */
  | { kind: "rollback"; featureId: string; index: number };

export interface ReportEntry {
  featureId: string;
  name: string;
  type: string;
  /** Code of the cause ("failed" when the kernel gives none). */
  code: string;
  /** Message of the kernel (French at the source, translated by the panel). */
  error: string;
  details: FeatureErrorDetails;
  /** Upstream feature in error this failure comes from (missing sketch, repeated feature…). */
  causeId?: string;
  fixes: ReportFix[];
}

export type ReportWarning =
  /** Global parameter whose expression does not evaluate. */
  | { kind: "parameter"; name: string; message: string }
  /** Features after the rollback bar: not computed. */
  | { kind: "rollback"; count: number }
  /** Suppressed features (not computed). */
  | { kind: "suppressed"; count: number };

export interface RecalcReport {
  entries: ReportEntry[];
  warnings: ReportWarning[];
}

/** Parameter shrunk by « reduce »: fillet radius, chamfer distance. */
const REDUCIBLE: Record<string, string> = { fillet: "radius", chamfer: "distance" };

/**
 * Half of a plain value (`5`, `2.5 mm`, `0.2in`), its unit kept; null for an expression (parameter, formula): the
 * user then edits the feature.
 */
export function halve(expr: string | undefined): string | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m|in|")?\s*$/.exec(expr ?? "");
  if (!m) return null;
  const v = Number(m[1]!.replace(",", ".")) / 2;
  if (!(v > 0)) return null;
  const r = Math.round(v * 1000) / 1000;
  return m[2] ? `${r} ${m[2]}`.replace(' "', '"') : String(r);
}

/** Sketch used by the feature: the value of its first parameter naming a sketch of the document. */
function sketchOf(doc: PartDocument, featureId: string): string | undefined {
  const f = doc.features.find((x) => x.id === featureId);
  if (!f) return undefined;
  if (f.type === "sketch") return f.id;
  const sketches = new Set(doc.features.filter((x) => x.type === "sketch").map((x) => x.id));
  for (const v of Object.values(f.params)) for (const id of String(v).split(",")) if (sketches.has(id.trim())) return id.trim();
  return undefined;
}

/**
 * Report of a recompute: one entry per feature in error (tree order), with its corrections, and the warnings (parameters
 * in error, features not computed).
 */
export function buildRecalcReport(doc: PartDocument, statuses: readonly FeatureStatus[], parameterErrors: Record<string, string> = {}): RecalcReport {
  const failed = new Map<string, Extract<FeatureStatus, { ok: false }>>();
  for (const s of statuses) if (!s.ok) failed.set(s.id, s);
  const entries: ReportEntry[] = [];
  doc.features.forEach((f, index) => {
    const s = failed.get(f.id);
    if (!s || index >= doc.rollback || f.suppressed) return;
    const code = s.code ?? "failed";
    const details = s.details ?? {};
    const fixes: ReportFix[] = [];
    // Upstream cause: the sketch or the feature named in the details, itself in error (or gone).
    const upstream = details.sketch ?? details.feature;
    const causeId = upstream && (failed.has(upstream) || !doc.features.some((x) => x.id === upstream)) ? upstream : undefined;
    if (causeId && doc.features.some((x) => x.id === causeId)) fixes.push({ kind: "goTo", featureId: causeId });
    switch (code) {
      case "referenceLost":
        fixes.push({
          kind: "reselect",
          featureId: f.id,
          refKind: details.kind ?? "edge",
          ...(details.index !== undefined ? { index: details.index } : {}),
          ...(details.group ? { group: details.group } : {}),
        });
        break;
      case "upToFaceNotFound":
        fixes.push({ kind: "reselect", featureId: f.id, refKind: "face" });
        break;
      case "upToVertexNotFound":
        fixes.push({ kind: "reselect", featureId: f.id, refKind: "vertex" });
        break;
      case "filletFailed":
      case "chamferFailed": {
        const param = REDUCIBLE[f.type];
        const value = param ? halve(f.params[param]) : null;
        if (param && value) fixes.push({ kind: "reduce", featureId: f.id, param, value });
        else fixes.push({ kind: "edit", featureId: f.id, ...(param ? { param } : {}) });
        break;
      }
      case "sketchNotClosed": {
        const sk = sketchOf(doc, f.id);
        if (sk) fixes.push({ kind: "editSketch", sketchId: sk });
        break;
      }
      case "sketchMissing":
      case "featureMissing":
      case "planeMissing":
        if (!causeId) fixes.push({ kind: "edit", featureId: f.id, ...(details.param ? { param: details.param } : {}) });
        break;
      default:
        fixes.push({ kind: "edit", featureId: f.id, ...(details.param ? { param: details.param } : {}) });
    }
    fixes.push({ kind: "suppress", featureId: f.id }, { kind: "rollback", featureId: f.id, index }, { kind: "delete", featureId: f.id });
    entries.push({ featureId: f.id, name: f.name, type: f.type, code, error: s.error, details, ...(causeId ? { causeId } : {}), fixes });
  });
  const warnings: ReportWarning[] = Object.entries(parameterErrors).map(([name, message]) => ({ kind: "parameter", name, message }));
  const after = doc.features.length - doc.rollback;
  if (after > 0) warnings.push({ kind: "rollback", count: after });
  const suppressed = doc.features.filter((f, i) => i < doc.rollback && f.suppressed).length;
  if (suppressed > 0) warnings.push({ kind: "suppressed", count: suppressed });
  return { entries, warnings };
}

/**
 * Topological name made readable: the feature identifiers it contains (`f3/top`) replaced by the names of the
 * features (`Boîte1/top`).
 */
export function readableRefName(name: string, doc: PartDocument): string {
  const names = new Map(doc.features.map((f) => [f.id, f.name]));
  return name.replace(/([A-Za-z0-9_#-]+)\//g, (all, id: string) => (names.has(id) ? `${names.get(id)}/` : all));
}
