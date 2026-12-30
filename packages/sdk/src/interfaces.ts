import type { MateTopo } from "./assembly.ts";
import type { PartDocument } from "./document.ts";
import { effectiveParameters } from "./document.ts";
import { resolveParameters } from "./expr.ts";

/**
 * Published interfaces of a part (skeleton above all): the elements other documents may rely on (constraints of an
 * assembly today, derived features later). The author of the part may change everything else without breaking them.
 */
export type PartInterfaceKind = "face" | "edge" | "vertex" | "axis" | "plane" | "sketch" | "point" | "param" | "body";

/**
 * Element behind an interface, read again on each recompute:
 * - `topo`: topological name of a face, an edge or a vertex (face, edge, vertex, axis on a cylindrical face or a
 *   straight / circular edge, point on a vertex), as the assembly constraints keep it (`MateRef.topo`);
 * - `sketch` + `entity`: base plane ("@XY", "@XZ", "@YZ"), reference plane or sketch plane (`entity` "plane"), or a
 *   line of a skeleton sketch (plane, sketch, axis or point kinds);
 * - `param`: name of a global parameter of the part (param kind);
 * - `body`: identifier of a body of the part (body kind: a volume of a skeleton, a reserved envelope).
 */
export interface PartInterfaceRef {
  topo?: MateTopo;
  sketch?: string;
  entity?: string;
  param?: string;
  body?: string;
}

/**
 * Reserved envelope: a body of a skeleton declared as the place of a part or a sub-assembly still to be designed. The
 * assembly shows it under the skeleton as a node to detail ("Create the part", "Create the sub-assembly").
 */
export interface EnvelopeInfo {
  /** Name of the future part or sub-assembly ("Motor"). */
  name: string;
  /** Person in charge (free text). */
  owner?: string;
}

export interface PartInterface {
  /** Stable identifier: the constraints and the derived features keep it, whatever the name. */
  id: string;
  /** Readable name, unique in the part ("Plan de joint", "Alésage moteur", "Entraxe"). */
  name: string;
  kind: PartInterfaceKind;
  ref: PartInterfaceRef;
  note?: string;
  /** Body interface declared as a reserved envelope ("Place of…"). */
  envelope?: EnvelopeInfo;
}

/** Reserved envelopes of a part (body interfaces carrying `envelope`). */
export function partEnvelopes(doc: Pick<PartDocument, "interfaces">): (PartInterface & { envelope: EnvelopeInfo })[] {
  return (doc.interfaces ?? []).filter((i): i is PartInterface & { envelope: EnvelopeInfo } => i.kind === "body" && !!i.envelope && !!i.ref.body);
}

/** Interface of a part by its id, or by its name when no id matches. */
export function findInterface(doc: Pick<PartDocument, "interfaces">, idOrName: string): PartInterface | undefined {
  const list = doc.interfaces ?? [];
  return list.find((i) => i.id === idOrName) ?? list.find((i) => i.name === idOrName) ?? list.find((i) => i.name.toLowerCase() === idOrName.trim().toLowerCase());
}

/** Free name based on `base` in the part: `base`, then `base 2`, `base 3`… (`except`: interface being renamed). */
export function uniqueInterfaceName(doc: Pick<PartDocument, "interfaces">, base: string, except?: string): string {
  const taken = new Set((doc.interfaces ?? []).filter((i) => i.id !== except).map((i) => i.name.toLowerCase()));
  const name = base.trim() || "Interface";
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
}

/** Value of a published parameter. */
export type PublishedParameter = { ok: true; value: number } | { ok: false; error: "not-found" | "not-param" | "unknown-parameter" | "invalid" };

/**
 * Value of a published parameter of a part (interface of kind "param", by id or name), evaluated with the
 * parameters of its active configuration. Entry point of the other documents (derived features): they read a
 * skeleton parameter through its interface, never through the parameter name, which the skeleton may change.
 */
export function publishedParameter(doc: Pick<PartDocument, "interfaces" | "parameters" | "family">, idOrName: string): PublishedParameter {
  const i = findInterface(doc, idOrName);
  if (!i) return { ok: false, error: "not-found" };
  if (i.kind !== "param" || !i.ref.param) return { ok: false, error: "not-param" };
  const params = effectiveParameters(doc);
  if (!params.some((p) => p.name === i.ref.param)) return { ok: false, error: "unknown-parameter" };
  const v = resolveParameters(params).scope.get(i.ref.param);
  return v === undefined || !Number.isFinite(v) ? { ok: false, error: "invalid" } : { ok: true, value: v };
}

/** Published parameters of a part, by interface name (values in mm or the unit of the parameter). */
export function publishedParameters(doc: Pick<PartDocument, "interfaces" | "parameters" | "family">): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of doc.interfaces ?? []) {
    if (i.kind !== "param") continue;
    const r = publishedParameter(doc, i.id);
    if (r.ok) out[i.name] = r.value;
  }
  return out;
}
