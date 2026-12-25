import { createStore, unwrap } from "solid-js/store";
import {
  DEFAULT_DXF_CLEANUP,
  decodeDxf,
  detectCadFormat,
  dxfToSketch,
  parseDxf,
  primitivesBounds,
  transformPrimitives,
  type DxfCleanupOptions,
  type DxfDrawing,
  type DxfImportReport,
} from "@solidus-cad/sketch";
import { t } from "../i18n.ts";
import { beginFeature, editingSketch, state } from "../store.ts";
import { message, setSession, setTool, sketchOp } from "./session.ts";

/**
 * DXF import into the sketch being edited: file picked, options panel (layers, unit and scale, position, cleanup),
 * then the curves are added in one step of the sketch history. DWG is a closed format: the user is asked to
 * convert the file to DXF (no permissive DWG reader is available).
 */

export type DxfAnchor = "origin" | "center" | "corner";

interface DxfState {
  open: boolean;
  name: string;
  drawing: DxfDrawing | null;
  /** Layers to import. */
  layers: string[];
  /** Millimetres per drawing unit (from $INSUNITS or chosen). */
  unit: number;
  /** Additional scale factor. */
  scale: number;
  /** Point of the drawing placed at `at`: its origin, the centre or the lower left corner of its extent. */
  anchor: DxfAnchor;
  /** Insertion point in the sketch (clicked in the view); the sketch origin by default. */
  at: { x: number; y: number };
  cleanup: DxfCleanupOptions;
}

export const [dxf, setDxf] = createStore<DxfState>({
  open: false,
  name: "",
  drawing: null,
  layers: [],
  unit: 1,
  scale: 1,
  anchor: "origin",
  at: { x: 0, y: 0 },
  cleanup: { ...DEFAULT_DXF_CLEANUP },
});

/** Reads a picked file: DXF opens the options panel; DWG and binary DXF give a message. */
export async function loadDxfFile(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fmt = detectCadFormat(bytes);
  if (fmt === "dwg" || (fmt !== "dxf" && file.name.toLowerCase().endsWith(".dwg"))) return message(t("dxf.dwg"));
  if (fmt === "binaryDxf") return message(t("dxf.binary"));
  let drawing: DxfDrawing;
  try {
    drawing = parseDxf(decodeDxf(bytes));
  } catch {
    return message(t("dxf.invalid"));
  }
  if (drawing.primitives.length === 0) return message(t("dxf.empty"));
  setTool("select");
  setDxf({
    open: true,
    name: file.name,
    drawing,
    layers: drawing.layers.filter((l) => !l.hidden).map((l) => l.name),
    unit: drawing.unitScale ?? 1,
    scale: 1,
    anchor: "origin",
    at: { x: 0, y: 0 },
  });
  if (!dxf.layers.length) setDxf("layers", drawing.layers.map((l) => l.name));
  message(t("dxf.clickHint"));
}

/** File picker (DXF or DWG), then the options panel. */
export function pickDxfFile(): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".dxf,.dwg";
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) void loadDxfFile(f);
  };
  input.click();
}

/** Command: import into the sketch being edited, otherwise into a new sketch (selected plane, otherwise XY). */
export function importDxfCommand(): void {
  if (!editingSketch()) {
    if (state.editing) return;
    beginFeature("sketch");
    if (!editingSketch()) return;
  }
  pickDxfFile();
}

export function closeDxf(): void {
  setDxf({ open: false, drawing: null });
}

/** Translation applied after scaling, so that the anchor lands on the insertion point. */
function offset(d: DxfDrawing, scale: number): { x: number; y: number } {
  let ref = { x: 0, y: 0 };
  if (dxf.anchor !== "origin") {
    const prims = unwrap(d).primitives.filter((p) => dxf.layers.includes(p.layer));
    const b = primitivesBounds(transformPrimitives(prims, scale, { x: 0, y: 0 }));
    if (b) ref = dxf.anchor === "center" ? { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 } : b.min;
  }
  return { x: dxf.at.x - ref.x, y: dxf.at.y - ref.y };
}

/** Result of the import with the current options (geometry, constraints, report). */
export function dxfResult(): ReturnType<typeof dxfToSketch> | null {
  const d = dxf.drawing;
  if (!d || !(dxf.unit > 0) || !(dxf.scale > 0)) return null;
  const scale = dxf.unit * dxf.scale;
  return dxfToSketch(unwrap(d), { ...dxf.cleanup, layers: [...dxf.layers], scale, offset: offset(d, scale) });
}

/** One-line summary of the report, for the status message. */
export function reportText(r: DxfImportReport): string {
  return t("dxf.done")
    .replace("{curves}", String(r.lines + r.arcs + r.circles + r.splines))
    .replace("{dup}", String(r.duplicates + r.overlaps))
    .replace("{tiny}", String(r.tiny))
    .replace("{weld}", String(r.welded))
    .replace("{col}", String(r.collinear))
    .replace("{open}", String(r.openEnds));
}

/** Adds the curves to the sketch (one undo step). */
export function applyDxf(): void {
  const res = dxfResult();
  if (!res || res.geometry.length === 0) return message(t("dxf.empty"));
  sketchOp((s) => {
    s.geometry.push(...res.geometry);
    s.constraints.push(...res.constraints);
  });
  closeDxf();
  setSession("selection", []);
  message(reportText(res.report));
}
