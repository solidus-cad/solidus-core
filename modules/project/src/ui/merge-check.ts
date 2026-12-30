import { createSignal } from "solid-js";
import { strFromU8, unzipSync } from "fflate";
import type { PartDocument } from "@solidus-cad/sdk";
import { docFs } from "@app/docfiles/fs.ts";
import { dirname, join } from "@app/docfiles/path.ts";
import { kernelMessage } from "@app/kernelMessages.ts";
import { buildRecalcReport } from "@app/recalcReport.ts";
import { recomputeDoc } from "@app/store.ts";
import { checkAssemblyLinks, checkDocumentRefs, type DocIssue, type PartTargets } from "../engine/index.ts";
import { fullPath, project } from "./store.ts";

/**
 * Semantic check after a merge (git pull, conflicts resolved, server pull): each document that changed is read again
 * from its rebuilt archive and recomputed like the application does (`recomputeDoc`, recompute report), its references
 * are checked (check.ts), and assemblies have their mates checked against their parts (interfaces, named faces). The
 * documents with a problem are shown in « Documents en erreur après fusion » (MergeReport.tsx).
 */

export interface FeatureFailure {
  featureId: string;
  name: string;
  code: string;
  error: string;
}

export interface DocCheck {
  docId: string;
  name: string;
  path: string;
  /** Structure and references (check.ts), also issues found before the archive was rebuilt. */
  issues: DocIssue[];
  /** Features in error at the recompute. */
  failures: FeatureFailure[];
}

const [report, setReport] = createSignal<DocCheck[] | null>(null);
export { report as mergeReport, setReport as setMergeReport };

const parseJson = (d: Uint8Array | undefined): unknown => {
  if (!d) return undefined;
  try {
    return JSON.parse(strFromU8(d));
  } catch {
    return undefined;
  }
};

async function readArchive(path: string): Promise<Record<string, Uint8Array> | null> {
  try {
    return (await docFs.exists(path)) ? unzipSync(await docFs.read(path)) : null;
  } catch {
    return null;
  }
}

/** Part documents referenced by an assembly, by occurrence id (references.json: id → path relative to the file). */
async function partsOf(file: string, entries: Record<string, Uint8Array>): Promise<Map<string, PartDocument>> {
  const out = new Map<string, PartDocument>();
  const refs = parseJson(entries["references.json"]) as { references?: { id: string; path: string; absolute?: string }[] } | undefined;
  for (const r of refs?.references ?? []) {
    for (const p of [r.absolute, join(dirname(file), r.path)]) {
      if (!p) continue;
      const doc = parseJson((await readArchive(p))?.["document.json"]) as PartDocument | undefined;
      if (doc?.format === "cad.part") {
        out.set(r.id, doc);
        break;
      }
    }
  }
  return out;
}

const targetsOf = (doc: PartDocument, names: { faces: string[]; edges: string[] } | undefined): PartTargets => ({
  interfaces: new Set((doc.interfaces ?? []).map((i) => i.id)),
  ...(names ? { faces: new Set(names.faces), edges: new Set(names.edges) } : {}),
});

/**
 * Checks the documents `docIds` of the project (their archives already rebuilt); `before`: issues found earlier on
 * their unfolded folders. Shows the report when a document has a problem; returns the documents with one.
 */
export async function checkAfterMerge(docIds: readonly string[], before: Record<string, DocIssue[]> = {}): Promise<DocCheck[]> {
  const p = project();
  if (!p) return [];
  const out: DocCheck[] = [];
  // Topological names of the parts recomputed here (mates of the assemblies checked against them).
  const names = new Map<string, { faces: string[]; edges: string[] }>();
  const docs = p.documents.filter((d) => docIds.includes(d.id) || before[d.id]);
  // Parts first: their recompute gives the names the assemblies need.
  docs.sort((a, b) => Number(a.kind !== "part") - Number(b.kind !== "part"));
  for (const d of docs) {
    const check: DocCheck = { docId: d.id, name: d.name, path: d.path, issues: [...(before[d.id] ?? [])], failures: [] };
    const file = fullPath(d.path);
    const entries = await readArchive(file);
    if (entries) {
      const files: Record<string, unknown> = {};
      for (const [n, data] of Object.entries(entries)) if (!n.includes("/") && n.endsWith(".json")) files[n] = parseJson(data);
      if (!check.issues.length) check.issues.push(...checkDocumentRefs(files));
      const part = files["document.json"] as PartDocument | undefined;
      if (part?.format === "cad.part") {
        try {
          const r = await recomputeDoc(part, { priority: 5 });
          if (r.mesh?.names && part.id) names.set(part.id, r.mesh.names);
          for (const e of buildRecalcReport(part, r.statuses, r.parameterErrors).entries) check.failures.push({ featureId: e.featureId, name: e.name, code: e.code, error: kernelMessage(e.error) });
        } catch (e) {
          check.failures.push({ featureId: "", name: d.name, code: "failed", error: e instanceof Error ? e.message : String(e) });
        }
      }
      const asm = files["assembly.json"] as { components?: { id: string; partId: string }[] } | undefined;
      if (asm && Array.isArray(asm.components)) {
        const parts = await partsOf(file, entries);
        const byComponent = new Map(asm.components.map((c) => [c.id, c.partId]));
        check.issues.push(
          ...checkAssemblyLinks(asm, (cid) => {
            const pid = byComponent.get(cid);
            const doc = pid ? parts.get(pid) : undefined;
            return doc ? targetsOf(doc, names.get(pid!)) : null;
          }),
        );
      }
    }
    if (check.issues.length || check.failures.length) out.push(check);
  }
  if (out.length) setReport(out);
  return out;
}
