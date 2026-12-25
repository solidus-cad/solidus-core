# 3D printing module

Solidus **3D printing** module, part of the open core (same license as the core). "3D printing" group of the Tools tab, in a part: the part is shown standing on the build plate, colored by the analysis, with the settings and results in the measurement panel. It only reads the part: nothing is saved in the document.

- **Orientation**: a fixed list of candidates (the six axis directions and the largest flat faces laid on the plate), each measured with the same plain rules (support volume, overhanging area, height, contact area) and sorted by the criterion chosen (least support, lowest height, largest contact); the first one is proposed, every figure is shown. "Lay a face flat": a click on a face lays it on the plate. Turn about the vertical axis.
- **Overhangs**: a face overhangs when its outward normal points down more than the critical angle allows (angle from the vertical, 45° by default: n·up < −sin α). Support volume = projected area × height straight down to the plate or to the part below (upper estimate).
- **Walls and holes**: rays from the faces into the material, the distance to the opposite face is the local thickness; cylindrical bore faces under a diameter.
- **Plate and export**: plate size, copies side by side, 3MF in millimeters with the orientation (one object, one build item per copy) and the part color. On the desktop: "Open in PrusaSlicer / UltiMaker Cura / Bambu Studio / OrcaSlicer" when the program is found in its usual install place (`apps/desktop/src-tauri/src/slicers.rs`).
- **Lattices**: the inside of the part, apart from a shell kept along its skin, replaced by a cubic, octet or approximate gyroid lattice of a given pitch and thickness; an iso-surface mesh (marching tetrahedra) for printing, exported instead of the part. The B-rep part is not changed.

No search or "smart" optimization of the orientation: a short list measured with transparent criteria, the user decides.

```
src/engine/        geometry: mesh of the part, BVH, overhangs, orientations, walls, lattices, plate layout (no UI)
src/ui/            SolidJS panel, display in the 3D view, 3MF export and slicers
src/extension.tsx  entry point: tool of the Tools tab, body hider, viewer binder
test/              unit tests of the engine (vitest)
e2e/               end-to-end test (Playwright): L part, orientation, overhang colors, 3MF read back, lattice
```

## Usage

Built into every build of the application (`apps/web/vite-extensions.js`, `BUILTIN`).
Tests: `pnpm test` (engine), `pnpm test:e2e` (Playwright, port 5182).
