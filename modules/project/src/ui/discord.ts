/**
 * Discord link of a project (lot C): a channel of a Discord server or an invitation, set by the managers, shown by the
 * Discord button of the ribbon, the summary of the project and the Members view instead of the general invitation of
 * cadycam. Same rules as the server (src/projects/discord.ts, migration 063). Online project: `discordUrl` of the
 * server's answer; local folder: `settings.discordUrl` of `.cadycam/project.json` (shared with the folder, by git…).
 */

/** General invitation to the cadycam community server. */
export const DISCORD_URL = "https://discord.com/invite/GQGWv9vSWd";
/** Length of a link (the server refuses longer ones). */
export const MAX_DISCORD_URL = 200;

const CHANNEL = /^https:\/\/discord\.com\/channels\/\d{1,25}\/\d{1,25}$/;
const INVITE = /^https:\/\/(?:discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,64}$/;

/** The link if it is a channel or an invitation of Discord (spaces around removed), else null. */
export function normalizeDiscordUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length > MAX_DISCORD_URL) return null;
  return CHANNEL.test(s) || INVITE.test(s) ? s : null;
}

/** A channel link: it opens only for the members of its server (the invitation to the server is shown next to it). */
export const isDiscordChannel = (url: string | null | undefined): boolean => !!url && CHANNEL.test(url);

/** Own link of the project: the server's word for an online project, the project file for a local one (checked). */
export function ownDiscordUrl(i: { online: boolean; serverUrl?: string | null; settings?: { discordUrl?: unknown } | null }): string | null {
  return normalizeDiscordUrl(i.online ? i.serverUrl : i.settings?.discordUrl);
}

/** What the interface shows: the project's link (or the general invitation), and the invitation too for a channel. */
export function discordLinks(own: string | null): { main: string; own: boolean; join: string | null } {
  if (!own) return { main: DISCORD_URL, own: false, join: null };
  return { main: own, own: true, join: isDiscordChannel(own) ? DISCORD_URL : null };
}
