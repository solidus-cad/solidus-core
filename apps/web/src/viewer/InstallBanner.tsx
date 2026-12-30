import { createSignal, Show } from "solid-js";
import { t } from "../i18n.ts";
import { INSTALL_DISMISSED_KEY, installHint } from "./install.ts";
import { installPrompt, isStandalone, promptInstall } from "./pwa.ts";

/**
 * « Add to Home Screen » banner of the viewer mode (decision: install.ts). iOS Safari: the two steps, with the icons the
 * user will look for; Android: a button that opens the browser's install prompt. Closed once, it stays closed.
 */

const SHARE_ICON = '<path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5v10h14V11h-1"/>';
const ADD_ICON = '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>';
const CLOSE_ICON = '<path d="m6 6 12 12M18 6 6 18"/>';

const Icon = (p: { svg: string; class?: string }) => (
  <svg class={p.class} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" innerHTML={p.svg} />
);

const readDismissed = (): boolean => {
  try {
    return localStorage.getItem(INSTALL_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
};

export function InstallBanner(props: { capacitor: boolean }) {
  const [dismissed, setDismissed] = createSignal(readDismissed());
  const hint = () =>
    installHint({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: isStandalone(),
      capacitor: props.capacitor,
      dismissed: dismissed(),
      canPrompt: !!installPrompt(),
    });
  const close = () => {
    setDismissed(true);
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    } catch {
      /* private browsing: closed for this visit only */
    }
  };
  return (
    <Show when={hint()}>
      {(h) => (
        <aside class="vw-install" role="note" aria-label={t("vw.installTitle")}>
          <img class="vw-install-logo" src="/pwa/icon-192.png" alt="" width="40" height="40" />
          <div class="vw-install-text">
            <strong>{t("vw.installTitle")}</strong>
            <Show
              when={h() === "ios"}
              fallback={
                <>
                  <span>{t("vw.installAndroid")}</span>
                  <button class="btn primary vw-install-btn" onClick={() => void promptInstall().then((ok) => ok && close())}>
                    {t("vw.install")}
                  </button>
                </>
              }
            >
              <ol class="vw-install-steps">
                <li>
                  {t("vw.installIos1")} <Icon svg={SHARE_ICON} class="vw-install-ico" />
                </li>
                <li>
                  {t("vw.installIos2")} <Icon svg={ADD_ICON} class="vw-install-ico" /> <em>{t("vw.installIosAdd")}</em>
                </li>
              </ol>
            </Show>
          </div>
          <button class="vw-icon-btn vw-install-close" title={t("vw.close")} aria-label={t("vw.close")} onClick={close}>
            <Icon svg={CLOSE_ICON} />
          </button>
        </aside>
      )}
    </Show>
  );
}
