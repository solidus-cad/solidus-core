import { createSignal } from "solid-js";
import { runtimeConfig } from "./desktop.ts";
import { activeGrant } from "./license.ts";

/**
 * Product name and read-only state. The core is always "cadycam" and editable; a module (editions of the official
 * builds) may rename the product and make the application read-only (no license after a trial…).
 */

/**
 * "cadycam" on the desktop and on the web, as the name of the installed application (productName of
 * apps/desktop/src-tauri/tauri.conf.json, window title); the version is shown apart (About).
 */
export function defaultProductName(_version = runtimeConfig.desktop?.version): string {
  return "cadycam";
}

const [productName, setProductName] = createSignal(defaultProductName());
/** Product name (menu bar, dialogs). */
export { productName, setProductName };

let source: () => boolean = () => false;
let notify: () => void = () => undefined;

/** Plugged by a module: read-only state (reactive) and explanation shown when an edit is refused. */
export function setReadOnlySource(isReadOnly: () => boolean, onRefused: () => void): void {
  source = isReadOnly;
  notify = onRefused;
}

/**
 * Read-only application (reactive). A contextual grant (official project of the team, license.ts) lifts it for the
 * documents of its context: the license does not limit what can be done there.
 */
export const readOnly = (): boolean => source() && !activeGrant();

/**
 * Guard of the edit entry points (history commits, feature editing, saving): true, and the reason is shown, when the
 * application is read-only or the document is locked (`docId`: default, the document being edited); the caller then
 * does nothing.
 */
export function editBlocked(docId?: string): boolean {
  if (readOnly()) {
    notify();
    return true;
  }
  return docBlocked(docId);
}

// --- Per-document lock (versioned project, vault modules) ------------------------------------------------------

interface DocLockSource {
  lockOf: (docId?: string) => string | null;
  onRefused: (reason: string) => void;
}
const docLocks: DocLockSource[] = [];

/**
 * Plugged by a module: reason why a document cannot be modified (read-only copy of a published version, released
 * revision…), null if it can. Without `docId`, the document being edited (active document, or the part edited in
 * place). `onRefused` shows the reason when an edit is refused. Several modules may plug a source: the first reason
 * wins.
 */
export function setDocLockSource(lockOf: (docId?: string) => string | null, onRefused: (reason: string) => void): void {
  docLocks.push({ lockOf, onRefused });
}

/** Reason why the document cannot be modified (reactive when the sources are), null if it can. */
export function docLockReason(docId?: string): string | null {
  for (const s of docLocks) {
    const r = s.lockOf(docId);
    if (r) return r;
  }
  return null;
}

/** Like `editBlocked`, for the per-document locks only. */
export function docBlocked(docId?: string): boolean {
  for (const s of docLocks) {
    const r = s.lockOf(docId);
    if (r) {
      s.onRefused(r);
      return true;
    }
  }
  return false;
}
