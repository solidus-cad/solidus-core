import { createEffect, createRoot, on, onCleanup, untrack } from "solid-js";
import { state as app } from "@app/store.ts";
import { Bvh, placed, plateLines, Side, transpose, triCount, type M3, type V3 } from "../engine/index.ts";
import { analysis, lattice, layFaceOf, print, printOn, setViewer, type View } from "./session.ts";

/**
 * Display of the 3D printing tool: the part is hidden (body hider of the extension) and drawn again here as it stands
 * on the plate, each copy in place, its triangles colored by the analysis shown; the plate outline and grid under it.
 * Face picking ("Lay a face flat"): the click ray is brought back to the part coordinates of the first copy.
 */

const LAYER = "print3d";
const PLATE = 0x7a8696;

type RGB = [number, number, number];
const hex = (c: string): RGB => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c);
  const n = m ? parseInt(m[1]!, 16) : 0x8fa8c8;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
export const COLORS = { ok: [0.72, 0.75, 0.79] as RGB, overhang: [0.86, 0.25, 0.25] as RGB, bed: [0.18, 0.62, 0.36] as RGB, thin: [0.9, 0.45, 0.1] as RGB };
export const css = (c: RGB) => `rgb(${c.map((x) => Math.round(x * 255)).join(",")})`;

/** Colors per triangle of the part for the view shown. */
function triangleColors(n: number): RGB[] {
  const out: RGB[] = new Array(n);
  const part = hex(app.doc.appearance?.color ?? "#8fa8c8");
  if (print.view === "walls") {
    const w = analysis.walls();
    for (let k = 0; k < n; k++) out[k] = w && w.thickness[k]! < print.minWall ? COLORS.thin : part;
    return out;
  }
  const o = analysis.overhang();
  for (let k = 0; k < n; k++) out[k] = !o ? part : o.side[k] === Side.Overhang ? COLORS.overhang : o.side[k] === Side.Bed ? COLORS.bed : COLORS.ok;
  return out;
}

function surface(): { positions: Float32Array; indices: Uint32Array; colors: Float32Array } | null {
  const m = analysis.mesh(), lay = analysis.plate();
  if (!m || !lay) return null;
  const lat = print.view === "lattice" ? lattice() : null;
  const pos: number[] = [], col: number[] = [];
  if (lat) {
    const c = hex(app.doc.appearance?.color ?? "#8fa8c8");
    for (const t of lay.matrices) {
      const p = placed(lat.mesh, t);
      for (let i = 0; i < lat.mesh.indices.length; i++) {
        const v = lat.mesh.indices[i]! * 3;
        pos.push(p[v]!, p[v + 1]!, p[v + 2]!);
        col.push(...c);
      }
    }
  } else {
    const n = triCount(m);
    const colors = triangleColors(n);
    for (const t of lay.matrices) {
      const p = placed(m, t);
      for (let k = 0; k < n; k++)
        for (let c = 0; c < 3; c++) {
          const v = m.indices[k * 3 + c]! * 3;
          pos.push(p[v]!, p[v + 1]!, p[v + 2]!);
          col.push(...colors[k]!);
        }
    }
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from({ length: pos.length / 3 }, (_, i) => i), colors: Float32Array.from(col) };
}

/** Rotation and translation of the first copy (part → plate). */
function firstPlacement(): { r: M3; t: V3 } | null {
  const lay = analysis.plate();
  const t = lay?.matrices[0];
  if (!t) return null;
  return { r: [t[0]!, t[4]!, t[8]!, t[1]!, t[5]!, t[9]!, t[2]!, t[6]!, t[10]!], t: [t[12]!, t[13]!, t[14]!] };
}

export function bindPrint(v: View): () => void {
  setViewer(v);
  return createRoot((dispose) => {
    createEffect(() => {
      if (!printOn()) return v.setAnalysisLayer(LAYER, null);
      const s = surface();
      v.setAnalysisLayer(LAYER, { surface: s ?? undefined, lines: [{ positions: plateLines({ ...print.plate }), color: PLATE, onTop: false }] });
    });

    // Opening: the view looks at the plate (same direction and zoom), back where it was on closing.
    createEffect(
      on(printOn, (on) => {
        if (on) {
          const before = v.cameraState();
          const h = (analysis.plate()?.size[2] ?? 0) / 2;
          const d = [before.position[0] - before.target[0], before.position[1] - before.target[1], before.position[2] - before.target[2]];
          v.setCameraState({ ...before, target: [0, 0, h], position: [d[0]!, d[1]!, h + d[2]!] });
          onCleanup(() => v.setCameraState(before));
        }
      }),
    );

    // Face picking.
    createEffect(() => {
      if (!printOn() || !print.picking) return v.setAnalysisPicking(null);
      untrack(() =>
        v.setAnalysisPicking({
          click: (x, y) => {
            const m = analysis.mesh(), place = firstPlacement();
            if (!m || !place) return;
            const ray = v.rayAt(x, y);
            const inv = transpose(place.r);
            const back = (p: V3): V3 => [inv[0] * p[0] + inv[1] * p[1] + inv[2] * p[2], inv[3] * p[0] + inv[4] * p[1] + inv[5] * p[2], inv[6] * p[0] + inv[7] * p[1] + inv[8] * p[2]];
            const o = back([ray.origin[0] - place.t[0], ray.origin[1] - place.t[1], ray.origin[2] - place.t[2]]);
            const hit = (analysis.bvh() ?? new Bvh(m)).raycast(o, back(ray.dir));
            if (hit) layFaceOf(hit.tri);
          },
        }),
      );
    });
    onCleanup(() => {
      v.setAnalysisLayer(LAYER, null);
      v.setAnalysisPicking(null);
      setViewer(null);
    });
    return dispose;
  });
}
