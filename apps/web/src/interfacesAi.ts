import { unwrap } from "solid-js/store";
import { DERIVE_BODY_OPS, derivedParamName, derivedPlaneId, findInterface, type DeriveBodyOp, type PartInterfaceKind, type PartInterfaceRef } from "@solidus-cad/sdk";
import { edgePoints, nameOf } from "@solidus-cad/viewer";
import { contribute, type AiToolOutcome, type AiToolSpec } from "./host.ts";
import { addDeriveFeature, deriveSourceChoices, sourceInterfaces, updateDerived } from "./derive.ts";
import { lang } from "./i18n.ts";
import { activePartMesh, partInterfaces, publishInterface, type IfaceResolution } from "./interfaces.ts";
import { skeletonEntities } from "./sketch/segments.ts";
import { state } from "./store.ts";
import { activeKind, asmLeaves, occurrenceInterfaces, occurrenceLabel, ws } from "./workspace.ts";

/**
 * AI tools of the published interfaces (core, offered to the chat of the AI tab and to the MCP servers through the
 * `aiTools` slot): publish_interface on the active part, list_interfaces on the part or the occurrences of the
 * active assembly. add_mate (AI module) takes an interface as `element: "iface:<name>"` through `ifaceMateRef`.
 */

type V3 = [number, number, number];
const text = (v: unknown, isError = false): AiToolOutcome => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }], ...(isError ? { isError: true } : {}) });
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const R = (v: readonly number[]): V3 => [r3(v[0]!), r3(v[1]!), r3(v[2]!)];
const applyPoint = (m: readonly number[], p: readonly number[]): V3 => [0, 1, 2].map((i) => m[i]! * p[0]! + m[4 + i]! * p[1]! + m[8 + i]! * p[2]! + m[12 + i]!) as V3;
const applyDir = (m: readonly number[], d: readonly number[]): V3 => [0, 1, 2].map((i) => m[i]! * d[0]! + m[4 + i]! * d[1]! + m[8 + i]! * d[2]!) as V3;

const KINDS: PartInterfaceKind[] = ["face", "edge", "vertex", "axis", "plane", "sketch", "point", "param"];

async function waitMesh() {
  const t0 = performance.now();
  let m = activePartMesh();
  while (!m && performance.now() - t0 < 15_000) {
    await new Promise((r) => setTimeout(r, 100));
    m = activePartMesh();
  }
  return m;
}

/**
 * Element of the active part from a designation, as list_topology gives the indices: face:<i>, edge:<i>,
 * vertex:<i>:start|end, plane:@XY|@XZ|@YZ|<plane or sketch id or name>, sketch:<id or name>, line:<sketch>:<line>,
 * param:<name>.
 */
async function designation(el: string): Promise<{ kind: PartInterfaceKind; ref: PartInterfaceRef } | string> {
  const [what, ...rest] = el.trim().split(":");
  const doc = state.doc;
  const featureOf = (s: string) => doc.features.find((f) => f.id === s) ?? doc.features.find((f) => f.name === s);
  if (what === "param") {
    const name = rest.join(":");
    return doc.parameters.some((p) => p.name === name) ? { kind: "param", ref: { param: name } } : `unknown parameter "${name}" (parameters: ${doc.parameters.map((p) => p.name).join(", ") || "none"})`;
  }
  if (what === "plane" || what === "sketch") {
    const s = rest.join(":");
    const base = /^@?(XY|XZ|YZ)$/i.exec(s)?.[1];
    if (base && what === "plane") return { kind: "plane", ref: { sketch: `@${base.toUpperCase()}`, entity: "plane" } };
    const f = featureOf(s);
    if (!f || (what === "sketch" ? f.type !== "sketch" : f.type !== "plane" && f.type !== "sketch")) return `${el}: no ${what === "sketch" ? "sketch" : "reference plane or sketch"} with this id or name`;
    return { kind: what === "sketch" ? "sketch" : "plane", ref: { sketch: f.id, entity: "plane" } };
  }
  if (what === "line") {
    const f = featureOf(rest[0] ?? "");
    const entity = rest.slice(1).join(":");
    const e = f ? skeletonEntities(unwrap(doc), state.sketchInfos, lang()).find((x) => x.sketch === f.id && x.entity === entity) : undefined;
    return e ? { kind: "axis", ref: { sketch: e.sketch, entity: e.entity } } : `${el}: sketch line not found`;
  }
  const mesh = await waitMesh();
  if (!mesh) return "the part has no body yet";
  const i = Number(rest[0]);
  if (what === "face" || what === "edge") {
    const count = (what === "face" ? mesh.faceGroups : mesh.edgeGroups).length / 3;
    if (!Number.isInteger(i) || i < 0 || i >= count) return `${el}: no such ${what} (see list_topology)`;
    const name = nameOf(mesh, what, i);
    return name ? { kind: what, ref: { topo: { element: what, name } } } : `${el}: element without a topological name`;
  }
  if (what === "vertex") {
    const end = rest[1] === "end" ? "end" : "start";
    const pts = Number.isInteger(i) && i >= 0 && i < mesh.edgeGroups.length / 3 ? edgePoints(mesh, i) : [];
    const name = pts.length ? nameOf(mesh, "edge", i) : undefined;
    return name ? { kind: "vertex", ref: { topo: { element: "vertex", name, end } } } : `${el}: no such vertex`;
  }
  return `element "${el}": face:<i>, edge:<i>, vertex:<i>:start|end, plane:@XY|<plane or sketch>, sketch:<sketch>, line:<sketch>:<line> or param:<name>`;
}

/** Resolution as the tools show it, in the frame given by `M` (assembly) or the part frame. */
function shown(res: IfaceResolution, M?: readonly number[]) {
  if (!res.ok) return { status: res.reason };
  if (res.kind === "param") return { status: "ok", value: r3(res.value) };
  if (res.kind === "body") return { status: "ok", body: res.body };
  const p = M ? applyPoint(M, res.p) : res.p;
  const d = M ? applyDir(M, res.d) : res.d;
  return { status: "ok", geometry: res.kind, point: R(p), [res.kind === "plane" ? "normal" : res.kind === "axis" ? "dir" : "normal"]: R(d) };
}

async function publishTool(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (activeKind() !== "part") return text("the active document is not a part (open the skeleton or the part first)", true);
  const name = String(a.name ?? "").trim();
  if (!name) return text("name missing", true);
  const d = await designation(String(a.element ?? ""));
  if (typeof d === "string") return text(d, true);
  let kind = d.kind;
  if (typeof a.kind === "string") {
    if (!(KINDS as string[]).includes(a.kind)) return text(`kind: ${KINDS.join(", ")}`, true);
    const k = a.kind as PartInterfaceKind;
    const fits = d.ref.topo ? ["face", "edge", "vertex", "axis", "point"].includes(k) : d.ref.param ? k === "param" : ["plane", "sketch", "axis", "point"].includes(k);
    if (!fits) return text(`kind ${k} does not suit ${a.element}`, true);
    kind = k;
  }
  const iface = publishInterface(kind, d.ref, name, typeof a.note === "string" ? a.note : undefined);
  if (!iface) return text(`an interface is already named "${name}"`, true);
  const row = partInterfaces().find((r) => r.iface.id === iface.id);
  return text({ id: iface.id, name: iface.name, kind: iface.kind, ...(row ? shown(row.res) : {}) });
}

async function listTool(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (activeKind() === "part") {
    return text({ part: state.doc.name, frame: "part frame (mm)", interfaces: partInterfaces().map((r) => ({ id: r.iface.id, name: r.iface.name, kind: r.iface.kind, ...(r.iface.note ? { note: r.iface.note } : {}), ...shown(r.res) })) });
  }
  if (!ws.asm) return text("open a part or an assembly", true);
  const k = typeof a.component === "string" ? a.component.trim() : "";
  const leaves = asmLeaves().filter((l) => !k || l.key === k || occurrenceLabel(l.key) === k || occurrenceLabel(l.key).toLowerCase() === k.toLowerCase());
  if (k && !leaves.length) return text(`occurrence not found: "${k}"`, true);
  const out = leaves.flatMap((l) => {
    const list = occurrenceInterfaces(l.key);
    if (!list.length) return [];
    return [
      {
        component: l.key,
        name: occurrenceLabel(l.key),
        interfaces: list.map((r) => ({ id: r.iface.id, name: r.iface.name, kind: r.iface.kind, element: `iface:${r.iface.name}`, ...(r.iface.note ? { note: r.iface.note } : {}), ...shown(r.res, l.matrix) })),
      },
    ];
  });
  return text({ frame: "assembly frame (mm)", occurrences: out });
}

/** derive_interfaces: brings published interfaces of another open part into the active part ("derive" feature). */
async function deriveTool(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (activeKind() !== "part") return text("open the part that derives (active part)", true);
  const upd = typeof a.update === "string" ? a.update.trim() : "";
  if (upd) {
    const f = state.doc.features.find((x) => x.type === "derive" && (x.id === upd || x.name === upd));
    if (!f) return text(`no derive feature "${upd}" in the active part`, true);
    return (await updateDerived(f.id)) ? text({ updated: f.name, items: derivedSummary(f.id) }) : text(`update failed: ${state.message}`, true);
  }
  const src = typeof a.source === "string" ? a.source.trim() : "";
  const choices = deriveSourceChoices();
  const s = choices.find((c) => c.id === src) ?? choices.find((c) => c.name === src) ?? choices.find((c) => c.name.toLowerCase() === src.toLowerCase());
  if (!s) return text(`source part not open: "${src}" (open parts: ${choices.map((c) => c.name).join(", ") || "none"})`, true);
  if (s.loop) return text(`loop: "${s.name}" already derives from the active part`, true);
  const all = sourceInterfaces(s.id);
  const wanted = Array.isArray(a.interfaces) ? a.interfaces.filter((x): x is string => typeof x === "string") : [];
  const ids: string[] = [];
  for (const w of wanted) {
    const i = findInterface({ interfaces: all }, w);
    if (!i) return text(`interface "${w}" not published by ${s.name} (published: ${all.map((x) => x.name).join(", ") || "none"})`, true);
    ids.push(i.id);
  }
  // Default: every reference interface (bodies only when named, or with op).
  const isOp = (v: unknown): v is DeriveBodyOp => typeof v === "string" && (DERIVE_BODY_OPS as readonly string[]).includes(v);
  if (a.op !== undefined && !isOp(a.op)) return text(`op must be one of ${DERIVE_BODY_OPS.join(", ")}`, true);
  if (!wanted.length) ids.push(...all.filter((i) => i.kind !== "body" || a.op !== undefined).map((i) => i.id));
  if (!ids.length) return text(`${s.name} publishes no interface`, true);
  // Body mode: op of each derived body (op for all, ops by interface name or id).
  const ops: Record<string, DeriveBodyOp> = {};
  const perIface = a.ops && typeof a.ops === "object" ? (a.ops as Record<string, unknown>) : {};
  for (const id of ids) {
    const i = all.find((x) => x.id === id)!;
    if (i.kind !== "body") continue;
    const o = perIface[i.name] ?? perIface[id] ?? a.op ?? "new";
    if (!isOp(o)) return text(`op of "${i.name}" must be one of ${DERIVE_BODY_OPS.join(", ")}`, true);
    ops[id] = o;
  }
  const r = await addDeriveFeature(s.id, ids, a.mode === "frozen", typeof a.name === "string" ? a.name : undefined, ops);
  if (typeof r === "string") return text(r, true);
  return text({ id: r.id, name: r.name, source: s.name, mode: a.mode === "frozen" ? "frozen" : "follow", items: derivedSummary(r.id) });
}

/** Derived items of a derive feature of the active part: plane ids usable as sketch planes, parameter names. */
function derivedSummary(featureId: string): Record<string, unknown>[] {
  const f = state.doc.features.find((x) => x.id === featureId);
  return (f?.derive?.snapshot?.items ?? []).map((it) => {
    if (it.error) return { interface: it.name, status: it.error };
    if (it.kind === "param") return { interface: it.name, parameter: derivedParamName(it.name), value: it.value };
    const o: Record<string, unknown> = { interface: it.name, kind: it.kind };
    if (it.plane) o.plane = { id: derivedPlaneId(featureId, it.id), origin: R([it.plane.origin.x, it.plane.origin.y, it.plane.origin.z]), normal: R([it.plane.normal.x, it.plane.normal.y, it.plane.normal.z]) };
    if (it.axis) o.axis = { point: R([it.axis.p.x, it.axis.p.y, it.axis.p.z]), dir: R([it.axis.d.x, it.axis.d.y, it.axis.d.z]) };
    if (it.point) o.point = R([it.point.x, it.point.y, it.point.z]);
    if (it.curves) o.sketch = derivedPlaneId(featureId, it.id);
    if (it.kind === "body") o.op = f?.derive?.ops?.[it.id] ?? "new";
    return o;
  });
}

export const INTERFACE_AI_TOOLS: { spec: AiToolSpec; run: (a: Record<string, unknown>) => Promise<AiToolOutcome> }[] = [
  {
    spec: {
      name: "publish_interface",
      description:
        "Active part (skeleton above all): publishes an element as a named interface that assemblies can target (add_mate with element iface:<name>) " +
        "and that stays valid when the rest of the part changes. element: face:<i>, edge:<i>, vertex:<i>:start|end (indices from list_topology), " +
        "plane:@XY|@XZ|@YZ|<reference plane or sketch>, sketch:<sketch>, line:<sketch>:<line>, or param:<global parameter> (published parameter). " +
        "kind is deduced from the element; give axis for the axis of a cylindrical face or circular edge.",
      input_schema: {
        type: "object",
        properties: {
          element: { type: "string", description: "Designation of the element (see the description)" },
          name: { type: "string", description: "Readable name, unique in the part (e.g. \"Parting plane\", \"Motor bore\", \"Center distance\")" },
          kind: { type: "string", enum: KINDS, description: "Optional: kind of interface (default: from the element)" },
          note: { type: "string", description: "Optional note for the other designers" },
        },
        required: ["element", "name"],
      },
      annotations: { title: "Publish an interface" },
    },
    run: publishTool,
  },
  {
    spec: {
      name: "list_interfaces",
      description:
        "Published interfaces: of the active part (part frame), or of the occurrences of the active assembly (assembly frame; component: id or name of one occurrence). " +
        "Each one gives its id, name, kind, status (ok, missing: element gone after a change, nogeom, pending) and its geometry or parameter value; " +
        "in an assembly, `element` is the designation to pass to add_mate.",
      input_schema: { type: "object", properties: { component: { type: "string", description: "Assembly: occurrence id or name (default: all)" } } },
      annotations: { title: "List published interfaces", readOnlyHint: true },
    },
    run: listTool,
  },
  {
    spec: {
      name: "derive_interfaces",
      description:
        "Active part: derives published interfaces of another open part (a skeleton above all) as reference geometry (\"Derive\" feature, frame of the source part). " +
        "Planes become reference planes usable as sketch planes (create_sketch with the returned plane id); sketches, axes and points become curves a sketch can take over; " +
        "published parameters become read-only parameters of the part, named after the interface, usable in expressions. " +
        "Body interfaces (a volume of the skeleton, a reserved envelope) are derived in body mode: their exact geometry, placed, becomes a new body of the part " +
        "(op new, the starting body), or is added to (add), removed from (cut) or intersected with (intersect) the body; the derived faces keep their names " +
        "in the source, so fillets and holes placed on them follow an update. " +
        "mode follow (default): an update is offered when the source changes; frozen: the copy is kept as it is. " +
        "update: name or id of an existing derive feature, to update it from its source instead of creating one.",
      input_schema: {
        type: "object",
        properties: {
          source: { type: "string", description: "Source part: name or id of an open part" },
          interfaces: { type: "array", items: { type: "string" }, description: "Interfaces to derive, by name or id (default: all those it publishes)" },
          mode: { type: "string", enum: ["follow", "frozen"], description: "follow (default) or frozen" },
          op: { type: "string", enum: ["new", "add", "cut", "intersect"], description: "Body mode: operation of the derived bodies (default new); with no interfaces given, derives the bodies too" },
          ops: { type: "object", additionalProperties: { type: "string", enum: ["new", "add", "cut", "intersect"] }, description: "Body mode: operation per body interface (name or id)" },
          name: { type: "string", description: "Optional name of the feature" },
          update: { type: "string", description: "Existing derive feature to update (then the other arguments are ignored)" },
        },
      },
      annotations: { title: "Derive interfaces of another part" },
    },
    run: deriveTool,
  },
];

/** Offers the interface tools to the AI assistants (AI module, MCP servers). */
export function registerInterfaceAiTools(): void {
  for (const tool of INTERFACE_AI_TOOLS) contribute("aiTools", { id: tool.spec.name, spec: tool.spec, run: tool.run });
}
