import { createSignal, For, Show } from "solid-js";
import { setMessage } from "../store.ts";
import { t, uiLang } from "../i18n.ts";
import { openFile } from "./documents.ts";
import { docFs } from "./fs.ts";
import { basename, dirname } from "./path.ts";
import { forgetRecent, RECENT_KINDS, recentFiles, recentKind, togglePinned, type RecentFile } from "./recent.ts";
import type { TKey } from "../i18n.ts";
import { openContextMenu } from "../components/ContextMenu.tsx";
import { templateFromPath } from "./templates.ts";

/** Recent files as cards with their thumbnail (File › Open recent, Home tab): pinned first, then by kind or all together. */

/** Display: one row per kind of file (default), or all the recent files together. Kept on this computer. */
type Mode = "kinds" | "all";
const MODE_KEY = "cad.recentMode";
const [mode, setModeRaw] = createSignal<Mode>(localStorage.getItem(MODE_KEY) === "all" ? "all" : "kinds");
export { mode as recentMode };
export const setRecentMode = (m: Mode) => {
  setModeRaw(m);
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* storage unavailable */
  }
};

const PIN_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-1 6 4 4H6l4-4z"/><path d="M12 14v6"/></svg>';

function ago(when: number): string {
  const s = (when - Date.now()) / 1000;
  const fmt = new Intl.RelativeTimeFormat(uiLang(), { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 7],
    ["week", 4.35],
    ["month", 12],
    ["year", Infinity],
  ];
  let v = s;
  for (const [unit, n] of steps) {
    if (Math.abs(v) < n) return fmt.format(Math.round(v), unit);
    v /= n;
  }
  return "";
}

/** Web: entry from another project folder than the current one (its path does not resolve here). */
const elsewhere = (e: RecentFile) => docFs.kind !== "desktop" && docFs.rootName() !== null && e.root !== docFs.rootName();

/** "By kind / All" switch, shared by every list of recent files (choice kept on this computer). */
export function RecentModeSwitch() {
  return (
    <div class="recent-mode" role="radiogroup" aria-label={t("recent.display")}>
      <button role="radio" aria-checked={mode() === "kinds"} classList={{ active: mode() === "kinds" }} onClick={() => setRecentMode("kinds")}>
        {t("recent.byKind")}
      </button>
      <button role="radio" aria-checked={mode() === "all"} classList={{ active: mode() === "all" }} onClick={() => setRecentMode("all")}>
        {t("recent.all")}
      </button>
    </div>
  );
}

/** Pinned files, then the others by kind or all together. `onOpen` runs before a file opens (closes the caller). */
export function RecentList(props: { onOpen?: () => void; empty?: string }) {
  const pick = async (e: RecentFile) => {
    if (elsewhere(e)) return;
    if (!(await docFs.ensureRoot())) return;
    if (docFs.kind !== "desktop" && e.root !== docFs.rootName()) return setMessage(t("recent.otherFolder").replace("{name}", e.root ?? ""));
    if (!(await docFs.exists(e.path))) {
      forgetRecent(e);
      return setMessage(t("recent.missing").replace("{name}", basename(e.path)));
    }
    props.onOpen?.();
    await openFile(e.path);
  };
  /** Template from a recent file: same checks as an opening, the file itself is not opened in a tab. */
  const addTemplate = async (e: RecentFile) => {
    if (!(await docFs.ensureRoot())) return;
    if (docFs.kind !== "desktop" && e.root !== docFs.rootName()) return setMessage(t("recent.otherFolder").replace("{name}", e.root ?? ""));
    if (!(await docFs.exists(e.path))) {
      forgetRecent(e);
      return setMessage(t("recent.missing").replace("{name}", basename(e.path)));
    }
    await templateFromPath(e.path);
  };
  const pinned = () => recentFiles().filter((e) => e.pinned);
  const others = () => recentFiles().filter((e) => !e.pinned);
  const Card = (p: { e: RecentFile }) => {
    const e = p.e;
    return (
      <li
        class="recent-card"
        classList={{ disabled: elsewhere(e), pinned: !!e.pinned }}
        onContextMenu={(ev) =>
          openContextMenu(ev, [
            { label: t("recent.open"), run: () => void pick(e) },
            ...(elsewhere(e) ? [] : [{ label: t("tpl.add"), run: () => void addTemplate(e) }]),
            { label: t(e.pinned ? "recent.unpin" : "recent.pin"), run: () => togglePinned(e) },
            { label: t("recent.remove"), run: () => forgetRecent(e) },
          ])
        }
      >
        <button class="recent-open" disabled={elsewhere(e)} title={e.path} onClick={() => void pick(e)}>
          <span class="recent-thumb">
            <Show when={e.thumb} fallback={<span class="recent-ext">{e.path.slice(e.path.lastIndexOf(".") + 1)}</span>}>
              <img src={e.thumb} alt="" draggable={false} />
            </Show>
          </span>
          <span class="recent-name">{e.name}</span>
          <span class="recent-meta">
            {elsewhere(e) ? t("recent.otherFolder").replace("{name}", e.root ?? "") : (dirname(e.path) || e.root || "") + " · " + ago(e.when)}
          </span>
        </button>
        <button
          class="recent-pin"
          classList={{ on: !!e.pinned }}
          title={t(e.pinned ? "recent.unpin" : "recent.pin")}
          aria-label={t(e.pinned ? "recent.unpin" : "recent.pin")}
          aria-pressed={!!e.pinned}
          onClick={() => togglePinned(e)}
          innerHTML={PIN_ICON}
        />
        <button class="recent-remove" title={t("recent.remove")} aria-label={t("recent.remove")} onClick={() => forgetRecent(e)}>
          ×
        </button>
      </li>
    );
  };
  return (
    <Show when={recentFiles().length} fallback={<p class="recent-empty">{props.empty ?? t("recent.empty")}</p>}>
      <div class="recent-body">
        <Show when={pinned().length}>
          <h3 class="recent-section">{t("recent.pinned")}</h3>
          <ul class="recent-row">
            <For each={pinned()}>{(e) => <Card e={e} />}</For>
          </ul>
        </Show>
        <Show
          when={mode() === "kinds"}
          fallback={
            <Show when={others().length}>
              <Show when={pinned().length}>
                <h3 class="recent-section">{t("recent.title")}</h3>
              </Show>
              <ul class="recent-grid">
                <For each={others()}>{(e) => <Card e={e} />}</For>
              </ul>
            </Show>
          }
        >
          <For each={RECENT_KINDS.filter((k) => others().some((e) => recentKind(e) === k))}>
            {(k) => (
              <>
                <h3 class="recent-section">{t(`recent.kind.${k}` as TKey)}</h3>
                <ul class="recent-row">
                  <For each={others().filter((e) => recentKind(e) === k)}>{(e) => <Card e={e} />}</For>
                </ul>
              </>
            )}
          </For>
        </Show>
      </div>
    </Show>
  );
}
