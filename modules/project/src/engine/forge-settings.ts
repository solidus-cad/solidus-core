// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import type { ForgeSettings } from "./types.ts";

/** Settings of the forge of a project's git remote (read by the project ops; the forge itself: forge.ts). */

export type ForgeKind = "github" | "gitea";
export const FORGE_KINDS: readonly ForgeKind[] = ["github", "gitea"];

export const DEFAULT_FORGE: ForgeSettings = { pullRequests: true, comments: true, issues: false };

/** Settings checked: booleans, a host name, a kind, logins of letters, digits and `-`. */
export function normalizeForge(f: Partial<ForgeSettings> | undefined | null): ForgeSettings {
  const host = typeof f?.host === "string" ? f.host.trim().toLowerCase() : "";
  const logins: Record<string, string> = {};
  for (const [k, v] of Object.entries(f?.logins ?? {})) if (k.length <= 200 && typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(v.trim())) logins[k] = v.trim();
  return {
    pullRequests: f?.pullRequests !== false,
    comments: f?.comments !== false,
    issues: f?.issues === true,
    ...(host && /^[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?$/.test(host) ? { host } : {}),
    ...(f?.kind && FORGE_KINDS.includes(f.kind) ? { kind: f.kind } : {}),
    ...(Object.keys(logins).length ? { logins } : {}),
  };
}
