import { createSignal } from "solid-js";
import { docAtPath } from "@app/docfiles/fs.ts";
import { state as appState } from "@app/store.ts";
import { partDoc, ws } from "@app/workspace.ts";
import { contentHash, documentOf, revisionObject, revisionText, shortId, wikiOf, wikiPageId, type ContentObject, type Page, type ProjectDocument } from "../engine/index.ts";
import { backend, contentOf, fullPath, headVersion, project, run } from "./store.ts";
import { team } from "./team-store.ts";
import { tt } from "./texts.ts";

/**
 * Wiki of the documents (lot 9): one Markdown page per part or assembly (design notes, choices, material, suppliers,
 * links, pictures), versioned with the project like a discussion page (`wiki/<name>.md` of the folder, a page item
 * online). Each save keeps the text as a content object of the project and adds a revision (who, when) to the page:
 * any revision is read again and brought back. Every member edits it directly (see the audit, lot 9).
 */

const [openDocId, setOpenDocId] = createSignal<string | null>(null);
export { openDocId as wikiDocId };

/** Opens the wiki of a project document (dialog). */
export const openWiki = (docId: string): void => void setOpenDocId(docId);
export const closeWiki = (): void => void setOpenDocId(null);

export const wikiPage = (docId: string): Page | null => wikiOf(team(), docId);
/** The document has a wiki page with some text. */
export const hasWiki = (docId: string): boolean => !!wikiPage(docId)?.text.trim();

/** Starting text of an empty page: role, material, manufacturing, design choices, to do. */
export const wikiTemplate = (): string =>
  [
    `## ${tt("wiki.t.role")}`,
    "",
    `## ${tt("wiki.t.material")}`,
    "",
    `## ${tt("wiki.t.making")}`,
    "",
    `## ${tt("wiki.t.choices")}`,
    "",
    `## ${tt("wiki.t.todo")}`,
    "- [ ] ",
    "",
  ].join("\n");

/** Keeps a text as a content object of the project; its hash, or undefined when it could not be kept. */
async function keepText(text: string): Promise<string | undefined> {
  const b = backend();
  if (!b) return undefined;
  try {
    const obj = revisionObject(text) as unknown as ContentObject;
    const hash = await contentHash(obj);
    if (!(await b.hasObject(hash))) await b.putObject(hash, obj);
    return hash;
  } catch {
    return undefined;
  }
}

/** Saves the wiki of a document (created on its first save). `restored`: date of the revision brought back. */
export async function saveWiki(docId: string, text: string, restored?: string): Promise<boolean> {
  const p = project();
  const doc = p ? documentOf(p, docId) : undefined;
  if (!doc) return false;
  const rev = await keepText(text);
  const cur = wikiPage(docId);
  if (cur) return run({ type: "page-update", id: cur.id, text, ...(rev ? { rev } : {}), ...(restored ? { restored } : {}) });
  return run({ type: "page", page: { id: wikiPageId(docId), title: doc.name, text, doc: docId, ...(rev ? { rev } : {}) } });
}

/** Text of a revision (null: its object is missing). */
export async function textOfRevision(rev: string): Promise<string | null> {
  const b = backend();
  if (!b) return null;
  try {
    return revisionText(await b.getObject(rev));
  } catch {
    return null;
  }
}

export interface DocProps {
  number: string;
  kind: string;
  author: string;
  added: string;
  material: string;
  /** Mass in kg (null: not known, the part is not open or has no material). */
  mass: number | null;
  version: string;
}

/** Open part of a document (main branch), if any. */
const appIdOf = (d: ProjectDocument): string | null => docAtPath(fullPath(d.path)) ?? null;

/** Properties shown read-only at the top of the page: number, author, material, mass, last version. */
export async function docProps(d: ProjectDocument): Promise<DocProps> {
  const head = headVersion(d.id);
  const appId = appIdOf(d);
  const live = appId ? partDoc(appId) : undefined;
  let material = live?.material?.name ?? "";
  let density = live?.material?.density;
  if (!live && head) {
    const c = await contentOf(head.id).catch(() => null);
    const m = (c?.files?.["document.json"] as { material?: { name?: string; density?: number } } | undefined)?.material;
    material = m?.name ?? "";
    density = m?.density;
  }
  const props = appId ? (ws.masses[appId] ?? (ws.activeId === appId ? appState.mass : null)) : null;
  const mass = props?.volume !== undefined && density ? ((props.volume / 1000) * density) / 1000 : null;
  return {
    number: d.number?.code ?? "",
    kind: d.kind,
    author: d.addedBy,
    added: d.addedAt,
    material,
    mass,
    version: head ? `${shortId(head.id)} · ${head.author} · ${head.at.slice(0, 10)}${head.message ? ` · ${head.message}` : ""}` : "",
  };
}
