import { unwrap } from "solid-js/store";
import {
  createAssemblyDocument,
  createPartDocument,
  DERIVE_LATEST,
  derivedParamName,
  derivedPlaneId,
  envelopeDetail,
  envelopeDisplayOf,
  IDENTITY,
  newId,
  partEnvelopes,
  uniqueInterfaceName,
  type AssemblyComponent,
  type DeriveBodyOp,
  type EnvelopeInfo,
  type Feature,
  type PartInterface,
  type SkeletonDisplay,
} from "@solidus-cad/sdk";
import { bodyOf } from "@solidus-cad/viewer";
import { resolveDerive, sourceInterfaces } from "../derive.ts";
import { editBlocked } from "../edition.ts";
import { t } from "../i18n.ts";
import { activePartMesh } from "../interfaces.ts";
import { commitAnnotation, getViewer, setMessage, state } from "../store.ts";
import { activeKind, commitAsm, partDoc, partMesh, registerAssembly, registerPart, ws } from "../workspace.ts";

/**
 * Reserved envelopes (top-down design): a body of a skeleton part declared as the place of a part or a sub-assembly
 * still to be designed (body interface carrying `envelope`). In the assembly they show under the skeleton as nodes to
 * detail: "Create the part" (new part deriving the published interfaces of the skeleton, placed at its origin),
 * "Create the sub-assembly" (new sub-assembly whose local skeleton derives those interfaces and publishes them again:
 * cascading skeletons). An envelope stays translucent until it is detailed, then turns to wire (setting per envelope).
 */

// --- Part side: declaration ------------------------------------------------------------------------------------

/** Envelope declared on a body of the active part. */
export function envelopeOfBody(body: string): PartInterface | undefined {
  return (state.doc.interfaces ?? []).find((i) => i.kind === "body" && i.ref.body === body && !!i.envelope);
}

/**
 * Body of the active part to declare: that of the selected face, otherwise the target body, the active body, or the
 * only body of the part; null if it cannot be told.
 */
export function selectedBody(): string | null {
  const face = state.selection[0];
  const mesh = getViewer()?.meshShown() ?? activePartMesh();
  if (face && mesh) {
    const b = bodyOf(mesh, "face", face.index);
    if (b) return b;
  }
  if (state.targetBody) return state.targetBody;
  if (state.bodies.length === 1) return state.bodies[0]!;
  return state.activeBody ?? null;
}

/** Interface name of an envelope ("Place of Motor"). */
const ifaceName = (name: string) => t("env.ifaceName").replace("{name}", name);

/**
 * Declares (or updates) a body of the active part as the reserved place of `info.name`: body interface carrying the
 * envelope metadata. Returns the interface, or an error message.
 */
export function declareEnvelope(body: string, info: EnvelopeInfo & { note?: string }): PartInterface | string {
  if (activeKind() !== "part") return t("env.notPart");
  const name = info.name.trim();
  if (!name) return t("env.nameMissing");
  if (!state.bodies.includes(body)) return t("env.noBody");
  if (editBlocked()) return t("cvt.readOnly");
  const existing = (state.doc.interfaces ?? []).find((i) => i.kind === "body" && i.ref.body === body);
  const envelope: EnvelopeInfo = { name, ...(info.owner?.trim() ? { owner: info.owner.trim() } : {}) };
  const id = existing?.id ?? newId();
  const iface: PartInterface = {
    id,
    name: uniqueInterfaceName(state.doc, ifaceName(name), id),
    kind: "body",
    ref: { body },
    envelope,
    ...(info.note?.trim() ? { note: info.note.trim() } : {}),
  };
  commitAnnotation((d) => {
    const list = (d.interfaces ?? []).filter((i) => i.id !== id);
    const at = (d.interfaces ?? []).findIndex((i) => i.id === id);
    list.splice(at < 0 ? list.length : at, 0, iface);
    d.interfaces = list;
  });
  return iface;
}

/** The body is no longer a reserved envelope (its interface is removed). */
export function removeEnvelope(ifaceId: string): void {
  commitAnnotation((d) => {
    d.interfaces = (d.interfaces ?? []).filter((i) => i.id !== ifaceId);
    if (!d.interfaces.length) delete d.interfaces;
  });
}

// --- Assembly side ---------------------------------------------------------------------------------------------

export interface EnvelopeRow {
  iface: PartInterface & { envelope: EnvelopeInfo };
  /** Occurrence detailing it (part or sub-assembly), if any. */
  detail?: AssemblyComponent;
  display: SkeletonDisplay;
  /** Its body no longer exists in the skeleton (last recompute). */
  missing: boolean;
}

/** Reserved envelopes of a top-level skeleton occurrence of the active assembly. */
export function skeletonEnvelopes(occId: string): EnvelopeRow[] {
  const a = ws.asm;
  const c = a?.components.find((x) => x.id === occId);
  if (!a || !c?.skeleton) return [];
  void ws.partRev;
  const doc = partDoc(c.partId);
  const mesh = partMesh(c.partId);
  return doc
    ? partEnvelopes(doc).map((iface) => ({
        iface,
        detail: envelopeDetail(a, occId, iface.id),
        display: envelopeDisplayOf(a, c, iface.id),
        missing: !!mesh?.bodies && !mesh.bodies.some((b) => b.id === iface.ref.body),
      }))
    : [];
}

/** Display of an envelope in the view (null: back to the default, ghost until detailed then wire). */
export function setEnvelopeDisplay(occId: string, ifaceId: string, display: SkeletonDisplay | null): void {
  commitAsm((a) => {
    const c = a.components.find((x) => x.id === occId);
    if (!c) return;
    const map = { ...(c.envelopeDisplay ?? {}) };
    if (display) map[ifaceId] = display;
    else delete map[ifaceId];
    if (Object.keys(map).length) c.envelopeDisplay = map;
    else delete c.envelopeDisplay;
  });
}

/**
 * Derive feature of `source` interfaces `ifaces` (followed), resolved now; null when there is nothing to derive.
 * `ops`: body interfaces derived in body mode (the volume of the envelope as the starting body: "new").
 */
async function deriveFeature(source: string, ifaces: string[], target: string, ops?: Record<string, DeriveBodyOp>): Promise<Feature | null> {
  if (!ifaces.length) return null;
  const r = await resolveDerive({ source, ifaces }, target);
  if (!r.ok) return null;
  return {
    id: newId(),
    type: "derive",
    name: `${t("drv.featureName")}1`,
    params: {},
    derive: {
      source,
      sourceName: r.sourceName,
      version: DERIVE_LATEST,
      ifaces: [...ifaces],
      ...(ops ? { ops } : {}),
      snapshot: { hash: r.hash, at: new Date().toISOString(), items: r.items },
    },
  };
}

/** Planes and parameters derived by `f`, published again under the same names (local skeleton of a sub-assembly). */
function republished(f: Feature): PartInterface[] {
  const out: PartInterface[] = [];
  for (const it of f.derive?.snapshot?.items ?? []) {
    if (it.error) continue;
    if (it.kind === "param") out.push({ id: newId(), name: it.name, kind: "param", ref: { param: derivedParamName(it.name) } });
    else if (it.plane) out.push({ id: newId(), name: it.name, kind: "plane", ref: { sketch: derivedPlaneId(f.id, it.id), entity: "plane" } });
    // Volume of the envelope (body mode, new body): the body created by the feature, published again.
    else if (it.kind === "body" && it.brep && (f.derive?.ops?.[it.id] ?? "new") === "new") out.push({ id: newId(), name: it.name, kind: "body", ref: { body: f.id } });
  }
  return out;
}

export interface DetailResult {
  /** Occurrence inserted in the assembly. */
  component: string;
  /** Created part (kind "part") or sub-assembly (kind "assembly"). */
  document: string;
  /** Local skeleton of the sub-assembly. */
  skeleton?: string;
  /** Interfaces derived from the skeleton. */
  derived: string[];
  /** Interfaces published again by the local skeleton. */
  published?: string[];
}

/**
 * Details the envelope `ifaceId` of the skeleton occurrence `occId`: a new part (or sub-assembly) named after the
 * envelope, deriving the published interfaces of the skeleton (all of them but bodies, or `ifaces`), inserted at the
 * position of the skeleton (same origin: the derived geometry sits where the skeleton has it). `volume`: the body of
 * the envelope is derived too, in body mode, as the starting body of the part (or as the body of the local skeleton).
 * Returns the result or an error message.
 */
export async function detailEnvelope(occId: string, ifaceId: string, kind: "part" | "assembly", opts: { ifaces?: string[]; volume?: boolean } = {}): Promise<DetailResult | string> {
  const asmId = ws.activeId;
  const a = ws.asm;
  const skel = a?.components.find((x) => x.id === occId);
  if (activeKind() !== "assembly" || !a || !skel?.skeleton) return t("env.noSkeleton");
  const src = partDoc(skel.partId);
  const env = src ? partEnvelopes(src).find((i) => i.id === ifaceId || i.name === ifaceId || i.envelope.name === ifaceId) : undefined;
  if (!src || !env) return t("env.notFound");
  if (envelopeDetail(a, occId, env.id)) return t("env.already").replace("{name}", env.envelope.name);
  if (editBlocked()) return t("cvt.readOnly");
  const ifaces = (opts.ifaces ?? sourceInterfaces(skel.partId, false).map((i) => i.id)).filter((id) => !opts.volume || id !== env.id);
  if (opts.volume) ifaces.unshift(env.id);
  const name = env.envelope.name;

  const part = createPartDocument(kind === "part" ? name : `${t("asm.skeleton")} ${name}`);
  const f = await deriveFeature(skel.partId, ifaces, part.id!, opts.volume ? { [env.id]: "new" } : undefined);
  if (ws.activeId !== asmId || !ws.asm) return t("env.noSkeleton");
  if (f) {
    part.features = [f];
    part.rollback = 1;
  }
  const derived = (f?.derive?.snapshot?.items ?? []).filter((i) => !i.error).map((i) => i.name);
  const matrix = [...unwrap(skel).matrix];
  const component = newId();
  const envelope = { skeleton: occId, iface: env.id };
  if (kind === "part") {
    registerPart(part);
    commitAsm((x) => void x.components.push({ id: component, name: `${name} <1>`, partId: part.id!, matrix, envelope }));
    setMessage(t("env.partCreated").replace("{name}", name).replace("{n}", String(derived.length)));
    return { component, document: part.id!, derived };
  }
  // Sub-assembly: its local skeleton derives the parent skeleton and publishes the planes and parameters again.
  part.display = { planes: { XY: true } };
  if (f) {
    const list = republished(f);
    if (list.length) part.interfaces = list;
  }
  const sub = createAssemblyDocument(name);
  sub.components = [{ id: newId(), name: part.name, partId: part.id!, matrix: [...IDENTITY], fixed: true, skeleton: true }];
  registerPart(part);
  registerAssembly(sub);
  commitAsm((x) => void x.components.push({ id: component, name: `${name} <1>`, partId: "", assemblyId: sub.id, matrix, envelope }));
  setMessage(t("env.subCreated").replace("{name}", name).replace("{n}", String(derived.length)));
  return { component, document: sub.id, skeleton: part.id!, derived, published: (part.interfaces ?? []).map((i) => i.name) };
}
