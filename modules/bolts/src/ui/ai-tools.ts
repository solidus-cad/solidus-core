import type { AiToolOutcome, AiToolSpec } from "@app/host.ts";
import { asmLeaves, occurrenceLabel, ws } from "@app/workspace.ts";
import { GRADES, SCREW_STANDARDS, tightening, type Grade, type ScrewStandard } from "../engine/index.ts";
import { designationOf } from "./feature.ts";
import { assemblyFasteners, bolting, closeBolting, insertBolts, openBolting, pickHole, plan, setOption } from "./session.ts";

/**
 * Tools of the AI assistants (AI tab chat, MCP server): bolting of a hole of an assembly, list of the fasteners
 * with their tightening torques.
 */

const text = (v: unknown, isError = false): AiToolOutcome => ({ content: [{ type: "text", text: JSON.stringify(v) }], ...(isError ? { isError } : {}) });

async function addBolts(a: Record<string, unknown>): Promise<AiToolOutcome> {
  if (!ws.asm) return text("the active document is not an assembly", true);
  const k = String(a.component ?? "").trim();
  const leaf = asmLeaves().find((l) => l.key === k) ?? asmLeaves().find((l) => occurrenceLabel(l.key) === k);
  if (!leaf) return text(`occurrence not found: "${k}" (see get_state)`, true);
  const m = /^face:(\d+)$/.exec(String(a.face ?? ""));
  if (!m) return text('face: "face:<i>", a hole face from list_component_topology', true);
  const wasOpen = bolting.open;
  openBolting();
  if (typeof a.screw === "string" && (SCREW_STANDARDS as readonly string[]).includes(a.screw)) setOption("standard", a.screw as ScrewStandard);
  if (typeof a.grade === "string" && (GRADES as readonly string[]).includes(a.grade)) setOption("grade", a.grade as Grade);
  if (typeof a.friction === "number" && a.friction > 0.03 && a.friction < 0.5) setOption("mu", a.friction);
  if (typeof a.washers === "boolean") {
    setOption("washerHead", a.washers);
    setOption("washerNut", a.washers);
  }
  setOption("allSimilar", a.allSimilar !== false);
  pickHole(leaf.key, Number(m[1]));
  if (a.flip === true) setOption("flip", true);
  const t0 = performance.now();
  while (plan().status === "wait" && performance.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 100));
  const p = plan();
  if (p.status !== "ok") {
    if (!wasOpen) closeBolting();
    return text(p.status === "error" ? p.message : "meshes not ready", true);
  }
  const o = bolting.options;
  const h = p.holes[0]!;
  const torque = tightening({ d: h.joint.d, grade: o.grade, mu: o.mu, head: o.standard });
  const out = {
    holes: p.holes.length,
    joint: h.joint.kind,
    size: `M${h.joint.d}`,
    grip: Math.round(h.joint.grip * 100) / 100,
    screw: designationOf({ kind: "screw", standard: o.standard, d: h.joint.d, length: h.length.length, grade: o.grade }),
    torqueNm: Math.round(torque.torque * 10) / 10,
    preloadKN: Math.round(torque.preload / 100) / 10,
    ...(h.length.warnings.length ? { warnings: h.length.warnings } : {}),
  };
  insertBolts();
  if (!wasOpen) closeBolting();
  return text(out);
}

export const boltsAiTools: { spec: AiToolSpec; run: (a: Record<string, unknown>) => Promise<AiToolOutcome> }[] = [
  {
    spec: {
      name: "add_bolts",
      description:
        "Assembly: bolts a hole. Picks the hole face of an occurrence (list_component_topology), finds the size (ISO 273 clearance or tap drill), the clamped parts along the axis and whether it is a through hole (screw + washers + nut) or a tapped hole (screw + washer); chooses the standard length, inserts the fasteners with concentric + coincident mates and stores the tightening torque (simplified VDI 2230). allSimilar (default true) bolts every identical hole of the same face.",
      input_schema: {
        type: "object",
        properties: {
          component: { type: "string", description: "Occurrence id or name of the part carrying the hole" },
          face: { type: "string", description: 'Hole face, "face:<i>"' },
          screw: { type: "string", enum: [...SCREW_STANDARDS], description: "Screw standard (default ISO 4762)" },
          grade: { type: "string", enum: [...GRADES], description: "Property class (default 8.8)" },
          friction: { type: "number", description: "Friction coefficient μ (default 0.12)" },
          washers: { type: "boolean", description: "Washers under head and nut (default true)" },
          allSimilar: { type: "boolean" },
          flip: { type: "boolean", description: "Through hole: head on the side away from the viewer" },
        },
        required: ["component", "face"],
      },
      annotations: { title: "Add bolts" },
    },
    run: addBolts,
  },
  {
    spec: {
      name: "list_bolts",
      description: "Assembly: fasteners placed by the bolting wizard, grouped by designation, with quantity and tightening torque (N·m).",
      input_schema: { type: "object", properties: {} },
      annotations: { title: "List bolts", readOnlyHint: true },
    },
    run: async () =>
      ws.asm
        ? text(assemblyFasteners().map((f) => ({ designation: f.designation, quantity: f.count, ...(f.data.kind !== "washer" ? { torqueNm: f.data.torque, mu: f.data.mu, preloadN: f.data.preload } : {}) })))
        : text("the active document is not an assembly", true),
  },
];
