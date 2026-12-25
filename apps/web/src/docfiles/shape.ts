import { unwrap } from "solid-js/store";
import type { PartDocument, PlacedPart } from "@solidus-cad/sdk";
import { placedBrep } from "../store.ts";
import { asmLeaves, assemblyDoc, canonical, partDoc } from "../workspace.ts";

/**
 * Exact shape of the .vpart / .vasm files: `shape.brp` at the archive root, OCCT BRep (text, mm), as FreeCAD stores
 * its shapes. Not read back by Solidus (the feature tree is the source): written so that other programs (cadmpeg…)
 * read the geometry without recomputing it. A part: its bodies; an assembly: its parts placed (skeletons excluded),
 * in one compound. Absent when there is no geometry or when the kernel cannot export it.
 */
export const SHAPE_FILE = "shape.brp";

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Shape of each document, with the content it was computed from (canonical JSON of its placed parts). */
const shapes = new Map<string, { key: string; brep: Uint8Array }>();

const copy = (d: PartDocument): PartDocument => JSON.parse(JSON.stringify(unwrap(d))) as PartDocument;

/** Parts that make the shape of document `id`, placed. */
function placedOf(id: string, kind: "part" | "assembly"): PlacedPart[] {
  if (kind === "part") {
    const d = partDoc(id);
    return d ? [{ key: id, doc: copy(d), matrix: IDENTITY }] : [];
  }
  const a = assemblyDoc(id);
  if (!a) return [];
  return asmLeaves(a).flatMap((l) => {
    const d = l.skeleton ? undefined : partDoc(l.partId);
    return d ? [{ key: l.key, doc: copy(d), matrix: [...l.matrix] }] : [];
  });
}

/** Keeps the shape of a part just read from its file: written again as long as the part stays as read. */
export function readShape(files: Record<string, Uint8Array>, id: string): void {
  const brep = files[SHAPE_FILE];
  if (brep?.length) shapes.set(id, { key: canonical(placedOf(id, "part")), brep });
}

/** Computes the shape of document `id` before it is written, unless the one known is still current. */
export async function prepareShape(id: string, kind: "part" | "assembly"): Promise<void> {
  const parts = placedOf(id, kind);
  const key = canonical(parts);
  if (shapes.get(id)?.key === key) return;
  shapes.delete(id);
  if (!parts.length) return;
  try {
    shapes.set(id, { key, brep: await placedBrep(parts) });
  } catch (e) {
    // No geometry (empty part, every feature in error) or kernel without export: the file goes without a shape.
    console.info(`${SHAPE_FILE} :`, (e as Error).message);
  }
}

/** Shape to write with document `id`: the one prepared, if the document has not changed since. */
export function shapeOf(id: string, kind: "part" | "assembly"): Uint8Array | undefined {
  const s = shapes.get(id);
  return s && s.key === canonical(placedOf(id, kind)) ? s.brep : undefined;
}
