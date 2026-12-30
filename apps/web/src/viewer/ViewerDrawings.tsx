import { For } from "solid-js";
import { t } from "../i18n.ts";
import { activate, ws } from "../workspace.ts";
import { openViewerTab } from "./tabs.ts";

/**
 * Drawings of the viewer mode: the drawings opened (a share sent with its drawing, a project document); a tap shows
 * the sheet, whose page tabs switch sheets (drawing module, read-only in this mode).
 */
export function ViewerDrawings() {
  const drawings = () => ws.entries.filter((e) => e.kind === "drawing");
  return (
    <ul class="vw-list">
      <For each={drawings()}>
        {(d) => (
          <li class="vw-row" classList={{ active: d.id === ws.activeId }}>
            <button
              class="vw-row-name"
              onClick={() => {
                activate(d.id);
                openViewerTab(null);
              }}
            >
              <span class="vw-row-icon">▤</span>
              {d.name}
            </button>
          </li>
        )}
      </For>
      <li class="vw-hint">{t("vw.drawingsHint")}</li>
    </ul>
  );
}
