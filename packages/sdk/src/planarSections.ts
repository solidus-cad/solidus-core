/**
 * Exact planar sections of a part (`KernelClient.query`, kind "planarSections", cad-core core/analysis/sections.hpp):
 * the solids cut by planes normal to an axis, the section curves sampled on the exact B-rep within a chord tolerance.
 * Used by the non-circular turning of the CAM module instead of the facets of the mesh.
 */

/** Request: planes normal to `axis` at the heights `levels` (mm along `axis` from `origin`), part frame. */
export interface PlanarSectionsRequest {
  kind: "planarSections";
  origin: [number, number, number];
  axis: [number, number, number];
  /** X axis of the plane frames (projected normal to `axis`); default: chosen by the kernel. */
  xDir?: [number, number, number];
  levels: number[];
  /** Largest chord deviation (mm), default 0.001. */
  deflection?: number;
  /** Solid body to cut (default: every solid of the part). */
  body?: string;
  /** Time budget (s), default 60: beyond, an error starting with "planarSections: too" / "planarSections: over". */
  seconds?: number;
  [key: string]: unknown;
}

/** Raw result: per level, number of loops, then per loop its number of points and the (x, y) of the points. */
export interface PlanarSectionsResult {
  count: number;
  data: number[];
  /** Chains of section edges that did not close (left out). */
  open: number;
  /** Kernel time (ms). */
  ms: number;
}

/**
 * Loops of each level, points (x, y) interleaved in the frame of the plane (origin + h·axis, xDir, axis × xDir). A
 * closed loop does not repeat its first point; orientation not significant. Throws on a malformed result.
 */
export function decodePlanarSections(r: PlanarSectionsResult): Float64Array[][] {
  const d = r.data;
  const out: Float64Array[][] = [];
  let i = 0;
  for (let l = 0; l < r.count; l++) {
    const n = d[i++];
    if (n === undefined || !(n >= 0)) throw new Error("planarSections: malformed result");
    const loops: Float64Array[] = [];
    for (let k = 0; k < n; k++) {
      const m = d[i++]!;
      if (!(m >= 0) || i + 2 * m > d.length) throw new Error("planarSections: malformed result");
      loops.push(Float64Array.from(d.slice(i, i + 2 * m)));
      i += 2 * m;
    }
    out.push(loops);
  }
  if (i !== d.length) throw new Error("planarSections: malformed result");
  return out;
}
