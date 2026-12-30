import { createEffect, createRoot, on } from "solid-js";
import { onDocWritten } from "@app/docfiles/documents.ts";
import { registerLinkGuard, type DocLinkRequest } from "@app/host.ts";
import { buildProjectGraph, docNodeId, documentOf, wouldCreateCycle } from "../engine/index.ts";
import { linkOf, readGraphFiles, state, versions } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * Cycles across the whole project: inserting an occurrence or adding a derive feature is refused when the project graph
 * says the target already depends on the document (an assembly inserted into one of its own sub-assemblies, a part
 * deriving from a skeleton that derives from it), even through documents that are not open (the application checks
 * the open ones itself). The graph is read from the saved files, kept between checks and read again when the project
 * changes or a document is saved: the check itself stays synchronous.
 */

let files: Awaited<ReturnType<typeof readGraphFiles>> | null = null;
let stale = true;
let reading: Promise<void> | null = null;

function warm(): void {
  if (!stale || reading || !state()) return;
  stale = false;
  reading = readGraphFiles()
    .then((f) => void (files = f))
    .catch(() => void (stale = true))
    .finally(() => void (reading = null));
}

function invalidate(): void {
  stale = true;
  warm();
}

/** Message refusing the link, or null (not two project documents, graph not read yet, no cycle). */
export function cycleRefusal(link: DocLinkRequest): string | null {
  const s = state();
  const from = linkOf(link.from)?.doc;
  const to = linkOf(link.to)?.doc;
  if (!s || !from || !to) return null;
  warm();
  if (from.id !== to.id && !files) return null;
  const g = buildProjectGraph({ project: s.project, files: files ?? {}, refs: s.refs, versions: versions() });
  if (!wouldCreateCycle(g, docNodeId(from.id), docNodeId(to.id))) return null;
  const name = (id: string) => documentOf(s.project, id)?.name ?? id;
  return tt(link.kind === "derive" ? "cycle.derive" : "cycle.component").replace("{from}", name(from.id)).replace("{to}", name(to.id));
}

export function installLinkGuard(): void {
  registerLinkGuard("project.cycles", cycleRefusal);
  createRoot(() => {
    createEffect(on(() => state()?.project, invalidate));
    onDocWritten(invalidate);
  });
}
