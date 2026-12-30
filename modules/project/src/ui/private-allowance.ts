/**
 * Private online projects (server: src/projects/private-quota.ts, 2026-12-29): Premium accounts only, 5 at most
 * without a subscription. Only the projects hosted on the cadycam server: a local folder, a NAS or a private git
 * repository stay free for everyone. Pure helpers (no store, no license), shared by the panel, the store and the tests.
 */

/** GET /projects/allowance (also `allowance` of GET /projects?scope=mine). */
export interface PrivateAllowance {
  privateUsed: number;
  /** Most private projects owned (null: no limit of its own, subscription). */
  privateLimit: number | null;
  /** One more private project allowed now. */
  canPrivate: boolean;
  tier: "free" | "premium" | "subscription" | "staff";
}

/** Refusals of the server for one more private project. */
export type PrivateRefusalCode = "premium_required" | "private_limit";

export const privateRefusalCode = (e: unknown): PrivateRefusalCode | null => {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "premium_required" || code === "private_limit" ? code : null;
};

/** What the « Private » choice shows: a Premium badge (free account), « n / 5 » (Premium), nothing (subscription). */
export type PrivateNote = { kind: "premium" } | { kind: "count"; used: number; limit: number } | null;

export function privateNote(a: PrivateAllowance | null): PrivateNote {
  if (!a) return null;
  if (a.tier === "free") return { kind: "premium" };
  if (a.privateLimit !== null) return { kind: "count", used: a.privateUsed, limit: a.privateLimit };
  return null;
}

/**
 * Visibility proposed when a project is put online: public when the account cannot have one more private project
 * (free account, or Premium limit reached), private otherwise. Unknown allowance (older server): private, as before.
 */
export const defaultPublic = (a: PrivateAllowance | null): boolean => (a ? !a.canPrivate : false);

/**
 * Reason shown above the subscription offered beyond the private projects of Premium: `text` holds {used} and {limit}
 * (5 / 5 when the allowance is unknown).
 */
export function subscriptionReason(a: PrivateAllowance | null, text: string): string {
  const limit = a?.privateLimit ?? 5;
  return text.replaceAll("{used}", String(a?.privateUsed ?? limit)).replaceAll("{limit}", String(limit));
}

/** Making a project private is refused beforehand (offer shown instead) when the server already says so. */
export const privateBlocked = (a: PrivateAllowance | null): PrivateRefusalCode | null =>
  !a || a.canPrivate ? null : a.tier === "free" ? "premium_required" : "private_limit";
