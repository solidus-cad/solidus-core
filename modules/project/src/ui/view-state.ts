import { createEffect, createRoot, createSignal, on } from "solid-js";
import { hideHome, homeActive } from "@app/home/home.ts";
import { ws } from "@app/workspace.ts";
import { closeMeasure } from "@app/measure.ts";
import { closeModuleOverlays } from "@app/host.ts";
import type { OnlineProject } from "./server-backend.ts";
import { canDecide, invitations, isOnline, listProjectsOnline, online, project, recentProjects, resumable, signedIn } from "./store.ts";
import { DISCORD_URL, ownDiscordUrl } from "./discord.ts";
import { canModerate } from "./moderation.ts";
import { effectiveSubview, projectTabVisible, type Subview } from "./view-logic.ts";

/**
 * State of the Project ribbon tab: shown or not, its central view open or not, the sub-view chosen. The view closes
 * by itself when another document becomes active, when the Home tab comes back, or on a click on another ribbon tab.
 */

const [viewOpen, setViewOpen] = createSignal(false);
const [asked, setAsked] = createSignal<Subview>("architecture");
export { viewOpen as projectViewOpen };

/** Online projects of the account (owner or member), read when the account signs in and when « My projects » opens. */
const [onlineMine, setOnlineMine] = createSignal<OnlineProject[]>([]);
export { onlineMine };
export async function loadOnlineMine(): Promise<void> {
  if (!signedIn()) return void setOnlineMine([]);
  try {
    setOnlineMine(await listProjectsOnline("mine"));
  } catch {
    /* server out of reach: the list stays as it was */
  }
}

const ctx = () => ({ open: !!project(), canModerate: canModerate() });
/** Sub-view shown (the one asked if it is offered). */
export const subview = (): Subview => effectiveSubview(asked(), ctx());
export const setSubview = (s: Subview): void => void setAsked(s);

/** The Project tab is in the ribbon. */
export const projectTabShown = (): boolean =>
  projectTabVisible({ open: !!project(), recent: recentProjects().length, onlineMine: onlineMine().length, invitations: invitations().length, resumable: !!resumable() });

/** Opens the Project view (a sub-view given, or the last one). */
export function openProjectView(s?: Subview): void {
  closeMeasure();
  closeModuleOverlays();
  hideHome();
  if (s) setAsked(s);
  setViewOpen(true);
  if (subview() === "projects") void loadOnlineMine();
}
export const closeProjectView = (): void => void setViewOpen(false);

export { DISCORD_URL };

/** Own Discord link of the open project (lot C): channel or invitation set by its managers; null: none. */
export const projectOwnDiscord = (): string | null => {
  const p = project();
  if (!p) return null;
  return ownDiscordUrl({ online: isOnline(), serverUrl: online()?.discordUrl, settings: p.settings as { discordUrl?: unknown } });
};

/** Discord of the project: its own link when set, else the general invitation of the cadycam community server. */
export const projectDiscordUrl = (): string => projectOwnDiscord() ?? DISCORD_URL;

/**
 * May the user change the Discord link? Online: owner and maintainers, the designated moderators of an official
 * project, the cadycam moderation (the server checks it again); local folder: owner and maintainers.
 */
export function canEditDiscord(): boolean {
  if (!project()) return false;
  if (!isOnline()) return canDecide();
  const o = online();
  if (!o?.me || o.moderation?.banned) return false;
  if (o.moderation?.platform) return true;
  if (o.me.role === "owner" || o.me.role === "maintainer") return true;
  return !!o.official && !!o.members.find((m) => m.name === o.me!.name)?.moderator;
}

let installed = false;
/** Closing rules of the view (once, at activation). */
export function installProjectView(): void {
  if (installed) return;
  installed = true;
  createRoot(() => {
    createEffect(on(() => ws.activeId, () => setViewOpen(false), { defer: true }));
    createEffect(on(homeActive, (on) => on && setViewOpen(false), { defer: true }));
    createEffect(on(signedIn, () => void loadOnlineMine()));
    // No project left at all (closed, nothing else known): nothing to show.
    createEffect(() => {
      if (viewOpen() && !projectTabShown()) setViewOpen(false);
    });
  });
  // Another ribbon tab or step clicked: back to the document (its workbench opens as usual).
  document.addEventListener(
    "click",
    (e) => {
      if (!viewOpen()) return;
      const tab = (e.target as Element | null)?.closest?.('.ribbon-tabs [role="tab"], .ribbon-rail [role="tab"], .doc-tabs [role="tab"]');
      if (tab && tab.getAttribute("data-tab") !== PROJECT_TAB) setViewOpen(false);
    },
    true,
  );
}

/** Id of the Project ribbon tab. */
export const PROJECT_TAB = "project";
