// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception

/** SHA-256 in hexadecimal (Web Crypto: browser, desktop webview and Node). */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const isSha256 = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);

/**
 * JSON with sorted keys and no `undefined`: the same value always gives the same text, whatever the order of its
 * properties (hash of a content or of a version).
 */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x as Record<string, unknown>)
            .sort()
            .filter((k) => (x as Record<string, unknown>)[k] !== undefined)
            .map((k) => [k, (x as Record<string, unknown>)[k]]),
        )
      : x,
  );
}

/** Readable JSON for the files of `.cadycam/` (sorted keys, indented, final newline: clean diffs in git). */
export const prettyJson = (v: unknown): string => JSON.stringify(JSON.parse(canonicalJson(v)), null, 2) + "\n";

/** Short form of a hash or version id, as shown in the interface. */
export const shortId = (id: string): string => id.slice(0, 7);
