import type { MeshPayload } from "@solidus-cad/sdk";
import { cylinderOfFace } from "./refpick.ts";

type V3 = [number, number, number];

/**
 * Helix of a cosmetic thread on a cylindrical face of the mesh (part coordinates): pitch `pitch`, over the whole face
 * or over `length` from its lower end along the axis (`reverse`: from the upper end). Drawn just off the surface, on
 * the air side (outside a shaft, inside a bore). Null if the face is not cylindrical.
 */
export function threadHelix(m: MeshPayload, face: number, pitch: number, length?: number, reverse = false): V3[] | null {
  const cyl = cylinderOfFace(m, face);
  if (!cyl || !(pitch > 0)) return null;
  const [px, py, pz] = cyl.p;
  const [dx, dy, dz] = cyl.d;
  const start = m.faceGroups[face * 3]!;
  const count = m.faceGroups[face * 3 + 1]!;
  let lo = Infinity;
  let hi = -Infinity;
  let side = 0;
  for (let k = start; k < start + count; k++) {
    const v = m.indices[k]!;
    const qx = m.positions[3 * v]! - px;
    const qy = m.positions[3 * v + 1]! - py;
    const qz = m.positions[3 * v + 2]! - pz;
    const h = qx * dx + qy * dy + qz * dz;
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
    // Normal against the radial direction: negative inside a bore.
    side += m.normals[3 * v]! * (qx - h * dx) + m.normals[3 * v + 1]! * (qy - h * dy) + m.normals[3 * v + 2]! * (qz - h * dz);
  }
  if (!(hi > lo)) return null;
  const l = length && length > 0 ? Math.min(length, hi - lo) : hi - lo;
  const z0 = reverse ? hi - l : lo;
  const r = cyl.r * (side < 0 ? 0.995 : 1.005);
  // Frame (u, w) perpendicular to the axis.
  const ax = Math.abs(dx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let ux = dy * ax[2]! - dz * ax[1]!;
  let uy = dz * ax[0]! - dx * ax[2]!;
  let uz = dx * ax[1]! - dy * ax[0]!;
  const n = Math.hypot(ux, uy, uz);
  ux /= n;
  uy /= n;
  uz /= n;
  const wx = dy * uz - dz * uy;
  const wy = dz * ux - dx * uz;
  const wz = dx * uy - dy * ux;
  const steps = Math.max(8, Math.ceil((l / pitch) * 32));
  const out: V3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * l;
    const a = (t / pitch) * 2 * Math.PI;
    const c = Math.cos(a) * r;
    const s = Math.sin(a) * r;
    const h = z0 + t;
    out.push([px + dx * h + ux * c + wx * s, py + dy * h + uy * c + wy * s, pz + dz * h + uz * c + wz * s]);
  }
  return out;
}
