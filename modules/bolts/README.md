# Fasteners module

Solidus **Fasteners** module, part of the open core (same license as the core). "Bolting" button of the Tools tab (Assembly group), in an assembly.

- **Bolting wizard**: click a hole. The size comes from its diameter (ISO 273 clearance hole, fine / medium / coarse series, or tap drill of the metric coarse thread); the bores of all the occurrences on the same axis give the clamped length, a counterbore (head seated at its bottom) and the kind of joint: through hole (screw + washers + ISO 4032 nut) or tapped hole (screw + washer). The screw length is rounded up to the standard series: grip + washers + nut + 2 pitches for a through bolt, grip + washer + aimed engagement (× d, never longer than the thread) for a tapped hole. The fasteners are inserted with concentric + coincident constraints, in one history entry, in a "Fasteners" group of the tree. "All identical holes of the face" bolts a hole pattern at once.
- **Tightening torques**: simplified VDI 2230 (90 % of the yield strength under tension + torsion), classes 8.8 / 10.9 / 12.9 / A2-70 / A4-80, M3 to M30, adjustable friction coefficient; the torque and the preload are stored on the occurrences of the screws and nuts (`AssemblyComponent.fastener`), shown in the panel, the context menu and the torque table.
- **Bill of materials**: one part per standard item (ISO 4762 / ISO 4017 screw, ISO 4032 nut, ISO 7089 washer), shared by all its occurrences: the BOM and the drawing BOM list them with their standard designation ("Vis CHC ISO 4762 M8×35 - 8.8") and quantity.
- **AI tools**: `add_bolts` (hole face of an occurrence) and `list_bolts`.

Simplified models (thread not modeled), as plugin features with a stored recipe: the parts open and recompute without the module.

## Usage

Built into every build of the application (`apps/web/vite-extensions.js`, `BUILTIN`).
Tests: `pnpm test` (engine + kernel), `pnpm test:e2e` (Playwright, port 5181 or `BOLTS_PORT`).
