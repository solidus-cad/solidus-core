import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n.ts";
import { bodyHidden, bodyKind, bodyName, setViewBodyVisibility, state } from "../store.ts";
import { activeKind, locateComponent, occurrenceLabel, setViewVisibility, viewHidden, ws } from "../workspace.ts";
import { isolateMap, showAllMap, toggledMap } from "./visibility.ts";

/**
 * Tree of the viewer mode: top-level occurrences of the assembly, or bodies of the part, each with its eye; Isolate
 * and Show all. The visibility chosen here lasts for the session only (viewer/visibility.ts), never in the document.
 */

const [asmMap, setAsmMap] = createSignal<ReadonlyMap<string, boolean>>(new Map());
const [bodyMap, setBodyMap] = createSignal<ReadonlyMap<string, boolean>>(new Map());

function applyAsm(m: ReadonlyMap<string, boolean>): void {
  setAsmMap(m);
  setViewVisibility(m);
}
function applyBodies(m: ReadonlyMap<string, boolean>): void {
  setBodyMap(m);
  setViewBodyVisibility(m);
}

/** Back to the documents' own visibility (another document shown). */
export function resetViewerVisibility(): void {
  if (asmMap().size) applyAsm(new Map());
  if (bodyMap().size) applyBodies(new Map());
}

const Eye = (p: { off: boolean }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
    <Show when={!p.off} fallback={<path d="M4 20 20 4" />}>
      <circle cx="12" cy="12" r="2.8" />
    </Show>
  </svg>
);

function Row(p: { name: string; icon: string; hidden: boolean; onToggle: () => void; onIsolate: () => void; onLocate?: () => void }) {
  return (
    <li class="vw-row" classList={{ off: p.hidden }}>
      <button class="vw-row-name" onClick={() => p.onLocate?.()} disabled={!p.onLocate}>
        <span class="vw-row-icon">{p.icon}</span>
        {p.name}
      </button>
      <button class="vw-chip" onClick={p.onIsolate}>
        {t("vw.isolate")}
      </button>
      <button class="vw-eye" aria-pressed={!p.hidden} title={p.hidden ? t("asm.show") : t("asm.hide")} aria-label={`${p.hidden ? t("asm.show") : t("asm.hide")} ${p.name}`} onClick={p.onToggle}>
        <Eye off={p.hidden} />
      </button>
    </li>
  );
}

export function ViewerTree() {
  const components = () => ws.asm?.components ?? [];
  const asmKeys = () => components().map((c) => c.id);
  const asmHidden = (id: string) => viewHidden(id) ?? !!components().find((c) => c.id === id)?.hidden;
  const bodies = () => state.bodies;

  return (
    <div class="vw-tree">
      <div class="vw-actions">
        <button
          class="btn"
          onClick={() => (activeKind() === "assembly" ? applyAsm(showAllMap(asmKeys())) : applyBodies(showAllMap(bodies())))}
        >
          {t("vw.showAll")}
        </button>
        <Show when={(activeKind() === "assembly" ? asmMap() : bodyMap()).size > 0}>
          <button class="btn" onClick={() => (activeKind() === "assembly" ? applyAsm(new Map()) : applyBodies(new Map()))}>
            {t("vw.resetVisibility")}
          </button>
        </Show>
      </div>
      <Show
        when={activeKind() === "assembly"}
        fallback={
          <Show when={bodies().length > 0} fallback={<p class="vw-hint">{state.doc.name}</p>}>
            <ul class="vw-list">
              <For each={bodies()}>
                {(id) => (
                  <Row
                    name={bodies().length === 1 ? state.doc.name : bodyName(id)}
                    icon={bodyKind(id) === "surface" ? "◇" : bodyKind(id) === "mesh" ? "◬" : "◆"}
                    hidden={bodyHidden(id)}
                    onToggle={() => applyBodies(toggledMap(bodyMap(), id, bodyHidden(id)))}
                    onIsolate={() => applyBodies(isolateMap(bodies(), id))}
                  />
                )}
              </For>
            </ul>
          </Show>
        }
      >
        <ul class="vw-list">
          <For each={components()}>
            {(c) => (
              <Row
                name={occurrenceLabel(c.id)}
                icon={c.assemblyId ? "⧉" : "◇"}
                hidden={asmHidden(c.id)}
                onToggle={() => applyAsm(toggledMap(asmMap(), c.id, asmHidden(c.id)))}
                onIsolate={() => applyAsm(isolateMap(asmKeys(), c.id))}
                onLocate={() => locateComponent(c.id)}
              />
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
