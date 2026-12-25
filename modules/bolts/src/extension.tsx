import { createEffect, createRoot } from "solid-js";
import { defineExtension } from "@solidus-cad/sdk";
import type { MatePick, Viewer } from "@solidus-cad/viewer";
import { contribute } from "@app/host.ts";
import { pluginFeatureTypes } from "@app/plugins/features.ts";
import { toolRegistry } from "@app/plugins/tools.ts";
import { activeKind, asmLeaves, meshOf, ws } from "@app/workspace.ts";
import { holeFace, recipeOf } from "./engine/index.ts";
import { BoltPanel, fmt } from "./ui/BoltPanel.tsx";
import { BOLT_ICON, FASTENER_DEF, PLUGIN_ID, specOfValues, VERSION } from "./ui/feature.ts";
import { boltsAiTools } from "./ui/ai-tools.ts";
import { bolting, boltingOpen, isFastener, openBolting, pickHole, plan } from "./ui/session.ts";
import { bt } from "./ui/texts.ts";

/**
 * Fasteners module (open, part of the core): bolting wizard of the assemblies. A hole is clicked, the screw, washers
 * and nut are sized to it (size from the hole, length from the clamped parts), inserted and constrained; the
 * tightening torque (simplified VDI 2230) is stored on the occurrences; the bill of materials lists them by
 * standard designation. Tools tab › Assembly group.
 */
export default defineExtension({
  id: PLUGIN_ID,
  activate() {
    // Fastener parts: one re-editable feature (size, length, class) whose recipe is stored in the part.
    pluginFeatureTypes.add({ id: FASTENER_DEF.type, pluginId: PLUGIN_ID, version: VERSION, definition: FASTENER_DEF, build: async (v) => recipeOf(specOfValues(v)) });

    toolRegistry.add({
      id: "bolts",
      group: "assembly",
      order: 30,
      label: () => bt("tool"),
      title: () => bt("toolHint"),
      icon: BOLT_ICON,
      docKinds: ["assembly"],
      pressed: () => boltingOpen(),
      run: openBolting,
    });

    contribute("leftPanels", { id: "bolts.panel", when: () => boltingOpen() && !ws.sketch3d && !ws.frame && !ws.motion, component: BoltPanel });
    contribute("viewerBinders", { id: "bolts.pick", bind: bindPicking });

    // Context menu of a screw or nut placed by the wizard: its tightening torque, and the wizard.
    contribute("componentMenuItems", {
      id: "bolts.torque",
      items: (id) => {
        const f = ws.asm?.components.find((c) => c.id === id)?.fastener;
        if (!f || f.kind === "washer") return [];
        return [{ label: bt("menuTorque").replace("{t}", fmt(f.torque)).replace("{mu}", fmt(f.mu, 2)), run: openBolting }];
      },
    });

    for (const tool of boltsAiTools) contribute("aiTools", { id: tool.spec.name, spec: tool.spec, run: tool.run });
  },
});

/** Picking of the holes while the wizard is open; the holes of the plan are marked. */
function bindPicking(v: Viewer): () => void {
  return createRoot((dispose) => {
    let active = false;
    createEffect(() => {
      const on = boltingOpen() && activeKind() === "assembly";
      if (on) {
        active = true;
        v.setMatePicking(
          (key, kind) => kind === "axis" && !isFastener(key),
          (p: MatePick) => {
            if (p.element === "face") pickHole(p.key, p.index);
          },
        );
      } else if (active) {
        active = false;
        v.setMatePicking(null);
        v.setMateMarks([]);
      }
    });
    createEffect(() => {
      if (!boltingOpen()) return;
      void bolting.pick;
      const p = plan();
      const marks: MatePick[] = [];
      if (p.status === "ok")
        for (const h of p.holes) {
          const leaf = asmLeaves().find((l) => l.key === h.key);
          const mesh = leaf && meshOf(leaf.partId);
          const hole = mesh && holeFace(mesh, h.face);
          if (hole) marks.push({ key: h.key, element: "face", index: h.face, geom: { kind: "axis", p: hole.p, d: hole.d } });
        }
      v.setMateMarks(marks);
    });
    return dispose;
  });
}
