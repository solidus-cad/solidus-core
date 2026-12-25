import { isSecondaryWindow } from "../desktop.ts";

/**
 * Window whose open documents the crash recovery keeps (recovery.ts): its label on the desktop ("main", "w-2"…), "main"
 * for the browser's main window. Additional browser windows (`?window=…`, a new value at each opening) keep nothing:
 * they could never be found again.
 */
export const recoveryWindow: string | null = (() => {
  const label = (globalThis as { __CAD_WINDOW__?: string }).__CAD_WINDOW__;
  return label ? label : isSecondaryWindow ? null : "main";
})();

/** localStorage marker: set while the recovery base holds documents of this window (read synchronously at startup). */
export const RECOVERY_MARKER = recoveryWindow === "main" || !recoveryWindow ? "cad.recovery" : `cad.recovery:${recoveryWindow}`;

export function hasRecoveryMarker(): boolean {
  if (!recoveryWindow) return false;
  try {
    return localStorage.getItem(RECOVERY_MARKER) !== null;
  } catch {
    return false;
  }
}

export function setRecoveryMarker(on: boolean): void {
  if (!recoveryWindow) return;
  try {
    if (on) localStorage.setItem(RECOVERY_MARKER, "1");
    else localStorage.removeItem(RECOVERY_MARKER);
  } catch {
    /* storage unavailable */
  }
}
