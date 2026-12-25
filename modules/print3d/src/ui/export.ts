import { createSignal } from "solid-js";
import { isDesktop, invokeDesktop } from "@app/desktop.ts";
import { saveBlob } from "@app/files.ts";
import { objectsTo3mf, readTriangles } from "@app/obj.ts";
import { exportShape, setMessage, state as app } from "@app/store.ts";
import { indexedTriangles } from "../engine/index.ts";
import { ptf } from "../texts.ts";
import { analysis, lattice, print } from "./session.ts";

/**
 * Export of the plate: a 3MF package in millimeters, one object (the part as the kernel exports it to STL, or the
 * lattice mesh) and one build item per copy, placed by the orientation, with the color of the part. On the desktop,
 * the same package can be opened directly in a slicer found on the computer (backend `slicer_open`).
 */

export async function plate3mf(): Promise<Uint8Array> {
  const lay = analysis.plate();
  if (!lay) throw new Error("no part");
  const lat = print.useLattice ? lattice() : null;
  const tris = lat ? indexedTriangles(lat.mesh.positions, lat.mesh.indices) : readTriangles(await exportShape("stl"));
  return objectsTo3mf([{ name: app.doc.name, tris, placements: lay.matrices, color: app.doc.appearance?.color }]);
}

export async function export3mf(): Promise<void> {
  try {
    await saveBlob(await plate3mf(), `${app.doc.name}.3mf`, "model/3mf", ".3mf");
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage((e as Error).message);
  }
}

export interface Slicer {
  id: string;
  label: string;
}

const [slicers, setSlicers] = createSignal<Slicer[] | null>(null);
export { slicers };

/** Slicers installed (desktop only; asked once per session). */
export function loadSlicers(): void {
  if (!isDesktop || slicers()) return;
  invokeDesktop<Slicer[]>("slicer_list").then(setSlicers, () => setSlicers([]));
}

export async function openInSlicer(s: Slicer): Promise<void> {
  try {
    const data = await plate3mf();
    await invokeDesktop<string>("slicer_open", data, { headers: { "x-slicer": s.id, "x-name": app.doc.name } });
    setMessage(ptf("opened", { name: s.label }));
  } catch (e) {
    setMessage(e instanceof Error ? e.message : String(e));
  }
}
