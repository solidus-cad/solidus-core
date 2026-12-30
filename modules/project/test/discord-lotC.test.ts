import { describe, expect, it } from "vitest";
import { DISCORD_URL, discordLinks, isDiscordChannel, MAX_DISCORD_URL, normalizeDiscordUrl, ownDiscordUrl } from "../src/ui/discord.ts";
import { readProject, updateSettings } from "../src/engine/index.ts";

/** Discord link of a project (lot C): same checks as the server, what the interface shows. */

const CHANNEL = "https://discord.com/channels/1572292330025656340/1586688153115303996";

describe("normalizeDiscordUrl", () => {
  it("accepts a channel and the two forms of invitation", () => {
    expect(normalizeDiscordUrl(`  ${CHANNEL}\n`)).toBe(CHANNEL);
    expect(normalizeDiscordUrl("https://discord.gg/GQGWv9vSWd")).toBe("https://discord.gg/GQGWv9vSWd");
    expect(normalizeDiscordUrl(DISCORD_URL)).toBe(DISCORD_URL);
  });
  it("refuses other sites, other paths, query strings, plain http and too long links", () => {
    for (const bad of [
      "http://discord.gg/abc",
      "https://discord.com/channels/1",
      "https://discord.com/channels/1/x",
      "https://discord.com/channels/1/2/3",
      "https://discord.gg.example.com/abc",
      "https://example.com/discord.gg/abc",
      "https://discord.gg/abc#x",
      "https://discord.gg/abc?y",
      "javascript:alert(1)",
      `https://discord.gg/${"a".repeat(MAX_DISCORD_URL)}`,
      "",
      42,
      null,
    ])
      expect(normalizeDiscordUrl(bad), String(bad)).toBeNull();
  });
});

describe("links shown", () => {
  it("no link of its own: the general invitation alone", () => {
    expect(discordLinks(null)).toEqual({ main: DISCORD_URL, own: false, join: null });
  });
  it("a channel: the channel, and « Join the Discord server » next to it", () => {
    expect(isDiscordChannel(CHANNEL)).toBe(true);
    expect(discordLinks(CHANNEL)).toEqual({ main: CHANNEL, own: true, join: DISCORD_URL });
  });
  it("an invitation of the project: it alone", () => {
    expect(discordLinks("https://discord.gg/Rover42")).toEqual({ main: "https://discord.gg/Rover42", own: true, join: null });
  });
  it("online: the server's word only; local folder: the project file, checked", () => {
    expect(ownDiscordUrl({ online: true, serverUrl: CHANNEL, settings: { discordUrl: "https://discord.gg/other" } })).toBe(CHANNEL);
    expect(ownDiscordUrl({ online: true, serverUrl: null, settings: { discordUrl: CHANNEL } })).toBeNull();
    expect(ownDiscordUrl({ online: false, serverUrl: CHANNEL, settings: { discordUrl: "https://discord.gg/Rover42" } })).toBe("https://discord.gg/Rover42");
    // Written by hand in project.json: anything but Discord is ignored.
    expect(ownDiscordUrl({ online: false, settings: { discordUrl: "https://evil.example/" } })).toBeNull();
  });
});

describe("local project: settings.discordUrl in project.json", () => {
  const actor = { user: "alice", now: "2026-12-27T10:00:00Z" };
  const base = readProject({ format: 1, id: "p", name: "Rover", members: [{ name: "alice", role: "owner" }, { name: "bob", role: "contributor" }], documents: [] });

  it("kept by the engine through a settings change and a new reading of the file", () => {
    const p = updateSettings(base, { discordUrl: CHANNEL } as never, actor);
    const again = readProject(JSON.parse(JSON.stringify(p)));
    expect((again.settings as { discordUrl?: string }).discordUrl).toBe(CHANNEL);
    const kept = updateSettings(again, { reviewers: 2 }, actor);
    expect((kept.settings as { discordUrl?: string }).discordUrl).toBe(CHANNEL);
    const cleared = readProject(JSON.parse(JSON.stringify(updateSettings(kept, { discordUrl: undefined } as never, actor))));
    expect("discordUrl" in cleared.settings).toBe(false);
  });
  it("a contributor cannot change it", () => {
    expect(() => updateSettings(base, { discordUrl: CHANNEL } as never, { ...actor, user: "bob" })).toThrow();
  });
});
