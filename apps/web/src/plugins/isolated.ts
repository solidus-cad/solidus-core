import { BOOTSTRAP } from "./sandbox.ts";

/**
 * Runs a module brought by the user (a post-processor `*.post.js`…) as a pure function, in the same isolation as
 * the plugins of unverified publishers (sandbox.ts): Worker created by a `sandbox="allow-scripts"` iframe, CSP
 * without network, blob scripts only, network and storage APIs removed from the Worker. Nothing of the
 * application is exposed: the module receives its arguments (structured copy) and returns a value.
 * The Worker is stopped after each call, or when the time limit is reached (infinite loop).
 */

export interface IsolatedOptions {
  /** Time limit (ms) for loading and running. */
  timeoutMs?: number;
}

/** Program of the Worker, injected by `toString`: self-contained. */
function isolatedMain(importModule: (url: string) => Promise<unknown>): void {
  const names = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "SharedWorker", "BroadcastChannel", "indexedDB", "caches", "WebTransport"];
  for (const n of names) {
    for (let o: object | null = self; o; o = Object.getPrototypeOf(o)) {
      try {
        if (Object.prototype.hasOwnProperty.call(o, n)) delete (o as Record<string, unknown>)[n];
      } catch {
        /* non-configurable */
      }
    }
    try {
      Object.defineProperty(self, n, { value: undefined, configurable: false, writable: false });
    } catch {
      /* already locked */
    }
  }
  /** Copy without functions (description of the default export). */
  const plain = (v: unknown, depth = 0): unknown => {
    if (depth > 8 || typeof v === "function") return undefined;
    if (Array.isArray(v)) return v.map((x) => plain(x, depth + 1));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== "function").map(([k, x]) => [k, plain(x, depth + 1)]));
    return v;
  };
  (self as unknown as { onmessage: ((e: MessageEvent) => void) | null }).onmessage = (first: MessageEvent) => {
    const port = first.ports[0];
    if (!port) return;
    port.onmessage = async (e: MessageEvent) => {
      const { code, method, args } = e.data as { code: string; method: string | null; args: unknown[] };
      try {
        const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        const mod = (await importModule(url)) as { default?: Record<string, unknown> };
        URL.revokeObjectURL(url);
        const def = mod.default;
        if (!def || typeof def !== "object") throw new Error("le module n'a pas d'export par défaut (export default { … })");
        if (method === null) return port.postMessage({ ok: true, value: plain(def), methods: Object.keys(def).filter((k) => typeof def[k] === "function") });
        const fn = def[method];
        if (typeof fn !== "function") throw new Error(`fonction ${method} absente du module`);
        const value = await (fn as (...a: unknown[]) => unknown).apply(def, args);
        port.postMessage({ ok: true, value });
      } catch (err) {
        port.postMessage({ ok: false, error: err instanceof Error ? `${err.message}${err.stack ? `\n${err.stack.split("\n").slice(1, 4).join("\n")}` : ""}` : String(err) });
      }
    };
  };
}

const WORKER_SOURCE = `(${isolatedMain.toString()})((u) => import(u));\n`;

/** Error of the isolated module (its message), or the time limit reached. */
export class IsolatedError extends Error {}

async function call<T>(code: string, method: string | null, args: unknown[], opts: IsolatedOptions): Promise<{ value: T; methods?: string[] }> {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("aria-hidden", "true");
  iframe.dataset.isolated = "";
  iframe.style.display = "none";
  iframe.srcdoc = BOOTSTRAP;
  const loaded = new Promise<void>((resolve) => iframe.addEventListener("load", () => resolve(), { once: true }));
  document.body.append(iframe);
  const channel = new MessageChannel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await loaded;
    const ms = opts.timeoutMs ?? 30_000;
    const done = new Promise<{ ok: boolean; value?: T; methods?: string[]; error?: string }>((resolve, reject) => {
      channel.port1.onmessage = (e) => resolve(e.data);
      timer = setTimeout(() => reject(new IsolatedError(`arrêté au bout de ${Math.round(ms / 1000)} s (boucle sans fin ?)`)), ms);
    });
    iframe.contentWindow!.postMessage({ source: WORKER_SOURCE }, "*", [channel.port2]);
    channel.port1.postMessage({ code, method, args });
    const r = await done;
    if (!r.ok) throw new IsolatedError(r.error ?? "erreur inconnue");
    return { value: r.value as T, ...(r.methods ? { methods: r.methods } : {}) };
  } finally {
    clearTimeout(timer);
    channel.port1.close();
    iframe.remove();
  }
}

/** Plain description of the default export of the module (its non-function fields) and the names of its functions. */
export async function describeIsolated<T = Record<string, unknown>>(code: string, opts: IsolatedOptions = {}): Promise<{ value: T; methods: string[] }> {
  const r = await call<T>(code, null, [], opts);
  return { value: r.value, methods: r.methods ?? [] };
}

/** Calls `default[method](...args)` of the module in isolation and returns its result. */
export async function runIsolated<T>(code: string, method: string, args: unknown[], opts: IsolatedOptions = {}): Promise<T> {
  return (await call<T>(code, method, args, opts)).value;
}
