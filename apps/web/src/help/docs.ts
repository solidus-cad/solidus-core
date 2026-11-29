/**
 * User documentation (docs/user/*.md, French), offered to the modules that answer help questions (the help
 * assistant of the AI module). Loaded on demand: the chapters are not in the main bundle.
 */
export interface DocChapter {
  /** File name, e.g. "03-atelier-piece.md". */
  file: string;
  /** Markdown text. */
  text: string;
}

const chapters = import.meta.glob<string>("../../../../docs/user/[0-9]*.md", { query: "?raw", import: "default" });

export async function userDocs(): Promise<DocChapter[]> {
  const all = await Promise.all(Object.entries(chapters).map(async ([path, load]) => ({ file: path.split("/").pop()!, text: await load() })));
  return all.sort((a, b) => a.file.localeCompare(b.file));
}

/** Images of the documentation (docs/user/images), as URLs of the build: shown by the documentation reader. */
const images = import.meta.glob<string>("../../../../docs/user/images/*.{png,jpg,jpeg,gif,webp,svg}", { query: "?url", import: "default", eager: true });

/** URL of an image referenced by a chapter (`images/01-accueil.png`), undefined if unknown. */
export function docImageUrl(src: string): string | undefined {
  const name = src.split(/[\\/]/).pop();
  return Object.entries(images).find(([path]) => path.split("/").pop() === name)?.[1];
}
