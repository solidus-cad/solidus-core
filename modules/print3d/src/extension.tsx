import { createEffect, createRoot, on } from "solid-js";
import { defineExtension } from "@solidus-cad/sdk";
import { contribute, registerBodyHider } from "@app/host.ts";
import { measure, registerMeasureTool } from "@app/measure.ts";
import { toolRegistry } from "@app/plugins/tools.ts";
import { bindPrint } from "./ui/display.ts";
import { PRINT_ICON } from "./ui/icons.ts";
import { PrintPanel } from "./ui/PrintPanel.tsx";
import { followPart, openPrint, printOn, resetPrint, TOOL_ID } from "./ui/session.ts";
import { pt } from "./texts.ts";

/**
 * 3D printing module (open, free): "3D printing" group of the Tools tab, in a part. Orientation on the build plate
 * (a fixed list of candidates measured with plain rules, or a face clicked), overhang map and support estimate, thin
 * walls and small holes, 3MF export of the plate (orientation, millimeters, color, copies) and opening in a slicer
 * found on the desktop, simple lattice infill as a print mesh. It only reads the part: nothing is saved in it.
 */
export default defineExtension({
  id: "org.solidus.print3d",
  activate() {
    followPart();
    // Tool of the Tools workbench: its settings and results in the measurement panel, made wider.
    registerMeasureTool({ id: TOOL_ID, title: () => pt("bench"), panel: PrintPanel, panelClass: "print3d-panel" });
    if (typeof document !== "undefined") {
      const style = document.createElement("style");
      style.textContent = ".section-panel.measure-panel.print3d-panel { width: 340px; top: 40px; }";
      document.head.append(style);
    }
    toolRegistry.add({
      id: TOOL_ID,
      group: "print3d",
      groupLabel: () => pt("bench"),
      order: 10,
      label: () => pt("tool"),
      title: () => pt("toolHint"),
      icon: PRINT_ICON,
      docKinds: ["part"],
      pressed: () => measure.on && measure.tool === TOOL_ID,
      run: openPrint,
    });
    createRoot(() => createEffect(on(printOn, (now, before) => before && !now && resetPrint(), { defer: true })));
    // The part is drawn again on the plate by the module, colored by the analysis.
    registerBodyHider(printOn);
    contribute("viewerBinders", { id: "print3d.bind", bind: bindPrint });
  },
});
