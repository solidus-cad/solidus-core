import { createResource, createSignal, Show } from "solid-js";
import { invokeDesktop, isDesktop, openExternal } from "../desktop.ts";
import { t } from "../i18n.ts";

/**
 * Shown by File › Import, before the file picker, when no cadmpeg converter is found (always in the browser):
 * open formats open directly, proprietary ones need cadmpeg (an unaffiliated project), whose binary the user drops
 * in the folder shown (desktop). "Don't show again" is remembered on this machine.
 */

const CADMPEG_URL = "https://github.com/cadmpeg/cadmpeg";

const KEY = "cad.importFormats";

const hidden = (): boolean => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};

const [request, setRequest] = createSignal<((go: boolean) => void) | null>(null);

/** True to go on to the file picker (the click on "Continue" gives it the user gesture), false if cancelled. */
export function askImportFormats(): Promise<boolean> {
  if (hidden()) return Promise.resolve(true);
  request()?.(false);
  return new Promise((resolve) => setRequest(() => resolve));
}

export function ImportFormatsDialog() {
  const [hide, setHide] = createSignal(false);
  // Desktop: the folder where a dropped cadmpeg binary is picked up (asked when the dialog opens).
  const [folder] = createResource(
    () => isDesktop && request() !== null,
    () => invokeDesktop<string | null>("converter_folder").catch(() => null),
  );
  const answer = (go: boolean) => {
    const r = request();
    if (!r) return;
    if (go && hide()) {
      try {
        localStorage.setItem(KEY, "1");
      } catch {
        // storage unavailable: the dialog shows again next time
      }
    }
    setHide(false);
    setRequest(null);
    r(go);
  };
  return (
    <Show when={request()}>
      <div class="dialog-backdrop" onClick={() => answer(false)}>
        <div
          class="dialog step-import-dialog"
          role="dialog"
          aria-modal="true"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") answer(false);
          }}
        >
          <h2>{t("importFmt.title")}</h2>
          <ul class="step-import-notes">
            <li>{t("importFmt.open")}</li>
            <li>{t("importFmt.closed")}</li>
            <Show when={isDesktop} fallback={<li>{t("importFmt.desktop")}</li>}>
              <li>
                {t("importFmt.converter").replace("{exe}", navigator.userAgent.includes("Windows") ? "cadmpeg.exe" : "cadmpeg")}
                <Show when={folder()}>
                  <button
                    type="button"
                    class="import-fmt-folder"
                    title={t("importFmt.openFolder")}
                    onClick={() => void invokeDesktop("converter_folder_open").catch((e) => console.warn("dossier cadmpeg :", e))}
                  >
                    {folder()}
                  </button>
                </Show>
              </li>
            </Show>
          </ul>
          <p class="import-fmt-link">
            <a
              href={CADMPEG_URL}
              onClick={(e) => {
                e.preventDefault();
                openExternal(CADMPEG_URL);
              }}
            >
              github.com/cadmpeg/cadmpeg
            </a>
            <br />
            <span>{t("importFmt.unaffiliated")}</span>
          </p>
          <label class="check">
            <input type="checkbox" checked={hide()} onChange={(e) => setHide(e.currentTarget.checked)} />
            <span>{t("stepImp.dontShow")}</span>
          </label>
          <div class="dialog-actions">
            <button class="btn" onClick={() => answer(false)}>
              {t("ws.cancel")}
            </button>
            <button class="btn primary" ref={(el) => queueMicrotask(() => el.focus())} onClick={() => answer(true)}>
              {t("importFmt.continue")}
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
