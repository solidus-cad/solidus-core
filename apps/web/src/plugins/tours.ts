import { createRegistry } from "./registry.ts";

/**
 * Guided tours, from the core (first part) and from the modules (working together, ROS 2…). Listed in
 * Help › Guided tours by their own commands; offered by the help screw (Pip, AI module) when a question names one.
 */
export interface Tour {
  id: string;
  /** Title in the interface language, e.g. "Guided tour: first part" (also matched as an expression). */
  title: () => string;
  /** Short label for badges and menus ("First part"); the title when absent. */
  short?: () => string;
  /**
   * Expressions in the interface language that call for this tour ("cable chain", "community project"): one is
   * recognised when all its words are in the question (case, accents and plurals ignored). No single common word.
   */
  keywords: () => string[];
  /** Document types the tour needs; `run` opens one itself or explains what to open. */
  docKinds?: readonly string[];
  /** False when the tour cannot run here (viewer, module or feature missing): then not offered. Absent = always. */
  available?: () => boolean;
  run: () => void;
}

export const tourRegistry = createRegistry<Tour>();

/** Tours that can run now, read again at each question (modules may register after startup). */
export function tours(): Tour[] {
  return tourRegistry.list().filter((t) => t.available?.() ?? true);
}

/** Splits a translated list of expressions ("a|b|c"). */
export const keywordList = (s: string): string[] => s.split("|").map((x) => x.trim()).filter(Boolean);
