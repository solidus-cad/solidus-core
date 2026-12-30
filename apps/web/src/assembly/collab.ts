import { partEnvelopes } from "@solidus-cad/sdk";
import { contribute, type AiToolOutcome, type AiToolSpec } from "../host.ts";
import { t } from "../i18n.ts";
import { state } from "../store.ts";
import { activeKind, partDoc, ws } from "../workspace.ts";
import { canMerge, convertOccurrence, convertRefusal, mergeOccurrence, type ConvertReport } from "./convertSub.ts";
import { ConvertDialog, ConvertReportPanel, openConvertDialog } from "./ConvertUi.tsx";
import { declareEnvelope, detailEnvelope, selectedBody } from "./envelopes.ts";
import { EnvelopeDialog, envelopeBodyItems } from "./EnvelopeUi.tsx";

/**
 * Top-down design in the assembly (core): part ↔ sub-assembly conversion and reserved envelopes, wired to the
 * context menus, the dialogs and the AI tools (convert_to_subassembly, reserve_envelope, detail_envelope).
 */

const text = (v: unknown, isError = false): AiToolOutcome => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }], ...(isError ? { isError: true } : {}) });

/** Top-level occurrence of the active assembly by id or name (case ignored). */
function occurrenceId(v: unknown): string | null {
  const s = String(v ?? "").trim();
  const list = ws.asm?.components ?? [];
  return (list.find((c) => c.id === s) ?? list.find((c) => c.name === s) ?? list.find((c) => c.name.toLowerCase() === s.toLowerCase()) ?? list.find((c) => c.name.replace(/\s*<\d+>$/, "").toLowerCase() === s.toLowerCase()))?.id ?? null;
}

const summary = (r: ConvertReport) => ({
  name: r.name,
  occurrences: r.occurrences,
  remapped: r.rows.filter((x) => x.ok).map((x) => ({ mate: x.mate, type: x.type, from: x.from, to: x.to })),
  unresolved: r.rows.filter((x) => !x.ok).map((x) => ({ mate: x.mate, type: x.type, side: x.side, occurrence: x.from })),
  otherReferences: r.others,
});

async function convertTool(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (activeKind() !== "assembly") return text("the active document is not an assembly", true);
  const id = occurrenceId(a.component);
  if (!id) return text(`occurrence "${String(a.component ?? "")}" not found (occurrences: ${ws.asm!.components.map((c) => c.name).join(", ")})`, true);
  if (a.direction === "merge") {
    const r = mergeOccurrence(id, { all: a.all !== false, quiet: true });
    return typeof r === "string" ? text(r, true) : text(summary(r));
  }
  const mode = a.mode === "b" || a.mode === "bodies" ? "bodies" : "part";
  const r = convertOccurrence(id, { mode, all: a.all !== false, quiet: true });
  return typeof r === "string" ? text(r, true) : text(summary(r));
}

async function reserveTool(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (activeKind() !== "part") return text("the active document is not a part (open the skeleton part first)", true);
  const name = String(a.name ?? "").trim();
  if (!name) return text("name missing", true);
  let body: string | null = null;
  if (a.body !== undefined && a.body !== null && a.body !== "") {
    const s = String(a.body);
    const k = /^\d+$/.test(s) ? Number(s) : -1;
    body = state.bodies.includes(s) ? s : (state.bodies[k] ?? state.bodies.find((b) => (state.doc.bodies?.[b]?.name ?? state.doc.features.find((f) => f.id === b.split("#")[0])?.name) === s) ?? null);
    if (!body) return text(`body "${s}" not found (bodies: ${state.bodies.map((b, i) => `${i}: ${b}`).join(", ") || "none"})`, true);
  } else body = selectedBody();
  if (!body) return text("several bodies: give body (index or id)", true);
  const r = declareEnvelope(body, { name, owner: typeof a.owner === "string" ? a.owner : undefined, note: typeof a.note === "string" ? a.note : undefined });
  return typeof r === "string" ? text(r, true) : text({ interface: r.name, id: r.id, body, envelope: r.envelope });
}

async function detailTool(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (activeKind() !== "assembly") return text("the active document is not an assembly", true);
  const env = String(a.envelope ?? "").trim();
  const skeletons = ws.asm!.components.filter((c) => c.skeleton);
  const skel = a.skeleton ? occurrenceId(a.skeleton) : (skeletons.find((c) => partEnvelopes(partDoc(c.partId) ?? {}).some((i) => i.id === env || i.name === env || i.envelope.name.toLowerCase() === env.toLowerCase()))?.id ?? null);
  if (!skel) {
    const all = skeletons.flatMap((c) => partEnvelopes(partDoc(c.partId) ?? {}).map((i) => `${c.name}: ${i.envelope.name}`));
    return text(`envelope "${env}" not found (envelopes: ${all.join(", ") || "none"})`, true);
  }
  const doc = partDoc(ws.asm!.components.find((c) => c.id === skel)!.partId);
  const target = doc ? partEnvelopes(doc).find((i) => i.id === env || i.name === env || i.envelope.name.toLowerCase() === env.toLowerCase()) : undefined;
  if (!target) return text(`envelope "${env}" not found in this skeleton`, true);
  const r = await detailEnvelope(skel, target.id, a.kind === "subassembly" || a.kind === "assembly" ? "assembly" : "part", { volume: a.volume === true });
  return typeof r === "string" ? text(r, true) : text(r);
}

export const COLLAB_AI_TOOLS: { spec: AiToolSpec; run: (a: Record<string, unknown>) => Promise<AiToolOutcome> }[] = [
  {
    spec: {
      name: "convert_to_subassembly",
      description:
        "Active assembly: turns a part occurrence into a sub-assembly in place (same occurrence id and position; the sub-assembly is named after the part). " +
        "mode a (default): the part becomes the first, fixed occurrence of the sub-assembly; mode b: one part per body of a multi-body part. " +
        "all (default true): the other occurrences of the same part too. The constraints of the assembly on the part are brought to the sub-occurrence " +
        "carrying their element; the result lists them and those to designate again. direction merge: the reverse (sub-assembly of a single part back to the part).",
      input_schema: {
        type: "object",
        properties: {
          component: { type: "string", description: "Occurrence id or name" },
          mode: { type: "string", enum: ["a", "b"], description: "a: the part as one occurrence (default); b: one part per body" },
          all: { type: "boolean", description: "Also the other occurrences of the same part (default true)" },
          direction: { type: "string", enum: ["convert", "merge"], description: "convert (default) or merge" },
        },
        required: ["component"],
      },
      annotations: { title: "Convert to sub-assembly" },
    },
    run: convertTool,
  },
  {
    spec: {
      name: "reserve_envelope",
      description:
        "Active part (a skeleton): declares a body as the reserved place of a future part or sub-assembly (\"Place of <name>\"), with an optional person in charge and note. " +
        "In the assembly the envelope then shows under the skeleton as a node to detail (detail_envelope). Calling it again on the same body updates it.",
      input_schema: {
        type: "object",
        properties: {
          body: { type: "string", description: "Body: index (0 = first), id or name (default: the selected or only body)" },
          name: { type: "string", description: "Name of the future part or sub-assembly (e.g. \"Motor\")" },
          owner: { type: "string", description: "Optional person in charge (free text)" },
          note: { type: "string", description: "Optional note" },
        },
        required: ["name"],
      },
      annotations: { title: "Reserve an envelope" },
    },
    run: reserveTool,
  },
  {
    spec: {
      name: "detail_envelope",
      description:
        "Active assembly: details a reserved envelope of a skeleton. kind part (default): new part named after the envelope, with a Derive feature of the published interfaces " +
        "of the skeleton (planes to sketch on, parameters), inserted at the origin of the skeleton. kind subassembly: new sub-assembly whose local skeleton derives those interfaces " +
        "and publishes them again (cascading skeletons), inserted the same way. volume true: the body of the envelope is derived too (body mode) as the starting " +
        "body of the part (exact copy that follows the skeleton), or as the body of the local skeleton. Once detailed, the envelope is drawn as wire.",
      input_schema: {
        type: "object",
        properties: {
          envelope: { type: "string", description: "Envelope: name (\"Motor\"), interface name or id" },
          kind: { type: "string", enum: ["part", "subassembly"], description: "part (default) or subassembly" },
          volume: { type: "boolean", description: "Start from the volume of the envelope (derived body, default false)" },
          skeleton: { type: "string", description: "Optional skeleton occurrence (id or name) when several skeletons have envelopes" },
        },
        required: ["envelope"],
      },
      annotations: { title: "Detail an envelope" },
    },
    run: detailTool,
  },
];

/** Menus, dialogs and AI tools of the part ↔ sub-assembly conversion and of the reserved envelopes. */
export function registerCollab(): void {
  contribute("dialogs", { id: "convert-sub", component: ConvertDialog });
  contribute("dialogs", { id: "convert-sub-report", component: ConvertReportPanel });
  contribute("dialogs", { id: "envelope", component: EnvelopeDialog });
  contribute("componentMenuItems", {
    id: "convert-sub",
    items: (id) => [
      ...(convertRefusal(id) === null ? [{ label: `${t("cvt.menu")}…`, run: () => openConvertDialog(id) }] : []),
      ...(canMerge(id) ? [{ label: t("cvt.mergeMenu"), run: () => void mergeOccurrence(id) }] : []),
    ],
  });
  contribute("bodyMenuItems", { id: "envelope", items: envelopeBodyItems });
  for (const tool of COLLAB_AI_TOOLS) contribute("aiTools", { id: tool.spec.name, spec: tool.spec, run: tool.run });
}
