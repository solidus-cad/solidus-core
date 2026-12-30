import { createSignal, For, Show } from "solid-js";
import { BADGE_STATES, badgeIds } from "../engine/index.ts";
import {
  allBadges,
  badgeDefs,
  badgeFilter,
  badgeLabel,
  badgeLog,
  badgeLook,
  badgesOf,
  badgeTitle,
  canDefineBadges,
  canSetBadges,
  countsByBadge,
  createBadgeDef,
  deleteBadgeDef,
  logLine,
  setBadgeFilter,
  setState,
  toggleMark,
} from "./badges-store.ts";
import { busy, project } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * Badges of a document (lot 12): pills (list of the Project panel, document banner, wiki), discreet dots (assembly
 * tree), the editor (state, markers, project badges, history), the filter of the panel and the project badges in the
 * settings. Who set a badge and when: in its tooltip.
 */

/** Badges of a document as pills (`dots`: a colored dot each, for the assembly tree). */
export function BadgePills(p: { docId: string; dots?: boolean }) {
  const list = () => {
    const v = badgesOf(p.docId);
    return [...(v.state ? [v.state] : []), ...v.marks];
  };
  return (
    <Show when={list().length}>
      <span class={p.dots ? "prj-badge-dots" : "prj-badge-pills"} data-testid={p.dots ? "prj-badge-dots" : "prj-badge-pills"}>
        <For each={list()}>
          {(b) => (
            <span
              class={p.dots ? "prj-badge-dot" : "prj-badge-pill"}
              data-badge={b.id}
              style={{ "--prj-badge": badgeLook(b.id).color }}
              title={badgeTitle(b.id, b.by, b.at)}
              aria-label={badgeLabel(b.id)}
            >
              {badgeLook(b.id).icon}
              <Show when={!p.dots}> {badgeLabel(b.id)}</Show>
            </span>
          )}
        </For>
      </span>
    </Show>
  );
}

/** Pills and a ✎ button opening the editor (banner of the document, card of the active document, wiki). */
export function BadgeBar(p: { docId: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <span class="prj-badge-bar" data-testid="prj-badge-bar">
      <BadgePills docId={p.docId} />
      <button
        class="link-btn prj-badge-edit"
        data-testid="prj-badge-edit"
        aria-expanded={open()}
        title={canSetBadges() ? tt("badge.edit") : tt("badge.readOnly")}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open());
        }}
      >
        <Show when={!badgeIds(badgesOf(p.docId)).length}>{tt("badge.title")} </Show>✎
      </button>
      <Show when={open()}>
        <BadgeEditor docId={p.docId} onClose={() => setOpen(false)} />
      </Show>
    </span>
  );
}

/** States (one at most), markers and project badges as toggles; the history of the document below. */
export function BadgeEditor(p: { docId: string; onClose: () => void }) {
  const v = () => badgesOf(p.docId);
  const off = () => busy() || !canSetBadges();
  return (
    <div
      class="prj-badge-editor"
      role="dialog"
      aria-label={tt("badge.edit")}
      data-testid="prj-badge-editor"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") p.onClose();
      }}
    >
      <Show when={!canSetBadges()}>
        <p class="prj-hint">{tt("badge.readOnly")}</p>
      </Show>
      <div class="prj-badge-group" role="radiogroup" aria-label={tt("badge.state")}>
        <strong>{tt("badge.state")}</strong>
        <For each={allBadges().states}>
          {(id) => (
            <button
              class="prj-badge-toggle"
              role="radio"
              aria-checked={v().state?.id === id}
              classList={{ on: v().state?.id === id }}
              data-badge={id}
              style={{ "--prj-badge": badgeLook(id).color }}
              disabled={off()}
              title={v().state?.id === id ? badgeTitle(id, v().state!.by, v().state!.at) : badgeLabel(id)}
              onClick={() => void setState(p.docId, id)}
            >
              {badgeLook(id).icon} {badgeLabel(id)}
            </button>
          )}
        </For>
      </div>
      <div class="prj-badge-group">
        <strong>{tt("badge.marks")}</strong>
        <For each={allBadges().marks}>
          {(id) => {
            const mark = () => v().marks.find((m) => m.id === id);
            return (
              <button
                class="prj-badge-toggle"
                aria-pressed={!!mark()}
                classList={{ on: !!mark() }}
                data-badge={id}
                style={{ "--prj-badge": badgeLook(id).color }}
                disabled={off()}
                title={mark() ? badgeTitle(id, mark()!.by, mark()!.at) : badgeLabel(id)}
                onClick={() => void toggleMark(p.docId, id)}
              >
                {badgeLook(id).icon} {badgeLabel(id)}
              </button>
            );
          }}
        </For>
      </div>
      <Show when={badgeLog(p.docId).length}>
        <details class="prj-badge-log">
          <summary>{tt("badge.history")}</summary>
          <ul>
            <For each={badgeLog(p.docId).slice(0, 15)}>{(e) => <li>{logLine(e)}</li>}</For>
          </ul>
        </details>
      </Show>
      <button class="btn" onClick={() => p.onClose()}>
        OK
      </button>
    </div>
  );
}

/** Counters by state and filter of the document list (« Dimension to check »…). */
export function BadgeFilter() {
  const total = () => project()?.documents.length ?? 0;
  const counts = () => countsByBadge();
  const options = () => [...BADGE_STATES, "none", ...allBadges().marks].filter((id) => (counts()[id] ?? 0) > 0 || badgeFilter() === id);
  return (
    <Show when={total() && options().length}>
      <div class="prj-badge-filter" data-testid="prj-badge-filter">
        <span class="prj-hint" data-testid="prj-badge-done">
          {tt("badge.done.count").replace("{done}", String(counts().done ?? 0)).replace("{total}", String(total()))}
        </span>
        <select aria-label={tt("badge.filter")} data-testid="prj-badge-filter-select" value={badgeFilter() ?? ""} onChange={(e) => setBadgeFilter(e.currentTarget.value || null)}>
          <option value="">{tt("badge.filterAll")}</option>
          <For each={options()}>
            {(id) => (
              <option value={id}>
                {id === "none" ? tt("badge.noState") : `${badgeLook(id).icon} ${badgeLabel(id)}`} ({counts()[id] ?? 0})
              </option>
            )}
          </For>
        </select>
      </div>
    </Show>
  );
}

/** Project badges in the settings: list, delete, create (owner and admins). */
export function BadgeSettings() {
  const [name, setName] = createSignal("");
  const [color, setColor] = createSignal("#2f80ed");
  return (
    <fieldset class="prj-badge-settings" data-testid="prj-badge-settings">
      <legend>{tt("badge.custom")}</legend>
      <p class="prj-hint">{tt("badge.settingsHint")}</p>
      <ul>
        <For each={badgeDefs()}>
          {(d) => (
            <li>
              <span class="prj-badge-pill" style={{ "--prj-badge": d.color }}>
                ● {d.name}
              </span>
              <Show when={canDefineBadges()}>
                <button class="link-btn" disabled={busy()} onClick={() => void deleteBadgeDef(d.id)}>
                  {tt("badge.delete")}
                </button>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={canDefineBadges()}>
        <div class="prj-row">
          <input type="text" maxLength={40} aria-label={tt("badge.newName")} placeholder={tt("badge.newName")} data-testid="prj-badge-new-name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          <input type="color" aria-label={tt("badge.newName")} value={color()} onInput={(e) => setColor(e.currentTarget.value)} />
          <button class="btn" disabled={busy() || !name().trim()} data-testid="prj-badge-create" onClick={() => void createBadgeDef(name(), color()).then((ok) => ok && setName(""))}>
            {tt("badge.create")}
          </button>
        </div>
      </Show>
    </fieldset>
  );
}
