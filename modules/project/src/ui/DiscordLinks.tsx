import { createSignal, Show } from "solid-js";
import { openExternal } from "@app/desktop.ts";
import { busy, setProjectDiscord } from "./store.ts";
import { discordLinks, MAX_DISCORD_URL, normalizeDiscordUrl } from "./discord.ts";
import { canEditDiscord, projectOwnDiscord } from "./view-state.ts";
import { tt } from "./texts.ts";

/**
 * Discord of the project (lot C): its channel (or invitation), and « Join the Discord server » next to a channel (a
 * channel link opens only for the members of the server); without a link of its own, the general invitation.
 */
export function DiscordLinks() {
  const links = () => discordLinks(projectOwnDiscord());
  return (
    <p class="prj-discord" data-testid="prj-discord-links">
      <button class="link-btn" data-testid="prj-discord-open" title={links().main} onClick={() => openExternal(links().main)}>
        {tt(links().own ? "discord.project" : "discord.community")}
      </button>
      <Show when={links().join}>
        {(join) => (
          <>
            {" · "}
            <button class="link-btn" data-testid="prj-discord-join" title={join()} onClick={() => openExternal(join())}>
              {tt("discord.join")}
            </button>
          </>
        )}
      </Show>
    </p>
  );
}

/** Links, and for the managers a field to set or clear the project's own link (checked as the server does). */
export function DiscordSetting() {
  const [text, setText] = createSignal<string | null>(null);
  const value = () => text() ?? projectOwnDiscord() ?? "";
  const valid = () => !value().trim() || !!normalizeDiscordUrl(value());
  const changed = () => (normalizeDiscordUrl(value()) ?? (value().trim() ? value() : null)) !== projectOwnDiscord();
  const save = async () => {
    if (!valid()) return;
    const url = value().trim() ? normalizeDiscordUrl(value()) : null;
    if (await setProjectDiscord(url)) setText(null);
  };
  return (
    <div class="prj-discord-setting" data-testid="prj-discord">
      <h4>{tt("discord.title")}</h4>
      <DiscordLinks />
      <Show when={canEditDiscord()}>
        <div class="prj-row">
          <input
            type="text"
            data-testid="prj-discord-input"
            aria-label={tt("discord.field")}
            placeholder="https://discord.com/channels/…"
            maxLength={MAX_DISCORD_URL}
            value={value()}
            aria-invalid={!valid()}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && void save()}
          />
          <button class="btn primary" data-testid="prj-discord-save" disabled={busy() || !valid() || !changed()} onClick={() => void save()}>
            {tt("discord.save")}
          </button>
          <Show when={projectOwnDiscord()}>
            <button class="link-btn" data-testid="prj-discord-clear" disabled={busy()} onClick={() => void setProjectDiscord(null).then((ok) => ok && setText(null))}>
              {tt("discord.clear")}
            </button>
          </Show>
        </div>
        <p class={valid() ? "prj-hint" : "prj-hint warn"} data-testid="prj-discord-hint">
          {tt(valid() ? "discord.hint" : "discord.invalid")}
        </p>
      </Show>
    </div>
  );
}
