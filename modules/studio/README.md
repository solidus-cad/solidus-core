# Studio module

cadycam **Film Studio** (free, open): turns a design into a short promotional film from a *recipe* (`.cyfilm`, JSON).
A recipe chains steps: design tools of the AI assistants (`{"tool": "add_feature", "args": {…}, "as": "f"}`, later
arguments may use `"$f.id"`), camera moves and orbits, captions and title cards, display modes, sections, exploded
views, sketches drawn by clicks, Motion studies, waits and cursor moves.

- `src/recipe.ts`: format, validation (errors with step index and JSON path), `$name.path` references.
- `src/player.ts`: timeline on a virtual clock (the clock stops while a tool computes), step executors over a `Stage`.
- `src/camera.ts`: easing, film camera (target, azimuth, elevation, framed radius) ↔ orthographic view, projection.
- `src/compose.ts`: frame compositing (theme background, 3D view, caption, title, cursor and click ripple, logo).
- `src/encode.ts`, `src/mp4.ts`, `src/webm.ts`: WebCodecs H.264 + MP4 muxer, VP9 + WebM fallback, no dependency.
- `src/stage.ts`: the stage over the application (tools, film camera applied to the viewer before each capture, display,
  section, exploded view, Motion studies, sketch preview, real spline sketches built like the spline tool).
- `src/studio.ts`: shooting (viewer capture at the output size, compositing, real-time preview or offline encoding).
- `src/ui/StudioPanel.tsx`: Tools tab › Film › **Studio**: open / edit / save a recipe with live validation, format,
  Preview, Record (progress, cancel, save of the MP4).
- `src/ai-tools.ts`: `film_validate`, `film_play`, `film_record` for the AI assistants and the MCP server.

Design tools run through the `toolRunner` of `@app/host.ts` (registered by the AI module); without it only the studio
steps play. Tests: `pnpm test` (Node), `pnpm test:e2e` (Chromium; the AI module in `../../ext/ai` or
`STUDIO_AI_EXTENSION`).

Examples (`examples/`): `flange.cyfilm` (every step kind; the panel's example), `sheet-metal.cyfilm`, `assembly-motion.cyfilm`,
`drawing.cyfilm` (needs the drawing module). `e2e/films.spec.ts` shoots them with the studio (`STUDIO_FILMS=all`,
`STUDIO_FILM_DIR`); the films and stills of the user manual (`docs/user/15-studio-de-tournage.md`) come from it.
