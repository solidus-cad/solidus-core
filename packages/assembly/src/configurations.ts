import type { AssemblyConfiguration, AssemblyDocument } from "@solidus-cad/sdk";

/**
 * Assembly configurations (variants, build states). A configuration records, while it is active, the visibility and
 * suppression of the top-level occurrences and the value and suppression of the constraints; activating another
 * configuration first records the active one, then applies the other one. Pattern copies follow their seeds.
 * Pure functions on a mutable document (the application calls them inside one undoable change).
 */

/** State of the document recorded as a configuration (identifier and name kept). */
export function captureConfiguration(doc: AssemblyDocument, base: Pick<AssemblyConfiguration, "id" | "name" | "description">): AssemblyConfiguration {
  const hidden = doc.components.filter((c) => c.hidden && !c.pattern).map((c) => c.id);
  const suppressed = doc.components.filter((c) => c.suppressed && !c.pattern).map((c) => c.id);
  const components: Record<string, string> = {};
  for (const c of doc.components) if (c.assemblyId && c.configuration && !c.pattern) components[c.id] = c.configuration;
  const mates: NonNullable<AssemblyConfiguration["mates"]> = {};
  for (const m of doc.mates) {
    const e: { value?: string; suppressed?: boolean } = {};
    if (m.value !== undefined) e.value = m.value;
    if (m.suppressed) e.suppressed = true;
    if (Object.keys(e).length) mates[m.id] = e;
  }
  return {
    id: base.id,
    name: base.name,
    ...(base.description ? { description: base.description } : {}),
    ...(hidden.length ? { hidden } : {}),
    ...(suppressed.length ? { suppressed } : {}),
    ...(Object.keys(mates).length ? { mates } : {}),
    ...(Object.keys(components).length ? { components } : {}),
  };
}

/**
 * Applies a configuration to the document: occurrences hidden and suppressed as recorded (others shown and active),
 * constraint values and suppression as recorded (constraints not recorded: active, value kept). Pattern copies take
 * the state of their seed.
 */
export function applyConfiguration(doc: AssemblyDocument, cfg: AssemblyConfiguration): void {
  const hidden = new Set(cfg.hidden ?? []);
  const suppressed = new Set(cfg.suppressed ?? []);
  const state = (id: string, set: Set<string>) => set.has(id);
  for (const c of doc.components) {
    const src = c.pattern?.seed ?? c.id;
    if (state(src, hidden)) c.hidden = true;
    else delete c.hidden;
    if (state(src, suppressed)) c.suppressed = true;
    else delete c.suppressed;
    // Sub-assembly occurrences: the configuration of the sub-assembly they use (pattern copies: that of their seed).
    const sub = c.assemblyId ? cfg.components?.[src] : undefined;
    if (sub) c.configuration = sub;
    else delete c.configuration;
  }
  for (const m of doc.mates) {
    const e = cfg.mates?.[m.id];
    if (e?.value !== undefined) m.value = e.value;
    if (e?.suppressed) m.suppressed = true;
    else delete m.suppressed;
  }
  doc.activeConfiguration = cfg.id;
}

/** Records the state of the document in its active configuration (no-op without one). */
export function syncActiveConfiguration(doc: AssemblyDocument): void {
  const i = doc.configurations?.findIndex((c) => c.id === doc.activeConfiguration) ?? -1;
  if (i < 0) return;
  const cur = doc.configurations![i]!;
  doc.configurations![i] = captureConfiguration(doc, cur);
}

/** Switches the active configuration: the current one records the state of the document, then `id` is applied. */
export function activateConfiguration(doc: AssemblyDocument, id: string): boolean {
  const cfg = doc.configurations?.find((c) => c.id === id);
  if (!cfg) return false;
  syncActiveConfiguration(doc);
  applyConfiguration(doc, doc.configurations!.find((c) => c.id === id)!);
  return true;
}

/** Copy of the document as configuration `id` shows it (bill of materials of a configuration without switching). */
export function documentInConfiguration(doc: AssemblyDocument, id: string): AssemblyDocument {
  const copy = JSON.parse(JSON.stringify(doc)) as AssemblyDocument;
  if (copy.activeConfiguration) syncActiveConfiguration(copy);
  const cfg = copy.configurations?.find((c) => c.id === id);
  if (cfg) applyConfiguration(copy, cfg);
  return copy;
}

/** Removes from the configurations the occurrences and constraints that no longer exist. */
export function pruneConfigurations(doc: AssemblyDocument): void {
  if (!doc.configurations?.length) return;
  const comps = new Set(doc.components.map((c) => c.id));
  const mates = new Set(doc.mates.map((m) => m.id));
  for (const c of doc.configurations) {
    if (c.hidden) c.hidden = c.hidden.filter((x) => comps.has(x));
    if (c.suppressed) c.suppressed = c.suppressed.filter((x) => comps.has(x));
    if (c.mates) for (const k of Object.keys(c.mates)) if (!mates.has(k)) delete c.mates[k];
    if (c.components) {
      for (const k of Object.keys(c.components)) if (!comps.has(k)) delete c.components[k];
      if (!Object.keys(c.components).length) delete c.components;
    }
  }
}

/**
 * Suppressed and hidden occurrences of an assembly as configuration `id` records them (null: unknown configuration, or
 * the active one, whose state is the document itself). Used for a sub-assembly occurrence that names a configuration.
 */
export interface ConfigurationState {
  suppressed: Set<string>;
  hidden: Set<string>;
  /** Configurations of its own sub-assembly occurrences. */
  components: Record<string, string>;
}

export function configurationState(doc: AssemblyDocument, id: string | undefined): ConfigurationState | null {
  if (!id || id === doc.activeConfiguration) return null;
  const cfg = doc.configurations?.find((c) => c.id === id);
  if (!cfg) return null;
  return { suppressed: new Set(cfg.suppressed ?? []), hidden: new Set(cfg.hidden ?? []), components: { ...(cfg.components ?? {}) } };
}

/** Pattern copies take the visibility and suppression of their seed (copies regenerated by the patterns included). */
export function copiesFollowSeeds(doc: AssemblyDocument): void {
  const byId = new Map(doc.components.map((c) => [c.id, c]));
  for (const c of doc.components) {
    const seed = c.pattern ? byId.get(c.pattern.seed) : undefined;
    if (!seed) continue;
    if (seed.suppressed) c.suppressed = true;
    else delete c.suppressed;
    if (seed.configuration) c.configuration = seed.configuration;
    else delete c.configuration;
  }
}
