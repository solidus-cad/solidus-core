// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { parseRemote } from "./forge.ts";

/**
 * Links that open a project in cadycam, for a README, a forum or a chat: the online project (`project`, its id on the
 * cadycam server) or a third-party git repository (`repo`, its https address), and optionally one version of one
 * document (`doc` + `v`, a permalink opened read-only). The web link (app.cadycam.com) works everywhere; the desktop
 * link uses the cadycam:// scheme registered by the installers. The badge is an image of app.cadycam.com.
 */

export const APP_URL = "https://app.cadycam.com/";
export const BADGE_URL = "https://app.cadycam.com/badges/open-in-cadycam.svg";
export const BADGE_ALT = "Open in cadycam";

export interface ProjectLink {
  project?: string;
  repo?: string;
  doc?: string;
  v?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9._-]{1,128}$/;

/** https address of a repository page (`https://host/owner/repo`) from any remote URL (https, ssh, scp-like); null otherwise. */
export function repoWebUrl(remote: string): string | null {
  const r = parseRemote(remote);
  return r ? `https://${r.host}/${r.owner}/${r.repo}` : null;
}

/** Checked link: a project id or an https repository, doc and version together or not at all; null if unusable. */
export function checkLink(l: ProjectLink): ProjectLink | null {
  const out: ProjectLink = {};
  if (l.project) {
    if (!UUID.test(l.project)) return null;
    out.project = l.project.toLowerCase();
  } else if (l.repo) {
    const web = /^https:\/\//i.test(l.repo.trim()) ? repoWebUrl(l.repo) : null;
    if (!web) return null;
    out.repo = web;
  } else return null;
  if (l.doc || l.v) {
    if (!l.doc || !l.v || !ID.test(l.doc) || !ID.test(l.v)) return null;
    out.doc = l.doc;
    out.v = l.v;
  }
  return out;
}

const query = (l: ProjectLink, first: [string, string][] = []): string => {
  const p = new URLSearchParams(first);
  if (l.doc && l.v) {
    p.set("doc", l.doc);
    p.set("v", l.v);
  }
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** https://app.cadycam.com/?project=<id>[&doc=…&v=…] or ?repo=<https address>. */
export function webLink(l: ProjectLink): string {
  return `${APP_URL}${query(l, l.project ? [["project", l.project]] : [["repo", l.repo ?? ""]])}`;
}

/** cadycam://project/<id>[?doc=…&v=…] or cadycam://repo?url=<https address>[&doc=…&v=…]. */
export function desktopLink(l: ProjectLink): string {
  return l.project ? `cadycam://project/${l.project}${query(l)}` : `cadycam://repo${query(l, [["url", l.repo ?? ""]])}`;
}

/** Link read from a web address (its query), a cadycam:// link or bare query parameters; null if it holds none. */
export function parseLink(input: string | URLSearchParams): ProjectLink | null {
  let params: URLSearchParams;
  let project: string | null = null;
  if (typeof input !== "string") params = input;
  else {
    const s = input.trim();
    const desk = /^cadycam:\/\/(project|repo)(?:\/([^?#/]+))?\/?(?:\?([^#]*))?$/i.exec(s);
    if (desk) {
      params = new URLSearchParams(desk[3] ?? "");
      if (desk[1]!.toLowerCase() === "project") project = desk[2] ?? null;
      else if (!params.get("url")) return null;
      if (!project && desk[1]!.toLowerCase() === "project") return null;
      if (!project) params.set("repo", params.get("url")!);
    } else {
      try {
        params = new URL(s).searchParams;
      } catch {
        return null;
      }
    }
  }
  return checkLink({
    project: project ?? params.get("project") ?? undefined,
    repo: project ? undefined : (params.get("repo") ?? undefined),
    doc: params.get("doc") ?? undefined,
    v: params.get("v") ?? undefined,
  });
}

/** Markdown badge: the image links to the web link. */
export const badgeMarkdown = (l: ProjectLink): string => `[![${BADGE_ALT}](${BADGE_URL})](${webLink(l)})`;

/** HTML badge, for pages that do not render Markdown. */
export const badgeHtml = (l: ProjectLink): string =>
  `<a href="${webLink(l).replace(/&/g, "&amp;")}"><img src="${BADGE_URL}" alt="${BADGE_ALT}" height="28"></a>`;

/** Block of the README kept up to date by cadycam (between these markers; the rest of the file is the user's). */
export const README_START = "<!-- cadycam:links -->";
export const README_END = "<!-- /cadycam:links -->";

/** Contents of the block: the badge and the plain link once the repository address is known, a hint before. */
export function readmeBlock(repo: string | null): string {
  const web = repo ? repoWebUrl(repo) : null;
  const body = web
    ? `${badgeMarkdown({ repo: web })}\n\nOpen this project in cadycam: ${webLink({ repo: web })}`
    : "This project is made with [cadycam](https://cadycam.com). The “Open in cadycam” badge appears here once the repository has a remote.";
  return `${README_START}\n${body}\n${README_END}`;
}

/** README of a new repository: the project name, the links block, how the files are laid out. */
export function newReadme(name: string, repo: string | null): string {
  return `# ${name.trim() || "cadycam project"}\n\n${readmeBlock(repo)}\n\nParts, assemblies and drawings are stored unfolded (\`*.vpart.d/\`, \`*.vasm.d/\`, \`*.vdrw.d/\`), readable JSON that git can compare and merge. Open the folder with cadycam (desktop) to work on it.\n`;
}

/** The README with its links block refreshed; unchanged when the user removed the markers. */
export function withReadmeBlock(readme: string, repo: string | null): string {
  const a = readme.indexOf(README_START);
  const b = readme.indexOf(README_END, a + README_START.length);
  if (a < 0 || b < 0) return readme;
  return readme.slice(0, a) + readmeBlock(repo) + readme.slice(b + README_END.length);
}
