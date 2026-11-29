import { createSignal } from "solid-js";
import { lang, uiLang } from "../i18n.ts";
import { libraryAccess } from "../host.ts";
import { runtimeConfig } from "../desktop.ts";

/**
 * Interest in announced features ("Coming soon" tabs, tools and modules): "I'm interested" button and "Notify me by
 * e-mail" link, sent to the server of the official builds (POST /feature-interest, POST /early-access).
 *
 * Explicit click only, anonymous: a random identifier of the installation (browser storage), no account, no document.
 * Without a server (open source build), the bubble points to the project's issues instead.
 */

const ID_KEY = "solidus.installId";
const VOTES_KEY = "solidus.soonVotes";
const COUNTS_TTL = 5 * 60_000;

function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStore(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private window: the vote is sent all the same, only the tick is not kept */
  }
}

/** Random identifier of this installation (base64url, 24 characters), drawn once. */
export function installId(): string {
  const known = readStore(ID_KEY);
  if (known && /^[A-Za-z0-9_-]{16,64}$/.test(known)) return known;
  const id = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  writeStore(ID_KEY, id);
  return id;
}

const initialVotes = (): string[] => {
  try {
    const v = JSON.parse(readStore(VOTES_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
const [votes, setVotes] = createSignal<string[]>(initialVotes());
const [counts, setCounts] = createSignal<Record<string, number> | null>(null);
let countsAt = 0;

/** Server of the official builds (absent: open source build). */
const server = (): string | null => libraryAccess()?.url.replace(/\/$/, "") || null;
export const interestAvailable = (): boolean => !!server();

/** This installation already said it is interested. */
export const voted = (feature: string): boolean => votes().includes(feature);

/** Number of interested installations (undefined while unknown). */
export const interestCount = (feature: string): number | undefined => {
  const c = counts();
  return c ? (c[feature] ?? 0) : undefined;
};

/** Reads the counts again (at most every 5 minutes); failures leave them unknown. */
export async function refreshCounts(): Promise<void> {
  const url = server();
  if (!url || Date.now() - countsAt < COUNTS_TTL) return;
  countsAt = Date.now();
  try {
    const r = await fetch(`${url}/feature-interest`);
    if (!r.ok) throw new Error(String(r.status));
    const body = (await r.json()) as { counts?: Record<string, number> };
    setCounts({ ...(body.counts ?? {}) });
  } catch {
    countsAt = 0;
  }
}

/** "I'm interested": ticked at once, sent to the server; `false` (tick removed) if it could not be sent. */
export async function vote(feature: string): Promise<boolean> {
  const url = server();
  if (!url || voted(feature)) return voted(feature);
  const save = (list: string[]) => {
    setVotes(list);
    writeStore(VOTES_KEY, JSON.stringify(list));
  };
  save([...votes(), feature]);
  setCounts((c) => (c ? { ...c, [feature]: (c[feature] ?? 0) + 1 } : c));
  try {
    const r = await fetch(`${url}/feature-interest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ feature, installId: installId(), source: runtimeConfig.desktop ? "desktop" : "web", locale: uiLang() }),
    });
    if (!r.ok) throw new Error(String(r.status));
    const body = (await r.json()) as { count?: number };
    if (typeof body.count === "number") setCounts((c) => ({ ...(c ?? {}), [feature]: body.count! }));
    return true;
  } catch {
    save(votes().filter((f) => f !== feature));
    setCounts((c) => (c ? { ...c, [feature]: Math.max(0, (c[feature] ?? 1) - 1) } : c));
    return false;
  }
}

/** "Notify me by e-mail": address added to the early access list, with this feature. */
export async function notifyByEmail(feature: string, label: string, email: string): Promise<boolean> {
  const url = server();
  if (!url) return false;
  try {
    const r = await fetch(`${url}/early-access`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, locale: lang(), source: "app", feature, featureLabel: label }),
    });
    return r.ok;
  } catch {
    return false;
  }
}
