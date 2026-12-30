import { ask } from "../components/Dialog.tsx";
import { t } from "../i18n.ts";
import { setMessage } from "../store.ts";
import { currentDevice, isOutOfMemory, memoryLimits, memoryRisk, type LoadSize } from "./memoryGuard.ts";

/**
 * Interface of the memory guard (memoryGuard.ts): the warning before a large load, and the messages shown when the
 * kernel or the 3D view gives up for lack of memory.
 */

const mb = (b: number) => Math.round(b / (1024 * 1024));

/** True to go on: nothing risky, or the user chose to open it anyway. */
export async function confirmLoad(load: LoadSize): Promise<boolean> {
  const device = currentDevice();
  const risk = memoryRisk(device, load);
  if (!risk) return true;
  const lim = memoryLimits(device)!;
  const text =
    risk === "bytes"
      ? t("vw.memBytes").replace("{size}", String(mb(load.bytes))).replace("{limit}", String(mb(lim.bytes)))
      : t("vw.memParts").replace("{parts}", String(load.parts)).replace("{limit}", String(lim.parts));
  const choice = await ask(t("vw.memTitle"), text, [
    { id: "cancel", label: t("vw.cancel") },
    { id: "open", label: t("vw.memOpen"), primary: true },
  ], "cancel");
  return choice === "open";
}

/** Message for an error while opening: lack of memory has its own. */
export function openErrorMessage(e: unknown, fallback: string): string {
  return isOutOfMemory(e) ? t("vw.oom") : fallback;
}

let watching = false;

/**
 * Viewer mode: kernel aborts from lack of memory (uncaught errors, rejected promises) and a lost WebGL context get a
 * clear message instead of a frozen or blank view.
 */
export function watchMemoryFailures(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const onError = (e: unknown) => {
    if (isOutOfMemory(e)) setMessage(t("vw.oom"));
  };
  window.addEventListener("error", (ev) => onError(ev.error ?? ev.message));
  window.addEventListener("unhandledrejection", (ev) => onError(ev.reason));
  // webglcontextlost does not bubble: caught on its way down (capture phase).
  window.addEventListener("webglcontextlost", () => setMessage(t("vw.glLost")), true);
}
