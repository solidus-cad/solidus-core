/**
 * User documentation (docs/user/*.md in French, docs/user/<lang>/*.md translated with the same file names), offered to
 * the documentation reader and to the modules that answer help questions (the help assistant of the AI module).
 * Loaded on demand: the chapters are not in the main bundle.
 */
import { uiLang } from "../i18n.ts";

export interface DocChapter {
  /** File name, e.g. "03-atelier-piece.md" (the same in every language). */
  file: string;
  /** Markdown text. */
  text: string;
}

const french = import.meta.glob<string>("../../../../docs/user/[0-9]*.md", { query: "?raw", import: "default" });
const translated = import.meta.glob<string>("../../../../docs/user/*/[0-9]*.md", { query: "?raw", import: "default" });

/** Chapters in the language asked (by default the interface's), the French chapter where no translation exists. */
export async function userDocs(l: string = uiLang()): Promise<DocChapter[]> {
  const byFile = new Map<string, () => Promise<string>>();
  for (const [path, load] of Object.entries(french)) byFile.set(path.split("/").pop()!, load);
  for (const [path, load] of Object.entries(translated)) {
    const [dir, file] = path.split("/").slice(-2);
    if (dir === l && byFile.has(file!)) byFile.set(file!, load);
  }
  const all = await Promise.all([...byFile].map(async ([file, load]) => ({ file, text: await load() })));
  return all.sort((a, b) => a.file.localeCompare(b.file));
}

/** Images of the documentation (docs/user/images), as URLs of the build: shown by the documentation reader. */
const images = import.meta.glob<string>("../../../../docs/user/images/*.{png,jpg,jpeg,gif,webp,svg}", { query: "?url", import: "default", eager: true });

/** URL of an image referenced by a chapter (`images/01-accueil.png`), undefined if unknown. */
export function docImageUrl(src: string): string | undefined {
  const name = src.split(/[\\/]/).pop();
  return Object.entries(images).find(([path]) => path.split("/").pop() === name)?.[1];
}
