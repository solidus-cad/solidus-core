import { createSignal } from "solid-js";
import { unwrap } from "solid-js/store";
import {
  bodyOfTopo,
  convertToSubassembly,
  mergeSubassembly,
  newId,
  singlePartOf,
  subassemblyOf,
  type AssemblyComponent,
  type Feature,
  type MateType,
  type PartDocument,
  type RemappedRef,
  type UnmappedRef,
} from "@solidus-cad/sdk";
import { editBlocked } from "../edition.ts";
import { t, type TKey } from "../i18n.ts";
import { setMessage } from "../store.ts";
import { activeKind, assemblyDoc, commitAsm, occurrenceLabel, partDoc, partMesh, registerAssembly, registerPart, ws } from "../workspace.ts";

/**
 * "Convert to sub-assembly" (occurrence of a part in the active assembly) and its reverse "Merge into part", with the
 * report of the constraints brought to the sub-occurrences. One history entry of the assembly: Ctrl+Z restores it.
 * The created documents (sub-assembly, parts per body) stay open without a tab and are saved alongside the assembly.
 */

export type ConvertMode = "part" | "bodies";

/** Constraint side brought to a sub-occurrence, or left to designate again, as the report lists it. */
export interface ConvertReportRow {
  mate: string;
  type: MateType;
  side: "a" | "b";
  from: string;
  to: string;
  ok: boolean;
}

export interface ConvertReport {
  /** Name of the sub-assembly (or of the part, after a merge). */
  name: string;
  direction: "convert" | "merge";
  mode?: ConvertMode;
  occurrences: string[];
  rows: ConvertReportRow[];
  /** Other references remapped (reference planes, patterns, PMI, comment pins). */
  others: number;
}

const [report, setReport] = createSignal<ConvertReport | null>(null);
export { report as convertReport };
export const closeConvertReport = () => setReport(null);

const component = (id: string) => ws.asm?.components.find((c) => c.id === id);

/** Solid bodies of a part (last recompute), in creation order; empty until it is computed. */
export function partBodies(partId: string): { id: string; name: string }[] {
  const mesh = partMesh(partId);
  const doc = partDoc(partId);
  return (mesh?.bodies ?? [])
    .filter((b) => !b.consumed && b.kind !== "surface")
    .map((b) => {
      const [fid, k] = b.id.split("#");
      const f = doc?.features.find((x) => x.id === fid);
      return { id: b.id, name: doc?.bodies?.[b.id]?.name ?? (f ? (k ? `${f.name} (${k})` : f.name) : b.id) };
    });
}

/** Why a top-level occurrence cannot be converted (null: it can). */
export function convertRefusal(id: string): string | null {
  const c = component(id);
  if (activeKind() !== "assembly" || !c) return t("cvt.noOccurrence");
  if (c.assemblyId || !c.partId) return t("cvt.notPart");
  if (c.skeleton) return t("cvt.skeleton");
  if (c.pattern) return t("cvt.patternCopy");
  if (!partDoc(c.partId)) return t("cvt.notLoaded");
  return null;
}

/** Other top-level occurrences of the same part (pattern copies apart: they follow their seed). */
export function sameOccurrences(id: string): string[] {
  const c = component(id);
  if (!c || !ws.asm) return [];
  return ws.asm.components.filter((x) => x.id !== c.id && !x.assemblyId && x.partId === c.partId && !x.skeleton && !x.pattern).map((x) => x.id);
}

/** Copy of a multi-body part keeping one body: the `others` deleted at the end of its tree. */
function bodyPart(src: PartDocument, others: string[], name: string): PartDocument {
  const doc = JSON.parse(JSON.stringify(unwrap(src))) as PartDocument;
  doc.id = newId();
  doc.name = name;
  delete doc.family;
  delete doc.familyOrigin;
  delete doc.publication;
  delete doc.comments;
  delete doc.pmi;
  delete doc.frameSource;
  const added: Feature[] = others.map((b) => ({ id: newId(), type: "deleteBody", name: t("cvt.deleteBody"), params: {}, body: b }));
  doc.features = [...doc.features.slice(0, doc.rollback), ...added, ...doc.features.slice(doc.rollback)];
  doc.rollback += added.length;
  if (doc.bodies) for (const b of others) delete doc.bodies[b];
  return doc;
}

const label = (path: string) => occurrenceLabel(path);

/**
 * Converts the occurrence `id` (and, with `all`, the other occurrences of the same part) into a new sub-assembly named
 * after the part: "part", the part becomes its first occurrence (fixed, at its origin); "bodies", each body of a
 * multi-body part becomes a part of its own. The occurrences keep their id and position; the constraints of the
 * assembly on the part are brought to the sub-occurrence that carries their element. Report shown unless `quiet`.
 */
export function convertOccurrence(id: string, opts: { mode?: ConvertMode; all?: boolean; quiet?: boolean } = {}): ConvertReport | string {
  const refusal = convertRefusal(id);
  if (refusal) return refusal;
  if (editBlocked()) return t("cvt.readOnly");
  const c = component(id)!;
  const part = partDoc(c.partId)!;
  const mode = opts.mode ?? "part";
  const bodies = mode === "bodies" ? partBodies(c.partId) : [];
  if (mode === "bodies" && bodies.length < 2) return t("cvt.oneBody");
  const tops = [c.id, ...(opts.all ? sameOccurrences(id) : [])];
  // Pattern copies follow their seed: converted with it, their constraints too.
  const occIds = [...tops, ...ws.asm!.components.filter((x) => x.pattern && tops.includes(x.pattern.seed)).map((x) => x.id)];

  let sub;
  let childFor: Parameters<typeof convertToSubassembly>[3];
  if (mode === "bodies") {
    const docs = bodies.map((b) =>
      bodyPart(
        part,
        bodies.filter((x) => x.id !== b.id).map((x) => x.id),
        `${part.name} - ${b.name}`,
      ),
    );
    sub = subassemblyOf(part.name, docs.map((d) => ({ partId: d.id!, name: d.name })));
    const childOfBody = new Map(bodies.map((b, i) => [b.id, sub!.components[i]!.id]));
    const mesh = partMesh(c.partId);
    const first = sub.components[0]!.id;
    childFor = (ref) => {
      const topo = ref.topo ?? (ref.iface ? part.interfaces?.find((i) => i.id === ref.iface)?.ref.topo : undefined);
      const body = ref.iface ? part.interfaces?.find((i) => i.id === ref.iface)?.ref.body : undefined;
      if (body) return childOfBody.get(body) ?? null;
      // Without a named element (planes of the part, sketch, geometry only): every part shares the frame of the part.
      if (!topo) return first;
      const b = mesh ? bodyOfTopo(mesh, topo) : undefined;
      return b ? (childOfBody.get(b) ?? null) : null;
    };
    for (const d of docs) registerPart(d);
  } else {
    sub = subassemblyOf(part.name, [{ partId: c.partId, name: part.name }]);
    const only = sub.components[0]!.id;
    childFor = () => only;
  }
  registerAssembly(sub);

  let remapped: RemappedRef[] = [];
  let unmapped: UnmappedRef[] = [];
  commitAsm((a) => {
    const r = convertToSubassembly(a, occIds, sub!, childFor);
    remapped = r.remapped;
    unmapped = r.unmapped;
  });
  const typeOf = (mate: string) => ws.asm?.mates.find((m) => m.id === mate)?.type ?? "coincident";
  const rows: ConvertReportRow[] = [
    ...remapped.filter((r) => r.kind === "mate").map((r) => ({ mate: r.id, type: typeOf(r.id), side: r.side!, from: label(r.from), to: label(r.to), ok: true })),
    ...unmapped.map((u) => ({ mate: u.mate, type: typeOf(u.mate), side: u.side, from: label(u.component), to: "", ok: false })),
  ];
  const out: ConvertReport = { name: sub.name, direction: "convert", mode, occurrences: occIds, rows, others: remapped.filter((r) => r.kind !== "mate").length };
  if (!opts.quiet) setReport(out);
  setMessage(t("cvt.done").replace("{name}", sub.name).replace("{n}", String(rows.filter((r) => r.ok).length)).replace("{lost}", String(unmapped.length)));
  return out;
}

/** True if the top-level occurrence holds a sub-assembly of a single part ("Merge into part" possible). */
export function canMerge(id: string): boolean {
  const c = component(id);
  return !!c?.assemblyId && !!singlePartOf(c, assemblyDoc(c.assemblyId));
}

/**
 * Reverse of the conversion, for a sub-assembly holding a single part: the occurrence (and with `all` the other
 * occurrences of the same sub-assembly) designates the part again, the constraints on `occ/part` come back to `occ`.
 * A sub-assembly of several parts is refused (merging into a multi-body part is not done).
 */
export function mergeOccurrence(id: string, opts: { all?: boolean; quiet?: boolean } = {}): ConvertReport | string {
  const c = component(id);
  if (!c?.assemblyId) return t("cvt.notSub");
  const sub = assemblyDoc(c.assemblyId);
  const child = sub ? singlePartOf(c, sub) : null;
  if (!sub || !child) return t("cvt.mergeSeveral");
  if (editBlocked()) return t("cvt.readOnly");
  const ids = opts.all ? ws.asm!.components.filter((x) => x.assemblyId === c.assemblyId).map((x) => x.id) : [c.id];
  const before = new Map(ids.map((x) => [x, label(x)]));
  let remapped: RemappedRef[] = [];
  commitAsm((a) => {
    remapped = mergeSubassembly(a, ids, unwrap(sub));
  });
  const typeOf = (mate: string) => ws.asm?.mates.find((m) => m.id === mate)?.type ?? "coincident";
  const rows = remapped
    .filter((r) => r.kind === "mate")
    .map((r) => ({ mate: r.id, type: typeOf(r.id), side: r.side!, from: `${before.get(r.to) ?? r.to} / ${child.name}`, to: label(r.to), ok: true }));
  const name = partDoc(child.partId)?.name ?? child.name;
  const out: ConvertReport = { name, direction: "merge", occurrences: ids, rows, others: remapped.length - rows.length };
  if (!opts.quiet) setReport(out);
  setMessage(t("cvt.merged").replace("{name}", name));
  return out;
}

/** Label of a constraint type (report rows). */
export const mateTypeLabel = (type: MateType) => t(`mate.${type}` as TKey);

/** Occurrence of the active assembly (top level). */
export const occurrence = (id: string): AssemblyComponent | undefined => component(id);
