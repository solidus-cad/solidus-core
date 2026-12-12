import { defineExtension } from "@solidus-cad/sdk";
import { pluginFeatureTypes } from "@app/plugins/features.ts";
import { toolRegistry } from "@app/plugins/tools.ts";
import { beginFeature } from "@app/store.ts";
import { GEAR_ICONS } from "./ui/icons.ts";
import { BEVEL, BEVEL_DEF, buildBevel, buildRack, buildSpur, PLUGIN_ID, RACK, RACK_DEF, SPUR, SPUR_DEF } from "./ui/features.ts";
import { gt } from "./ui/i18n.ts";

/**
 * Gears module (free, no license): parametric features (straight or helical spur gear, rack,
 * simplified bevel gear) created from the Gears group of the Tools tab (just before Calculations) in a part. The features go through the plugin
 * feature registry: property panel with preview, re-editing and a geometric recipe interpreted by the kernel.
 */
export default defineExtension({
  id: PLUGIN_ID,
  activate() {
    const version = "0.1.0";
    for (const [def, build] of [
      [SPUR_DEF, buildSpur],
      [RACK_DEF, buildRack],
      [BEVEL_DEF, buildBevel],
    ] as const)
      pluginFeatureTypes.add({ id: def.type, pluginId: PLUGIN_ID, version, definition: def, build: async (values) => build(values) });

    // Small stacked buttons of the Tools tab, own "Gears" group just before Calculations (belt, cable chain…). The first one keeps the id
    // "gears" (the "Coming soon" placeholder of builds without the module); hover previews: keys "tool.<id>".
    const buttons = [
      { id: "gears", label: "spur", title: "spurHint", icon: GEAR_ICONS.spur, run: () => beginFeature(SPUR) },
      { id: "gears.rack", label: "rack", title: "rackHint", icon: GEAR_ICONS.rack, run: () => beginFeature(RACK) },
      { id: "gears.bevel", label: "bevel", title: "bevelHint", icon: GEAR_ICONS.bevel, run: () => beginFeature(BEVEL) },
    ] as const;
    buttons.forEach((b, i) =>
      toolRegistry.add({ id: b.id, group: "gears", groupLabel: () => gt("bench"), stacked: true, order: 10 + i, label: () => gt(b.label), title: () => gt(b.title), icon: b.icon, docKinds: ["part"], run: b.run }),
    );
  },
});
