// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { slug } from "./versions.ts";
import { DEFAULT_PREFIXES, ProjectError, type DocKind, type DocNumber, type Project, type ProjectDocument } from "./types.ts";

/**
 * Automatic naming of the documents of a project (free). The number is given when a document is added (add-document,
 * through applyOp): online the server applies the operation under a lock, so two members never get the same number; in
 * a git folder two members may add a document at the same time, `renumberDuplicates` after a pull keeps the number of
 * the published document and gives the other a new one (a number nobody has seen published yet).
 *
 * A PLM vault (premium module) has its own part numbers: when the document is in a vault, the add-document operation
 * carries its reference (`number` with `source: "plm"`) and no second number is made.
 */

export const prefixOf = (p: Project, kind: DocKind): string => {
  const prefixes = p.settings.naming?.prefixes ?? DEFAULT_PREFIXES;
  return prefixes[kind] ?? DEFAULT_PREFIXES[kind] ?? (kind.slice(0, 1).toUpperCase() || "X");
};

/** Project code of {projet}: set by hand, else the name in capitals (ASCII, no spaces). */
export const projectCode = (p: Project): string => p.settings.naming?.code || slug(p.name).toUpperCase().replace(/[^A-Z0-9]+/g, "") || "PRJ";

/** Width of {n:width} in a template (default 4). */
export function numberWidth(template: string): number {
  const m = /\{n(?::(\d{1,2}))?\}/.exec(template);
  return m?.[1] ? Math.min(12, Number(m[1])) : 4;
}

export const formatCode = (prefix: string, n: number, width: number): string => `${prefix}${String(n).padStart(width, "0")}`;

/** Next free number of `prefix`: the counter + 1, past any number already used. */
export function nextNumber(p: Project, prefix: string): number {
  let n = (p.counters?.[prefix] ?? 0) + 1;
  const used = new Set(p.documents.filter((d) => d.number?.prefix === prefix && d.number.source !== "plm").map((d) => d.number!.n));
  while (used.has(n)) n++;
  return n;
}

/**
 * Number of a new document, with the project counters moved on; unchanged when naming is off. `external`: a PLM part
 * number, kept as it is (unique: refused if another document has it).
 */
export function numberDocument(p: Project, doc: ProjectDocument, external?: { code: string } | null): Project {
  const naming = p.settings.naming;
  if (!naming?.enabled) return p;
  if (external?.code) {
    const code = external.code.trim().slice(0, 64);
    if (p.documents.some((d) => d.id !== doc.id && d.number?.code === code)) throw new ProjectError("duplicate-number", code);
    const number: DocNumber = { prefix: code, n: 0, code, source: "plm" };
    return { ...p, documents: p.documents.map((d) => (d.id === doc.id ? { ...d, number } : d)) };
  }
  const prefix = prefixOf(p, doc.kind);
  const n = nextNumber(p, prefix);
  const number: DocNumber = { prefix, n, code: formatCode(prefix, n, numberWidth(naming.template)), source: "project" };
  return { ...p, counters: { ...p.counters, [prefix]: n }, documents: p.documents.map((d) => (d.id === doc.id ? { ...d, number } : d)) };
}

/** Characters a file name cannot hold (Windows included). */
const unsafe = /[\\/:*?"<>|\u0000-\u001f]+/g;

/**
 * Name of a document from the template: "ROVER-P0012-Bride". `rev`: revision letter (empty when none). A document
 * without a number keeps its name.
 */
export function formatDocName(p: Project, doc: Pick<ProjectDocument, "name" | "kind" | "number">, rev = ""): string {
  const naming = p.settings.naming;
  if (!naming?.enabled || !doc.number) return doc.name;
  if (doc.number.source === "plm")
    return (
      naming.template
        .replace(/\{type\}\{n(?::\d{1,2})?\}/g, doc.number.code)
        .replace(/\{projet\}|\{project\}/g, projectCode(p))
        .replace(/\{type\}/g, "")
        .replace(/\{n(?::\d{1,2})?\}/g, doc.number.code)
        .replace(/\{nom\}|\{name\}/g, doc.name)
        .replace(/\{rev\}/g, rev)
        .replace(unsafe, "-")
        .replace(/--+/g, "-")
        .replace(/^-|-$/g, "") || doc.name
    );
  const out = naming.template
    .replace(/\{projet\}|\{project\}/g, projectCode(p))
    .replace(/\{type\}/g, doc.number.prefix)
    .replace(/\{n(?::(\d{1,2}))?\}/g, (_m, w: string | undefined) => String(doc.number!.n).padStart(w ? Math.min(12, Number(w)) : 4, "0"))
    .replace(/\{nom\}|\{name\}/g, doc.name)
    .replace(/\{rev\}/g, rev)
    .replace(unsafe, "-")
    .replace(/--+/g, "-")
    .replace(/^-|-$/g, "");
  return out || doc.name;
}

/** Path of the file renamed from the template, in the same folder, same extension ("parts/ROVER-P0012-Bride.vpart"). */
export function namedPath(p: Project, doc: ProjectDocument): string {
  const slash = doc.path.lastIndexOf("/");
  const dir = slash >= 0 ? doc.path.slice(0, slash + 1) : "";
  const file = doc.path.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const ext = dot > 0 ? file.slice(dot) : "";
  return `${dir}${formatDocName(p, doc)}${ext}`;
}

/**
 * After a git pull: two documents with the same number (added at the same time by two members). The published one
 * (`published`: has a version), else the older, keeps it; the others get a new number. Returns the project and the
 * documents renumbered (their file may be renamed by the caller).
 */
export function renumberDuplicates(p: Project, published: (docId: string) => boolean): { project: Project; renumbered: string[] } {
  if (!p.settings.naming?.enabled) return { project: p, renumbered: [] };
  const byCode = new Map<string, ProjectDocument[]>();
  for (const d of p.documents) if (d.number && d.number.source !== "plm") byCode.set(d.number.code, [...(byCode.get(d.number.code) ?? []), d]);
  let project = p;
  const renumbered: string[] = [];
  // Counters past every number seen (the counter of the other side of the merge may be lower).
  const counters = { ...p.counters };
  for (const d of p.documents) if (d.number && d.number.source !== "plm") counters[d.number.prefix] = Math.max(counters[d.number.prefix] ?? 0, d.number.n);
  project = { ...project, counters };
  for (const group of byCode.values()) {
    if (group.length < 2) continue;
    const keep = [...group].sort((a, b) => Number(published(b.id)) - Number(published(a.id)) || a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id))[0]!;
    for (const d of group) {
      if (d === keep || published(d.id)) continue;
      const cleared = { ...project, documents: project.documents.map((x) => (x.id === d.id ? { ...x, number: undefined } : x)) };
      const { number: _drop, ...bare } = d;
      project = numberDocument(cleared, bare as ProjectDocument);
      renumbered.push(d.id);
    }
  }
  project = { ...project, documents: project.documents.map((d) => (d.number === undefined && "number" in d ? (({ number: _n, ...rest }) => rest)(d) : d)) };
  return { project, renumbered };
}
