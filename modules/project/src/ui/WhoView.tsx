import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { activeKind } from "@app/workspace.ts";
import { hueColor } from "../engine/index.ts";
import { Avatar } from "./Badges.tsx";
import { date } from "./ProjectPane.tsx";
import { project } from "./store.ts";
import { hoveredHolder, toggleWho, who, whoLegend, whoShown } from "./who-store.ts";
import { tt } from "./texts.ts";

/**
 * « Who works on what », in the 3D view of an assembly (toggle of the view tools, legend, label of the hovered
 * occurrence) and in the Members view of the Project tab (each person and what they took, the free documents).
 */

const ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
    <circle cx="8" cy="8" r="3" />
    <path d="M2.5 19c.6-3.3 2.7-5 5.5-5s4.9 1.7 5.5 5" />
    <path d="M14 6.5 18 4.5l4 2v4.5l-4 2-4-2z" fill="currentColor" fill-opacity=".25" />
  </svg>
);

const inAssembly = () => !!project() && activeKind() === "assembly";

/** Button of the view tools: tints the occurrences by person. */
export function WhoToggle() {
  return (
    <Show when={inAssembly()}>
      <button classList={{ pressed: whoShown() }} aria-pressed={whoShown()} title={tt("who.toggleTitle")} data-testid="prj-who-toggle" onClick={toggleWho}>
        {ICON}
        {tt("who.short")}
      </button>
    </Show>
  );
}

/** Text of the label of a hovered occurrence (« Alice is on it — redoing the holes »). */
export function holderText(h: { by: string; me: boolean; dormant: boolean; message: string }): string {
  const head = h.dormant ? tt("who.hoverDormant").replace("{user}", h.by) : h.me ? tt("who.hoverMe") : tt("who.hover").replace("{user}", h.by);
  return h.message ? `${head} — ${h.message}` : head;
}

/** Legend of the tinted view and label of the hovered occurrence. */
export function WhoOverlay() {
  const [pos, setPos] = createSignal({ x: 0, y: 0 });
  const move = (e: PointerEvent) => setPos({ x: e.clientX, y: e.clientY });
  onMount(() => window.addEventListener("pointermove", move, { passive: true }));
  onCleanup(() => window.removeEventListener("pointermove", move));
  return (
    <Show when={inAssembly()}>
      <Show when={hoveredHolder()}>
        {(h) => (
          <div class="prj-who-label" classList={{ dormant: h().dormant }} data-testid="prj-who-label" style={{ left: `${pos().x + 14}px`, top: `${pos().y + 16}px` }}>
            <Avatar name={h().by} dormant={h().dormant} title={h().by} />
            <span>
              <strong>{h().docName}</strong> · {holderText(h())}
            </span>
          </div>
        )}
      </Show>
      <Show when={whoShown()}>
        <div class="prj-who-legend" data-testid="prj-who-legend" role="list" aria-label={tt("who.title")}>
          <div class="prj-who-legend-title">{tt("who.title")}</div>
          <For each={whoLegend()} fallback={<div class="prj-hint">{tt("who.noneHere")}</div>}>
            {(e) => (
              <div class="prj-who-legend-row" role="listitem" data-by={e.by ?? ""} classList={{ free: !e.by }}>
                <span class="prj-who-swatch" style={{ background: e.by ? hueColor(e.hue, e.docs === e.dormant) : "#c3c7ce" }} />
                <span class="prj-who-name">
                  {e.by ?? tt("who.nobody")}
                  <Show when={e.me}>
                    {" "}
                    <em>({tt("who.you")})</em>
                  </Show>
                  <Show when={e.dormant}>
                    {" "}
                    <em class="prj-who-zz">({e.dormant === e.docs ? tt("who.dormant") : tt("who.dormantCount").replace("{n}", String(e.dormant))})</em>
                  </Show>
                </span>
                <span class="prj-who-count">{e.docs}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
    </Show>
  );
}

/** Members view: each person and what they took (a click shows the document in the Architecture view), the free ones apart. */
export function WhoSection(p: { onPick: (docId: string) => void }) {
  return (
    <div class="prj-who" data-testid="prj-who">
      <h4>{tt("who.title")}</h4>
      <ul class="prj-who-people">
        <For each={who().people}>
          {(person) => (
            <li data-person={person.name}>
              <div class="prj-who-person">
                <span class="prj-who-swatch" style={{ background: hueColor(person.hue) }} />
                <strong>{person.name}</strong>
                <Show when={person.me}>
                  <em class="prj-hint">({tt("who.you")})</em>
                </Show>
                <span class="prj-hint">{person.docs.length ? tt("who.count").replace("{n}", String(person.active)) : tt("who.nothing")}</span>
              </div>
              <Show when={person.docs.length}>
                <ul class="prj-who-docs">
                  <For each={person.docs}>
                    {(d) => (
                      <li classList={{ dormant: d.dormant }} data-doc={d.docId}>
                        <button class="link-btn" title={tt("who.openTitle")} onClick={() => p.onPick(d.docId)}>
                          {d.name}
                        </button>
                        <Show when={d.message}>
                          <span class="prj-who-msg">« {d.message} »</span>
                        </Show>
                        <span class="prj-hint" title={date(d.since)}>
                          {tt(d.sinceDays < 1 ? "who.sinceToday" : "who.since").replace("{days}", String(d.sinceDays))}
                        </span>
                        <Show when={d.dormant}>
                          <span class="prj-chip prj-who-asleep">{tt("who.dormant")}</span>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <div class="prj-who-free" data-testid="prj-who-free">
        <strong>{tt("who.free")}</strong> <span class="prj-chip">{who().free.length}</span>
        <Show when={who().free.length}>
          <span class="prj-hint">
            {" "}
            {who()
              .free.slice(0, 8)
              .map((d) => d.name)
              .join(", ")}
            {who().free.length > 8 ? "…" : ""}
          </span>
        </Show>
      </div>
    </div>
  );
}
