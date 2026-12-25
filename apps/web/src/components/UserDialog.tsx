import { createSignal, For, Show } from "solid-js";
import { setLang, t, UI_LANGS, uiLang, type UiLang } from "../i18n.ts";
import { setUserName, userName } from "../profile.ts";
import { autosaveMinutes, setAutosaveMinutes } from "../docfiles/autosaveSession.ts";
import { draftingStandard, type DraftingStandard, inchFractions, lengthUnit, type LengthUnit, setDraftingStandard, setInchFractions, setLengthUnit } from "../units.ts";

/** Settings › User (also "change" under the Home tab). The name itself is first asked by the Home tab, from the second opening. */
const [mode, setMode] = createSignal<"settings" | null>(null);
const [value, setValue] = createSignal("");

export function openUserSettings(): void {
  setValue(userName());
  setMode("settings");
}

/** User name, language, units and drafting standard. */
export function UserDialog() {
  const close = () => setMode(null);
  const submit = (e: Event) => {
    e.preventDefault();
    // The name may stay empty (not asked yet): the units and language are still saved.
    if (value().trim() !== userName()) void setUserName(value());
    setMode(null);
  };
  return (
    <Show when={mode()}>
      {(_m) => (
        <div class="dialog-backdrop" onClick={close}>
          <form
            class="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("user.title")}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
            onSubmit={submit}
          >
            <h2>{t("user.title")}</h2>
            <p>{t("user.text")}</p>
            <label class="field">
              <span>{t("user.name")}</span>
              <input value={value()} onInput={(e) => setValue(e.currentTarget.value)} placeholder={t("user.placeholder")} autofocus autocomplete="name" />
            </label>
            <label class="field">
              <span>{t("user.language")}</span>
              <select value={uiLang()} onChange={(e) => setLang(e.currentTarget.value as UiLang)}>
                <For each={UI_LANGS}>{(l) => <option value={l.id}>{l.name}</option>}</For>
              </select>
            </label>
            <label class="field">
              <span>{t("units.length")}</span>
              <select value={lengthUnit()} onChange={(e) => setLengthUnit(e.currentTarget.value as LengthUnit)}>
                <option value="mm">{t("units.mm")}</option>
                <option value="in">{t("units.in")}</option>
              </select>
            </label>
            <Show when={lengthUnit() === "in"}>
              <label class="check">
                <input type="checkbox" checked={inchFractions()} onChange={(e) => setInchFractions(e.currentTarget.checked)} />
                <span>{t("units.fractions")}</span>
              </label>
            </Show>
            <label class="field">
              <span>{t("units.standard")}</span>
              <select value={draftingStandard()} onChange={(e) => setDraftingStandard(e.currentTarget.value as DraftingStandard)}>
                <option value="ISO">{t("units.std.iso")}</option>
                <option value="ASME">{t("units.std.asme")}</option>
              </select>
            </label>
            <label class="field">
              <span>{t("autosave.pref")}</span>
              <select value={String(autosaveMinutes())} onChange={(e) => setAutosaveMinutes(Number(e.currentTarget.value))}>
                <For each={[...new Set([1, 2, 5, 10, 15, 30, autosaveMinutes()].filter((m) => m > 0))].sort((a, b) => a - b)}>
                  {(m) => <option value={String(m)}>{t("autosave.every").replace("{n}", String(m))}</option>}
                </For>
                <option value="0">{t("autosave.off")}</option>
              </select>
            </label>
            <div class="dialog-actions">
              <button type="button" class="btn" onClick={close}>
                {t("prop.cancel")}
              </button>
              <button type="submit" class="btn primary">
                {t("prop.ok")}
              </button>
            </div>
          </form>
        </div>
      )}
    </Show>
  );
}
