// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { headOf, versionsBehind } from "./versions.ts";
import { MAIN, type DocRefs, type Version } from "./types.ts";

/**
 * Occurrences of a project document in an assembly: by default an occurrence follows the main branch (its working
 * file: the last published version plus what its author has not published yet); frozen, it shows one published version
 * (a read-only copy) until it is updated.
 */

export interface OccurrenceLink {
  docId: string;
  /** Version the occurrence is frozen at; null: it follows the main branch. */
  frozen: string | null;
}

export interface OccurrenceStatus {
  mode: "follow" | "frozen";
  /** Version shown: the frozen one, or the head of main for a followed occurrence. */
  version: string | null;
  /** Head of main. */
  latest: string | null;
  /** Versions of main the occurrence lacks (0 when it follows). */
  behind: number;
  /** Frozen on an older version than the head of main: "new version available". */
  updateAvailable: boolean;
}

export function occurrenceStatus(link: OccurrenceLink, refs: DocRefs | undefined, get: (id: string) => Version | undefined): OccurrenceStatus {
  const latest = refs ? headOf(refs, MAIN) : null;
  if (!link.frozen) return { mode: "follow", version: latest, latest, behind: 0, updateAvailable: false };
  const behind = latest ? versionsBehind(get, link.frozen, latest) : 0;
  return { mode: "frozen", version: link.frozen, latest, behind, updateAvailable: !!latest && latest !== link.frozen };
}
