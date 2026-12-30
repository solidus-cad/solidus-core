/**
 * Visibility of the viewer mode (pure): maps id → hidden laid over the document's own visibility, for the session.
 */

/** The map with `id` switched to the opposite of its current visibility. */
export function toggledMap(m: ReadonlyMap<string, boolean>, id: string, hiddenNow: boolean): Map<string, boolean> {
  return new Map(m).set(id, !hiddenNow);
}

/** Only `id` shown among `ids`. */
export function isolateMap(ids: readonly string[], id: string): Map<string, boolean> {
  return new Map(ids.map((k) => [k, k !== id]));
}

/** Every id shown, including those the document hides. */
export function showAllMap(ids: readonly string[]): Map<string, boolean> {
  return new Map(ids.map((k) => [k, false]));
}
