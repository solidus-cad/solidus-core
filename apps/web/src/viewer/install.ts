/**
 * « Add to Home Screen » banner of the viewer mode (InstallBanner.tsx): which one to show, if any.
 *  - iOS Safari, page not yet installed: the two steps (Share icon, then « Add to Home Screen »), Safari having no
 *    install prompt of its own;
 *  - Android Chrome (and the browsers that send `beforeinstallprompt`): one button that opens the browser's prompt;
 *  - nothing in the Capacitor application, once installed (standalone), or after the user closed the banner.
 */

export interface InstallEnv {
  userAgent: string;
  maxTouchPoints?: number;
  /** display-mode: standalone, or navigator.standalone (iOS). */
  standalone: boolean;
  capacitor: boolean;
  /** The banner was closed before (remembered in localStorage). */
  dismissed: boolean;
  /** A `beforeinstallprompt` event was received and kept. */
  canPrompt: boolean;
}

export type InstallHint = "ios" | "prompt" | null;

export const INSTALL_DISMISSED_KEY = "cad.viewer.installDismissed";

/** Safari on iPhone / iPad (iPadOS presents itself as a Mac with a touch screen); not the in-app browsers. */
export function isIosSafari(ua: string, maxTouchPoints = 0): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  if (!ios || !/Safari\//.test(ua)) return false;
  // Chrome, Firefox, Edge, Opera on iOS and the webviews of social apps: Safari's share sheet is not where we say.
  return !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|FBAN|FBAV|Instagram|Line\//.test(ua);
}

export function installHint(env: InstallEnv): InstallHint {
  if (env.capacitor || env.standalone || env.dismissed) return null;
  if (env.canPrompt) return "prompt";
  if (isIosSafari(env.userAgent, env.maxTouchPoints)) return "ios";
  return null;
}
