// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { strFromU8 } from "fflate";
import { foldEntries, readManifest, safeRelative, UNFOLD_MANIFEST, type FolderReader } from "./unfold.ts";

/**
 * Checks of a document after a merge (git pull, conflict resolution, server pull). A text merge can give files that
 * are valid JSON one by one and a broken document as a whole: an id listed twice in a skeleton, an item file whose id
 * is not its name, a feature whose sketch was deleted on the other side, a mate on an occurrence or an interface that is
 * no longer there. Pure: the folder is read through a `FolderReader`, nothing is written.
 *
 * - `checkUnfolded`: the unfolded folder before it is folded back into an archive (structure, then references);
 * - `checkDocumentRefs`: references inside one document (parts: features ↔ sketches and bodies; assemblies: mates ↔
 *   occurrences; ids unique in every list of items);
 * - `checkAssemblyLinks`: mates of an assembly against the parts they target (interfaces, named faces and edges).
 *
 * `blocking` issues mean the archive cannot be rebuilt faithfully (it is not written); the others are reported and
 * shown with the recompute errors of the application.
 */

export type DocIssueCode =
  | "bad-manifest"
  | "missing-file"
  | "bad-json"
  | "conflict-markers"
  | "duplicate-id"
  | "id-mismatch"
  | "dangling-ref"
  | "missing-component"
  | "missing-interface"
  | "missing-face"
  | "feature-error";

export interface DocIssue {
  code: DocIssueCode;
  blocking: boolean;
  /** File of the unfolded folder, when the issue is one file. */
  file?: string;
  /** Item concerned (feature, occurrence, mate…). */
  itemId?: string;
  /** List or field concerned ("features", "mates", "params.sketch"…). */
  field?: string;
  /** What the item points to and is not there. */
  target?: string;
  detail?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isMarker = (v: unknown): v is { $unfolded: string; ids?: unknown } => isObject(v) && typeof v.$unfolded === "string";
const hasMarkers = (text: string) => /^(<<<<<<<|=======|>>>>>>>)( |$)/m.test(text);

/** Structure of an unfolded folder, then the references of the folded document. */
export async function checkUnfolded(read: FolderReader): Promise<DocIssue[]> {
  const issues: DocIssue[] = [];
  const mData = await read(UNFOLD_MANIFEST);
  if (!mData) return [{ code: "missing-file", blocking: true, file: UNFOLD_MANIFEST }];
  let manifest;
  try {
    manifest = readManifest(mData);
  } catch {
    return [{ code: hasMarkers(strFromU8(mData)) ? "conflict-markers" : "bad-manifest", blocking: true, file: UNFOLD_MANIFEST }];
  }
  const parse = async (rel: string): Promise<{ ok: true; value: unknown } | { ok: false }> => {
    if (!safeRelative(rel)) return (issues.push({ code: "bad-manifest", blocking: true, file: rel }), { ok: false });
    const d = await read(rel);
    if (!d) return (issues.push({ code: "missing-file", blocking: true, file: rel }), { ok: false });
    const text = strFromU8(d);
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      issues.push({ code: hasMarkers(text) ? "conflict-markers" : "bad-json", blocking: true, file: rel });
      return { ok: false };
    }
  };
  for (const n of manifest.json) {
    const top = await parse(n);
    if (!top.ok || !isObject(top.value)) continue;
    for (const [field, x] of Object.entries(top.value)) {
      if (!isMarker(x) || x.ids === undefined) continue;
      if (!Array.isArray(x.ids)) {
        issues.push({ code: "bad-json", blocking: true, file: n, field });
        continue;
      }
      // Ids listed twice: a text merge of two skeletons that both added (or moved) the same item.
      const seen = new Set<string>();
      for (const id of x.ids as unknown[]) {
        const key = String(id).toLowerCase();
        if (seen.has(key)) issues.push({ code: "duplicate-id", blocking: true, file: n, field, itemId: String(id) });
        seen.add(key);
      }
      for (const id of new Set((x.ids as unknown[]).map(String))) {
        const rel = `${x.$unfolded}/${id}.json`;
        const item = await parse(rel);
        if (item.ok && (!isObject(item.value) || item.value.id !== id)) issues.push({ code: "id-mismatch", blocking: true, file: rel, field, itemId: id, ...(isObject(item.value) ? { target: String(item.value.id) } : {}) });
      }
    }
  }
  for (const rel of Object.values(manifest.raw)) if (!(await read(String(rel)))) issues.push({ code: "missing-file", blocking: true, file: String(rel) });
  if (issues.some((i) => i.blocking)) return issues;
  // Folded document: the references inside it.
  try {
    const { entries } = await foldEntries(read);
    const docs: Record<string, unknown> = {};
    for (const n of manifest.json) docs[n] = JSON.parse(strFromU8(entries[n]!));
    issues.push(...checkDocumentRefs(docs));
  } catch (e) {
    issues.push({ code: "bad-json", blocking: true, detail: (e as Error).message });
  }
  return issues;
}

/** Ids of the items of a list, with the duplicates reported. */
function idsOf(list: unknown, field: string, issues: DocIssue[]): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(list)) return ids;
  for (const x of list) {
    if (!isObject(x) || typeof x.id !== "string") continue;
    if (ids.has(x.id)) issues.push({ code: "duplicate-id", blocking: false, field, itemId: x.id });
    ids.add(x.id);
  }
  return ids;
}

/** Parameters of a feature that name other features (sketch, path, profile, loft sections and guides). */
const SKETCH_PARAMS = ["sketch", "path", "profileSketch", "sections", "guides"] as const;

/** References inside the JSON files of one document (`document.json`, `assembly.json`… parsed). */
export function checkDocumentRefs(files: Record<string, unknown>): DocIssue[] {
  const issues: DocIssue[] = [];
  for (const doc of Object.values(files)) {
    if (!isObject(doc)) continue;
    // Every list of items with ids (sheets, groups, patterns, studies…): ids unique.
    for (const [field, v] of Object.entries(doc)) if (field !== "features" && field !== "components" && field !== "mates") idsOf(v, field, issues);
    if (doc.format === "cad.part" || Array.isArray(doc.features)) {
      const features = Array.isArray(doc.features) ? (doc.features as unknown[]).filter(isObject) : [];
      const ids = idsOf(features, "features", issues);
      for (const f of features) {
        const fid = String(f.id ?? "");
        const params = isObject(f.params) ? f.params : {};
        for (const key of SKETCH_PARAMS) {
          const v = params[key];
          if (typeof v !== "string" || !v.trim()) continue;
          for (const ref of v.split(",").map((s) => s.trim()).filter(Boolean)) {
            if (!ids.has(ref)) issues.push({ code: "dangling-ref", blocking: false, itemId: fid, field: `params.${key}`, target: ref });
          }
        }
        if (typeof f.body === "string" && f.body && !ids.has(f.body)) issues.push({ code: "dangling-ref", blocking: false, itemId: fid, field: "body", target: f.body });
      }
    }
    if (doc.format === "cad.assembly" || Array.isArray(doc.components)) {
      const comps = idsOf(doc.components, "components", issues);
      idsOf(doc.mates, "mates", issues);
      for (const m of Array.isArray(doc.mates) ? (doc.mates as unknown[]).filter(isObject) : []) {
        for (const side of ["a", "b"] as const) {
          const r = m[side];
          if (!isObject(r)) continue;
          const c = typeof r.component === "string" ? r.component : "";
          // An empty component is a reference plane of the assembly.
          if (c && !comps.has(c)) issues.push({ code: "missing-component", blocking: false, itemId: String(m.id ?? ""), field: `${side}.component`, target: c });
        }
      }
    }
  }
  return issues;
}

/** What a mate may target in the part of an occurrence. `faces` / `edges`: topological names, when recomputed. */
export interface PartTargets {
  interfaces: ReadonlySet<string>;
  faces?: ReadonlySet<string>;
  edges?: ReadonlySet<string>;
}

interface MateRefLike {
  component?: string;
  iface?: string;
  topo?: { element?: string; name?: string };
}

/**
 * Mates of an assembly against the parts of their occurrences: a published interface removed, a named face or edge
 * that the part no longer has (`targets(componentId)`: null when the part is unknown, nothing is said then).
 */
export function checkAssemblyLinks(asm: unknown, targets: (componentId: string) => PartTargets | null): DocIssue[] {
  const issues: DocIssue[] = [];
  if (!isObject(asm) || !Array.isArray(asm.mates)) return issues;
  for (const m of (asm.mates as unknown[]).filter(isObject)) {
    if (m.suppressed) continue;
    for (const side of ["a", "b"] as const) {
      const r = m[side] as MateRefLike | undefined;
      if (!r?.component) continue;
      const t = targets(r.component);
      if (!t) continue;
      const base = { blocking: false, itemId: String(m.id ?? ""), field: side };
      if (r.iface) {
        if (!t.interfaces.has(r.iface)) issues.push({ code: "missing-interface", ...base, target: r.iface });
        continue;
      }
      const name = r.topo?.name;
      if (!name) continue;
      // A vertex is named by its edge.
      const set = r.topo?.element === "face" ? t.faces : t.edges;
      if (set && !set.has(name)) issues.push({ code: "missing-face", ...base, target: name });
    }
  }
  return issues;
}
