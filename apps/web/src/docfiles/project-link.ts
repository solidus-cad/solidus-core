import { hasModuleAction, runModuleAction } from "../host.ts";

/**
 * « Open in cadycam » links (README badge, permalink of a version): `?project=<id>` or `?repo=<https address>`, with
 * `doc` and `v`, on the web; `cadycam://project/<id>` and `cadycam://repo?url=…` on the desktop (launch.ts). Handed to
 * the project module (action `project.openLink`), which checks the link and asks before opening anything.
 */
export const PROJECT_LINK_ACTION = "project.openLink";
const PARAMS = ["project", "repo", "doc", "v"] as const;

/** Deep link of the address, removed from it once read (a reload does not ask again). */
export function openProjectFromUrl(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("project") && !url.searchParams.has("repo")) return;
  const link = Object.fromEntries(PARAMS.map((k) => [k, url.searchParams.get(k) ?? ""]).filter(([, v]) => v));
  for (const k of PARAMS) url.searchParams.delete(k);
  history.replaceState(history.state, "", url);
  if (hasModuleAction(PROJECT_LINK_ACTION)) runModuleAction(PROJECT_LINK_ACTION, link);
}

/** cadycam://project/… or cadycam://repo?… handed over by the desktop app; false for anything else. */
export function openProjectLink(path: string): boolean {
  if (!/^cadycam:\/\/(project|repo)\b/.test(path)) return false;
  if (hasModuleAction(PROJECT_LINK_ACTION)) runModuleAction(PROJECT_LINK_ACTION, path);
  return true;
}
