import type { DisplayMode } from "@solidus-cad/viewer";
import { t } from "../i18n.ts";
import { setDisplayMode, state } from "../store.ts";

/** Modes the button goes through, in order (hidden lines: View menu only, the button then returns to the first). */
const CYCLE: DisplayMode[] = ["shadedEdges", "shaded", "wireframe"];

const next = (m: DisplayMode): DisplayMode => CYCLE[(CYCLE.indexOf(m) + 1) % CYCLE.length]!;

/** Cube drawn in the current mode: faces shaded with edges, shaded without edges, or edges only (hidden ones dashed). */
function ModeIcon(props: { mode: DisplayMode }) {
  const faces = () => props.mode === "shadedEdges" || props.mode === "shaded";
  const edges = () => props.mode !== "shaded";
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
      {faces() && (
        <>
          <path d="M12 3 20 7.5 12 12 4 7.5z" fill="currentColor" opacity=".25" stroke="none" />
          <path d="M4 7.5 12 12v9l-8-4.5z" fill="currentColor" opacity=".7" stroke="none" />
          <path d="M20 7.5 12 12v9l8-4.5z" fill="currentColor" opacity=".45" stroke="none" />
        </>
      )}
      {edges() && <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9zM4 7.5 12 12l8-4.5M12 12v9" />}
      {props.mode === "wireframe" && <path d="M4 16.5 12 12M12 3v9" stroke-dasharray="1.5 1.5" opacity=".6" />}
    </svg>
  );
}

/** Button next to the section one: shaded with edges → shaded → wireframe. */
export function DisplayModeButton() {
  const label = () => `${t(`mode.${state.displayMode}`)} → ${t(`mode.${next(state.displayMode)}`)}`;
  return (
    <button class="display-mode" title={label()} aria-label={label()} data-mode={state.displayMode} onClick={() => setDisplayMode(next(state.displayMode))}>
      <ModeIcon mode={state.displayMode} />
    </button>
  );
}
