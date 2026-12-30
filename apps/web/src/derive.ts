import { createRoot, createEffect, on } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import {
  activeFeatures,
  DERIVE_LATEST,
  deriveFingerprint,
  deriveSources,
  derivedPlaneId,
  derivedSketches,
  effectiveParameters,
  evalDatum,
  invertRigid,
  mulMatrix,
  newId,
  partDatumPlanes,
  placeDerivedItems,
  planeFrame,
  publishedParameter,
  resolveParameters,
  type DeriveBodyOp,
  type DeriveDef,
  type DerivedBrep,
  type DerivedFrame,
  type DerivedItem,
  type DerivePlacement,
  type Feature,
  type MeshPayload,
  type PartDocument,
  type PartInterface,
  type SketchSolveInfo,
} from "@solidus-cad/sdk";
import { linkRefusal } from "./host.ts";
import { t } from "./i18n.ts";
import { resolveInterface } from "./interfaces.ts";
import { frameOf, sketchSegments } from "./sketch/segments.ts";
import { commit, editingFeature, kernelQuery, onPartRecomputed, setMessage, state, updateDerive } from "./store.ts";
import { activeKind, asmLeaves, assemblyDoc, openParts, partDoc, partResultFor, ws } from "./workspace.ts";

/**
 * "Derive" feature (reference mode), application side: resolution of the interfaces of the source part (loaded in the
 * workspace), copy into the feature, comparison with the source at each opening / recompute ("update available"),
 * update, loops between parts. The recompute itself only reads the copy (sdk derive.ts, kernel-wasm prepare.ts).
 */

const vec = (a: readonly number[]) => ({ x: a[0]!, y: a[1]!, z: a[2]! });

// --- Resolution in the source ---------------------------------------------------------------------------------

/** Plane frame of a plane / sketch reference of `doc` ("@XY", reference plane, sketch, derived plane), or null. */
function planeOfRef(doc: PartDocument, sketch: string): { frame: DerivedFrame; center: DerivedFrame["origin"] } | null {
  const base = /^@(XY|XZ|YZ)$/.exec(sketch);
  if (base) {
    const f = planeFrame(base[1] as "XY", 0);
    return { frame: f, center: f.origin };
  }
  const f = doc.features.find((x) => x.id === sketch);
  if (f && (f.suppressed || doc.features.indexOf(f) >= doc.rollback)) return null;
  if (f?.type === "sketch") {
    const frame = frameOf(doc, f.id);
    return frame ? { frame, center: frame.origin } : null;
  }
  const datums = partDatumPlanes(activeFeatures(doc), resolveParameters(effectiveParameters(doc)).scope);
  const d = datums.get(sketch);
  return d?.frame ? { frame: d.frame, center: d.center } : null;
}

/** One interface of the source, resolved in the source frame. */
export function deriveItem(doc: PartDocument, iface: PartInterface, mesh: MeshPayload | null | undefined, sketches: Record<string, SketchSolveInfo> | undefined): DerivedItem {
  const base: DerivedItem = { id: iface.id, name: iface.name, kind: iface.kind };
  if (iface.kind === "param") {
    const r = publishedParameter(doc, iface.id);
    return r.ok ? { ...base, value: r.value } : { ...base, error: "missing" };
  }
  const ref = iface.ref;
  if (ref.sketch && ref.entity === "plane") {
    const pl = planeOfRef(doc, ref.sketch);
    if (!pl) return { ...base, error: "missing" };
    const item: DerivedItem = { ...base, plane: pl.frame, center: pl.center };
    const f = doc.features.find((x) => x.id === ref.sketch);
    if (iface.kind === "sketch" && f?.type === "sketch") {
      const solved = sketches?.[f.id]?.geometry;
      if (!solved) return { ...base, error: "pending" };
      item.curves = solved.filter((g) => g.type === "point" || g.type === "line" || g.type === "circle" || g.type === "arc").map((g) => ({ ...g }));
    }
    return item;
  }
  const r = resolveInterface(doc, iface, mesh, sketches);
  if (!r.ok) return { ...base, error: r.reason };
  if (r.kind === "param") return { ...base, value: r.value };
  // A body (body mode): its BRep is asked of the kernel afterwards (resolveDerive, derivedBrep).
  if (r.kind === "body") return base;
  if (r.kind === "plane") {
    const d = evalDatum({ method: "offset", refs: [{ kind: "plane", p: r.p, n: r.d }], distance: "0" }, { num: () => 0, datum: () => undefined });
    return d.frame ? { ...base, plane: d.frame, center: vec(r.p) } : { ...base, error: "nogeom" };
  }
  if (r.kind === "axis") return { ...base, axis: { p: vec(r.p), d: vec(r.d) } };
  return { ...base, point: vec(r.p) };
}

/** Matrix of a placement (source frame → part frame) from the current positions in its assembly; null if not found. */
export function placementMatrix(p: DerivePlacement): number[] | null {
  const a = assemblyDoc(p.asm);
  if (!a) return null;
  const leaves = asmLeaves(a);
  const s = leaves.find((l) => l.key === p.source);
  const tg = leaves.find((l) => l.key === p.target);
  return s && tg ? mulMatrix(invertRigid(tg.matrix), [...s.matrix]) : null;
}

export type DeriveResolution =
  | { ok: true; items: DerivedItem[]; hash: string; sourceName: string; matrix?: number[] }
  | { ok: false; reason: "nosource" | "loop" | "noasm" | "pending" };

/**
 * Interfaces `ifaces` of part `source` (loaded in the workspace), resolved and brought into the frame of the part:
 * what an update would copy into the feature. `target`: identifier of the deriving part (loop check).
 */
export async function resolveDerive(def: Pick<DeriveDef, "source" | "ifaces" | "placement">, target: string | undefined): Promise<DeriveResolution> {
  const doc = partDoc(def.source);
  if (!doc || def.source === target) return { ok: false, reason: "nosource" };
  if (target && derivesFrom(def.source, target)) return { ok: false, reason: "loop" };
  const needsResult = def.ifaces.some((id) => {
    const i = doc.interfaces?.find((x) => x.id === id);
    return !!i && i.kind !== "param";
  });
  const res = needsResult ? await partResultFor(def.source) : { mesh: null, sketches: undefined };
  if (!res) return { ok: false, reason: "pending" };
  const src = partDoc(def.source);
  if (!src) return { ok: false, reason: "nosource" };
  const plain = unwrap(src);
  let matrix: number[] | undefined;
  if (def.placement) {
    const m = placementMatrix(def.placement);
    if (!m) return { ok: false, reason: "noasm" };
    matrix = m;
  }
  let items = def.ifaces.map((id): DerivedItem => {
    const iface = plain.interfaces?.find((x) => x.id === id);
    return iface ? deriveItem(plain, iface, res.mesh, res.sketches) : { id, name: lastName(id), kind: "plane", error: "missing" };
  });
  // Body mode: exact geometry of each derived body, placed by the kernel (the BRep is not moved again below).
  for (const it of items) {
    if (it.kind !== "body" || it.error) continue;
    const body = plain.interfaces?.find((x) => x.id === it.id)?.ref.body;
    const brep = body ? await derivedBrep(plain, body, matrix) : null;
    if (brep) it.brep = brep;
    else it.error = "nogeom";
  }
  if (matrix) items = placeDerivedItems(items, matrix);
  return { ok: true, items, hash: deriveFingerprint(items), sourceName: plain.name, ...(matrix ? { matrix } : {}) };
}

/** BRep of body `body` of part `doc` (kernel query "bodyBrep", core/document/query.cpp), moved by `matrix`; null on failure. */
async function derivedBrep(doc: PartDocument, body: string, matrix: number[] | undefined): Promise<DerivedBrep | null> {
  try {
    const r = await kernelQuery<DerivedBrep>(doc, { kind: "bodyBrep", body, ...(matrix ? { matrix } : {}) });
    return typeof r?.data === "string" && Array.isArray(r.names) ? { data: r.data, names: r.names, sig: String(r.sig ?? "") } : null;
  } catch (e) {
    console.info("bodyBrep :", (e as Error).message);
    return null;
  }
}

/** Last known name of an interface in the derive features of the active part (interface deleted in the source). */
function lastName(ifaceId: string): string {
  for (const f of state.doc.features) {
    const it = f.derive?.snapshot?.items.find((x) => x.id === ifaceId);
    if (it) return it.name;
  }
  return ifaceId;
}

/** True if part `docId` derives (directly or through other parts) from part `target`. */
export function derivesFrom(docId: string, target: string, seen = new Set<string>()): boolean {
  if (seen.has(docId)) return false;
  seen.add(docId);
  const doc = docId === state.doc.id ? state.doc : partDoc(docId);
  if (!doc) return false;
  for (const s of deriveSources(doc.features)) if (s === target || derivesFrom(s, target, seen)) return true;
  return false;
}

// --- State of the derive features of the active part -------------------------------------------------------------

/**
 * State of a derive feature against its source: "current" (copy up to date), "outdated" (followed source changed:
 * update available), "frozen" (frozen copy, the source changed), "nosource" (source not open: copy kept),
 * "loop", "pending" (source being computed).
 */
export interface DeriveState {
  status: "current" | "outdated" | "frozen" | "nosource" | "loop" | "pending";
  /** Interfaces that no longer resolve in the source (names). */
  missing: string[];
}

const [states, setStates] = createStore<Record<string, DeriveState>>({});
export const deriveState = (featureId: string): DeriveState | undefined => states[featureId];

let generation = 0;

/** Compares each derive feature of the active part with its source (asynchronous; states refreshed at the end). */
export async function checkDerived(): Promise<void> {
  if (activeKind() !== "part") return;
  const gen = ++generation;
  const docId = state.doc.id;
  const features = unwrap(state.doc).features.filter((f) => f.type === "derive" && f.derive?.source && !f.suppressed);
  const out: Record<string, DeriveState> = {};
  for (const f of features) {
    const d = f.derive!;
    const r = await resolveDerive(d, docId);
    if (gen !== generation || state.doc.id !== docId) return;
    if (!r.ok) {
      out[f.id] = { status: r.reason === "loop" ? "loop" : r.reason === "pending" ? "pending" : "nosource", missing: [] };
      continue;
    }
    const missing = r.items.filter((i) => i.error === "missing").map((i) => i.name);
    const same = r.hash === d.snapshot?.hash;
    out[f.id] = { status: same ? "current" : d.version === DERIVE_LATEST ? "outdated" : "frozen", missing };
  }
  setStates(reconcile(out));
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Check after a short delay (several recomputes in a row: one check). */
export function scheduleDeriveCheck(delay = 150): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    if (state.doc.features.some((f) => f.type === "derive")) void checkDerived();
    else if (Object.keys(states).length) setStates(reconcile({}));
  }, delay);
}

createRoot(() => {
  // Opening / activation of a part, and change of the open documents.
  createEffect(on([() => state.doc.id, () => ws.partRev, () => ws.activeId], () => scheduleDeriveCheck()));
});
onPartRecomputed((r) => {
  if (!r.bodiesBefore) scheduleDeriveCheck();
});

/** Message of a resolution failure. */
function failure(reason: "nosource" | "loop" | "noasm" | "pending", sourceName: string): string {
  return t(reason === "loop" ? "drv.loop" : reason === "noasm" ? "drv.noAsm" : reason === "pending" ? "drv.pending" : "drv.noSource").replace("{source}", sourceName);
}

/** Updates the copy of a derive feature from its source (a frozen copy is frozen again at the new version). */
export async function updateDerived(featureId: string): Promise<boolean> {
  const f = state.doc.features.find((x) => x.id === featureId);
  const d = f?.derive;
  if (!f || !d) return false;
  const r = await resolveDerive(unwrap(d), state.doc.id);
  if (!r.ok) {
    setMessage(failure(r.reason, d.sourceName ?? d.source));
    return false;
  }
  commit((doc) => {
    const g = doc.features.find((x) => x.id === featureId)?.derive;
    if (!g) return;
    g.snapshot = { hash: r.hash, at: new Date().toISOString(), items: r.items };
    g.sourceName = r.sourceName;
    if (g.version !== DERIVE_LATEST) g.version = r.hash;
    if (g.placement && r.matrix) g.placement.matrix = r.matrix;
  });
  setStates(featureId, { status: "current", missing: r.items.filter((i) => i.error === "missing").map((i) => i.name) });
  setMessage(t("drv.updated").replace("{name}", f.name));
  return true;
}

/** Follows the source (update offered when it changes) or freezes the current copy. */
export function setDeriveFrozen(featureId: string, frozen: boolean): void {
  const apply = (g: DeriveDef) => void (g.version = frozen ? (g.snapshot?.hash ?? "frozen") : DERIVE_LATEST);
  if (editingFeature()?.id === featureId) return updateDerive(apply);
  commit((doc) => {
    const g = doc.features.find((x) => x.id === featureId)?.derive;
    if (g) apply(g);
  });
  scheduleDeriveCheck(0);
}

// --- Editing panel ---------------------------------------------------------------------------------------------

/** Parts the active part may derive from: open parts other than itself; `loop`: it already derives from the active part. */
export function deriveSourceChoices(): { id: string; name: string; loop: boolean }[] {
  void ws.partRev;
  return openParts()
    .filter((e) => e.id !== state.doc.id)
    .map((e) => ({ id: e.id, name: e.name, loop: !!state.doc.id && derivesFrom(e.id, state.doc.id) }));
}

/**
 * Published interfaces of a source part that a derive feature can bring: `bodies` false, the reference interfaces only
 * (bodies excluded, what an envelope detail derives by default).
 */
export function sourceInterfaces(source: string, bodies = true): PartInterface[] {
  void ws.partRev;
  return (partDoc(source)?.interfaces ?? []).filter((i) => bodies || i.kind !== "body");
}

/**
 * Assemblies where the source and the active part both have an occurrence: placement of the derived geometry from
 * their relative position (first occurrence of each).
 */
export function placementChoices(source: string): { value: DerivePlacement; label: string }[] {
  const me = state.doc.id;
  if (!me || !source) return [];
  return ws.entries
    .filter((e) => e.kind === "assembly")
    .flatMap((e) => {
      const a = assemblyDoc(e.id);
      const leaves = a ? asmLeaves(a) : [];
      const s = leaves.find((l) => l.partId === source);
      const tg = leaves.find((l) => l.partId === me);
      return s && tg ? [{ value: { asm: e.id, source: s.key, target: tg.key }, label: e.name }] : [];
    });
}

let draftGen = 0;
/**
 * The derive feature being edited changes (source, interfaces, placement): its copy is resolved again for the preview.
 * A source that derives from the active part is refused (loop).
 */
export async function editDerive(mutate: (d: DeriveDef) => void): Promise<void> {
  const f = editingFeature();
  if (!f?.derive) return;
  const next = structuredClone(unwrap(f.derive));
  mutate(next);
  if (next.source && state.doc.id && (next.source === state.doc.id || derivesFrom(next.source, state.doc.id))) {
    setMessage(failure("loop", partDoc(next.source)?.name ?? next.source));
    return;
  }
  const refused = next.source && next.source !== f.derive.source && state.doc.id ? linkRefusal({ kind: "derive", from: state.doc.id, to: next.source }) : null;
  if (refused) return void setMessage(refused);
  if (next.source !== f.derive.source) next.sourceName = partDoc(next.source)?.name;
  updateDerive((d) => {
    mutate(d);
    if (next.sourceName) d.sourceName = next.sourceName;
  });
  const gen = ++draftGen;
  const id = f.id;
  if (!next.source || !next.ifaces.length) return updateDerive((d) => void delete d.snapshot);
  const r = await resolveDerive(next, state.doc.id);
  if (gen !== draftGen || editingFeature()?.id !== id) return;
  if (!r.ok) return setMessage(failure(r.reason, next.sourceName ?? next.source));
  updateDerive((d) => {
    d.snapshot = { hash: r.hash, at: new Date().toISOString(), items: r.items };
    d.sourceName = r.sourceName;
    if (d.version !== DERIVE_LATEST) d.version = r.hash;
    if (d.placement && r.matrix) d.placement.matrix = r.matrix;
  });
}

// --- Creation without the panel (AI tools) ---------------------------------------------------------------------

/**
 * Adds a derive feature after the rollback bar, its copy resolved: returns the feature, or an error message.
 * `frozen`: the copy does not follow the source.
 */
export async function addDeriveFeature(source: string, ifaces: string[], frozen: boolean, name?: string, ops?: Record<string, DeriveBodyOp>): Promise<Feature | string> {
  const me = state.doc.id;
  const refused = me ? linkRefusal({ kind: "derive", from: me, to: source }) : null;
  if (refused) return refused;
  const r = await resolveDerive({ source, ifaces }, me);
  if (!r.ok) return failure(r.reason, partDoc(source)?.name ?? source);
  const base = name?.trim() || t("drv.featureName");
  let n = 1;
  while (!name && state.doc.features.some((f) => f.name === `${base}${n}`)) n++;
  const feature: Feature = {
    id: newId(),
    type: "derive",
    name: name?.trim() || `${base}${n}`,
    params: {},
    derive: {
      source,
      sourceName: r.sourceName,
      version: frozen ? r.hash : DERIVE_LATEST,
      ifaces: [...ifaces],
      ...(ops && Object.keys(ops).length ? { ops: { ...ops } } : {}),
      snapshot: { hash: r.hash, at: new Date().toISOString(), items: r.items },
    },
  };
  commit((d) => {
    d.features.splice(d.rollback, 0, feature);
    d.rollback++;
  });
  return feature;
}

// --- Display ---------------------------------------------------------------------------------------------------

/** Derived items of the active part with their reference plane id (tree rows). */
export function derivedRows(f: Feature): { item: DerivedItem; planeId?: string; param?: string }[] {
  return (f.derive?.snapshot?.items ?? []).map((item) => ({
    item,
    ...(item.plane && !item.error ? { planeId: derivedPlaneId(f.id, item.id) } : {}),
  }));
}

/** 3D segments of the derived sketches and axes of the active part (view), unless hidden. */
export function derivedSegments(out: number[]): void {
  state.doc.features.forEach((f, i) => {
    if (i >= state.doc.rollback || f.type !== "derive" || f.suppressed || state.doc.display?.sketches?.[f.id] === false) return;
    for (const s of derivedSketches(f)) sketchSegments(s.geometry, s.frame, out, true);
  });
}
