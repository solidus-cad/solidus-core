import { createEffect, createRoot, createSignal, on } from "solid-js";
import { openLicenseProvider, type LicenseProvider } from "@solidus-cad/sdk";

/**
 * Usage rights of the application. The core has no license of its own: without a license module, everything is granted
 * (`openLicenseProvider`). A module (official builds) plugs its implementation with `setLicenseBackend` from its
 * `activate`, before the first render; the functions below then delegate to it. Modules ask for their rights through
 * `ctx.license` (the provider below), which follows the backend.
 */

/** Paid feature identifier ("drawing", "cam", "motion", "utilities"…). */
export type Feature = string;

export interface LicenseBackend {
  provider: LicenseProvider;
  /** Premium plan (themes, extra accents…). */
  hasPremiumPlan?(): boolean;
  /** Commercial use allowed (drawing printouts without watermark…). */
  commercialUse?(): boolean;
  /** Explains why `f` is locked and offers to obtain it; `run` is called once the right is obtained. */
  explainLocked?(f: Feature, run?: () => void): void | Promise<void>;
  /** Information on a granted feature, shown as an "i" with this tooltip next to its button (e.g. granted without an account for a limited time). */
  note?(f: Feature): string | undefined;
  /**
   * Offers a paid subscription from the application (e.g. beyond the private online projects of Premium): `reason`
   * says why, shown above the offer; `then` runs once the subscription is confirmed (entitlements checked again).
   * Resolves false when no offer can be shown here (no such product, purchases not allowed on this platform…): the
   * caller then falls back (offers page of the website). Absent from the backends before 2026.3.2.
   */
  offerSubscription?(opts: OfferSubscriptionOptions): Promise<boolean> | boolean;
  /**
   * Offers AI credit packs from the application (one-time purchases, e.g. when the AI credit runs out): `reason` says
   * why, shown above the packs; `then` runs once the credit has grown (balance read again). Resolves false when no
   * pack can be offered here (none on sale, signed out…): the caller falls back. Absent from the backends before 2026.3.2.
   */
  offerAiCredits?(opts: OfferAiCreditsOptions): Promise<boolean> | boolean;
}

export interface OfferAiCreditsOptions {
  /** Why credits are needed, shown above the packs (already translated). */
  reason?: string;
  /** Runs once the credits are added to the account. */
  then?: () => void;
}

export interface OfferSubscriptionOptions {
  /** Why a subscription is needed, shown in the offer (already translated). */
  reason?: string;
  /** Runs once the subscription is active. */
  then?: () => void;
}

const [backend, setBackend] = createSignal<LicenseBackend | null>(null);

export function setLicenseBackend(b: LicenseBackend): void {
  setBackend(b);
}

const backendProvider = (): LicenseProvider => backend()?.provider ?? openLicenseProvider;

// --- Contextual grants -----------------------------------------------------------------------------------------------------

/**
 * Grant of every paid feature in a context, whatever the license: an official public project of the team (Project
 * module) gives all the Premium tools for its own documents. The module decides (`active`, reactive) from what the
 * server said; the core only asks. The read-only state of an ended license is lifted too (edition.ts `readOnly`);
 * commercial use is not part of the gift (`commercialUse` unchanged).
 */
export interface LicenseGrant {
  id: string;
  /** Is the grant in force now (active document in the context)? Reactive. */
  active(): boolean;
  /** Tooltip of the "i" next to the buttons it unlocks (e.g. "Offered in this official project"). */
  note?(): string;
}

const [grants, setGrants] = createSignal<LicenseGrant[]>([]);

/** Plugs a contextual grant (replaces one of the same id); returns the function that removes it. */
export function addLicenseGrant(g: LicenseGrant): () => void {
  setGrants((list) => [...list.filter((x) => x.id !== g.id), g]);
  return () => setGrants((list) => list.filter((x) => x !== g));
}

/** Grant in force now, if any (reactive). */
export const activeGrant = (): LicenseGrant | null => grants().find((g) => g.active()) ?? null;

const grantListeners = new Set<() => void>();
createRoot(() =>
  createEffect(
    on(
      () => activeGrant()?.id ?? null,
      () => {
        for (const l of [...grantListeners]) l();
      },
      { defer: true },
    ),
  ),
);

/** The backend's provider, with the contextual grants in front: the one decision point of the application. */
const granting: LicenseProvider = {
  get kind() {
    return backendProvider().kind;
  },
  can: (e) => !!activeGrant() || backendProvider().can(e),
  decide: (e) => (activeGrant() ? { granted: true } : backendProvider().decide(e)),
  require: (e, run) => (activeGrant() ? run() : backendProvider().require(e, run)),
  onChange: (listener) => {
    grantListeners.add(listener);
    const off = backendProvider().onChange(listener);
    return () => {
      grantListeners.delete(listener);
      off();
    };
  },
};

const provider = (): LicenseProvider => granting;

/** Is the feature usable? (reactive when the backend is) */
export const hasFeature = (f: Feature): boolean => provider().can({ feature: f });
export const hasPlugin = (id: string): boolean => provider().can({ plugin: id });
export const hasPremiumPlan = (): boolean => !!activeGrant() || (backend()?.hasPremiumPlan?.() ?? true);
export const commercialUse = (): boolean => backend()?.commercialUse?.() ?? true;

/** Tooltip of the "i" next to the button of a granted feature (undefined: no "i"). Reactive when the backend is. */
export const featureNote = (f: Feature): string | undefined => {
  if (!hasFeature(f)) return undefined;
  // Granted by the context only (no right of its own): the grant says so.
  const g = activeGrant();
  if (g && !backendProvider().can({ feature: f })) return g.note?.();
  return backend()?.note?.(f);
};

/** Explains why `f` is locked (nothing to explain without a license module). */
export async function explainLocked(f: Feature, run?: () => void): Promise<void> {
  if (activeGrant()) return void run?.();
  await backend()?.explainLocked?.(f, run);
}

/**
 * Offers a subscription in the application (license module); false when the backend has none to offer (no license
 * module, older module, product not on sale, platform where purchases are not allowed): the caller falls back.
 */
export async function offerSubscription(opts: OfferSubscriptionOptions = {}): Promise<boolean> {
  const b = backend();
  if (!b?.offerSubscription) return false;
  try {
    return (await b.offerSubscription(opts)) === true;
  } catch {
    return false;
  }
}

/**
 * Offers AI credit packs in the application (license module); false when the backend has none to offer (no license
 * module, older module, no pack on sale, signed out): the caller falls back.
 */
export async function offerAiCredits(opts: OfferAiCreditsOptions = {}): Promise<boolean> {
  const b = backend();
  if (!b?.offerAiCredits) return false;
  try {
    return (await b.offerAiCredits(opts)) === true;
  } catch {
    return false;
  }
}

/** Runs `run` if the feature is active, otherwise explains why it is locked. */
export function requireFeature(f: Feature, run: () => void): void {
  provider().require({ feature: f }, run);
}

/** Provider handed to the extensions (`ctx.license`): always the current backend. */
export const licenseProvider: LicenseProvider = {
  get kind() {
    return provider().kind;
  },
  can: (e) => provider().can(e),
  decide: (e) => provider().decide(e),
  require: (e, run) => provider().require(e, run),
  onChange: (listener) => provider().onChange(listener),
};
