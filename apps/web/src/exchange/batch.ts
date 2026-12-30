import { unwrap } from "solid-js/store";
import { strToU8, zipSync, type Zippable } from "fflate";
import type { PartDocument, PlacedPart } from "@solidus-cad/sdk";
import { computeFlatPattern, exportPlaced } from "../store.ts";
import { asmLeaves, assemblyContents, assemblyDoc, partDoc, ws } from "../workspace.ts";
import { directRefs, nameOf } from "../docfiles/documents.ts";
import { safeFileName } from "../docfiles/path.ts";
import { hasModuleAction, runModuleAction } from "../host.ts";
import { flatDxf } from "../sheetmetal/flat.ts";

/**
 * Batch export of an assembly (or of a part), File › Export › Batch export: in one zip,
 * - STEP/: the whole assembly, and each part alone in its own coordinate system;
 * - DXF/: the flat pattern of each sheet metal part (same DXF as the flat pattern dialog);
 * - PDF/: each open drawing of the document or of one of its parts (module action `drawing.pdfOf` of the
 *   drawing module; without it, no PDF).
 * Documents are exported in their current state, unsaved changes included; nothing is changed in the session.
 * An item that fails does not stop the others: it is reported at the end.
 */

export type BatchKind = "step" | "dxf" | "pdf";

export interface BatchItem {
  /** Unique key of the item in the list. */
  key: string;
  kind: BatchKind;
  /** Part, assembly or drawing exported. */
  docId: string;
  label: string;
  /** Number of occurrences of the part in the assembly (STEP and DXF of a part). */
  count?: number;
  /** STEP of the whole assembly, parts placed. */
  whole?: boolean;
}

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(unwrap(v))) as T;

/** Sheet metal part: an active sheet base (or a solid turned into a sheet), before the rollback bar. */
export function isSheetMetal(doc: PartDocument): boolean {
  return doc.features.some((f, i) => i < doc.rollback && (f.type === "sheetBase" || f.type === "sheetFromSolid") && !f.suppressed);
}

export const canExportDrawings = (): boolean => hasModuleAction("drawing.pdfOf");

/** Open drawings that use the document or one of its parts and sub-assemblies. */
export function drawingsOf(rootId: string): string[] {
  const related = new Set(assemblyDoc(rootId) ? assemblyContents(rootId) : [rootId]);
  return ws.entries.filter((e) => e.kind === "drawing" && directRefs(e.id).some((r) => related.has(r.id))).map((e) => e.id);
}

/** Exportable items of the document, in the order of the dialog: STEP, DXF, PDF. */
export function batchItems(rootId: string): BatchItem[] {
  const items: BatchItem[] = [];
  const asm = assemblyDoc(rootId);
  const counts = new Map<string, number>();
  if (asm) {
    for (const l of asmLeaves(asm)) if (!l.skeleton) counts.set(l.partId, (counts.get(l.partId) ?? 0) + 1);
    items.push({ key: `step:${rootId}`, kind: "step", docId: rootId, label: nameOf(rootId), whole: true });
  } else if (partDoc(rootId)) counts.set(rootId, 1);
  const parts = [...counts.keys()]
    .filter((id) => partDoc(id))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  for (const id of parts) items.push({ key: `step:${id}`, kind: "step", docId: id, label: nameOf(id), count: counts.get(id) });
  for (const id of parts) if (isSheetMetal(partDoc(id)!)) items.push({ key: `dxf:${id}`, kind: "dxf", docId: id, label: nameOf(id), count: counts.get(id) });
  if (canExportDrawings()) for (const id of drawingsOf(rootId)) items.push({ key: `pdf:${id}`, kind: "pdf", docId: id, label: nameOf(id) });
  return items;
}

const FOLDERS: Record<BatchKind, string> = { step: "STEP", dxf: "DXF", pdf: "PDF" };
const EXTS: Record<BatchKind, string> = { step: ".step", dxf: ".dxf", pdf: ".pdf" };

function drawingPdf(id: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    runModuleAction("drawing.pdfOf", id, (pdf: Uint8Array | null, error?: string) => (pdf ? resolve(pdf) : reject(new Error(error ?? "PDF")))),
  );
}

async function exportItem(rootId: string, item: BatchItem): Promise<Uint8Array> {
  if (item.kind === "pdf") return drawingPdf(item.docId);
  if (item.kind === "step" && item.whole) {
    const placed: PlacedPart[] = asmLeaves(assemblyDoc(rootId)!)
      .filter((l) => !l.skeleton)
      .flatMap((l) => {
        const d = partDoc(l.partId);
        return d ? [{ key: l.key, doc: clone(d), matrix: [...l.matrix] }] : [];
      });
    return exportPlaced("step", placed, item.label);
  }
  const doc = partDoc(item.docId);
  if (!doc) throw new Error(item.label);
  if (item.kind === "step") return exportPlaced("step", [{ key: item.docId, doc: clone(doc), matrix: I }], item.label);
  return strToU8(flatDxf(await computeFlatPattern(clone(doc)), item.label));
}

export interface BatchResult {
  /** Zip to write; null if nothing could be exported. */
  zip: Uint8Array | null;
  written: number;
  failed: { item: BatchItem; message: string }[];
}

/** Exports the chosen items one after the other (`progress(done, total)` after each one) into a zip. */
export async function runBatch(rootId: string, items: BatchItem[], progress: (done: number, total: number) => void = () => {}): Promise<BatchResult> {
  const files: Zippable = {};
  const taken = new Set<string>();
  const failed: BatchResult["failed"] = [];
  let done = 0;
  for (const item of items) {
    try {
      const data = await exportItem(rootId, item);
      // Windows extraction is case-insensitive: two names must differ by more than case.
      const stem = `${FOLDERS[item.kind]}/${safeFileName(item.label)}`;
      let path = stem + EXTS[item.kind];
      for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${stem} (${n})${EXTS[item.kind]}`;
      taken.add(path.toLowerCase());
      // PDF are already compressed.
      files[path] = item.kind === "pdf" ? [data, { level: 0 }] : data;
    } catch (e) {
      failed.push({ item, message: (e as Error).message || String(e) });
    }
    progress(++done, items.length);
  }
  const written = Object.keys(files).length;
  return { zip: written ? zipSync(files) : null, written, failed };
}
