import { describe, expect, it } from "vitest";
import { badgeMarkdown, checkLink, desktopLink, newReadme, parseLink, README_END, README_START, repoWebUrl, webLink, withReadmeBlock } from "../src/engine/links.ts";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("project links", () => {
  it("builds web and desktop links, with a permalink", () => {
    expect(webLink({ project: ID })).toBe(`https://app.cadycam.com/?project=${ID}`);
    expect(webLink({ project: ID, doc: "d1", v: "abc" })).toBe(`https://app.cadycam.com/?project=${ID}&doc=d1&v=abc`);
    expect(desktopLink({ project: ID, doc: "d1", v: "abc" })).toBe(`cadycam://project/${ID}?doc=d1&v=abc`);
    expect(desktopLink({ repo: "https://github.com/a/b" })).toBe("cadycam://repo?url=https%3A%2F%2Fgithub.com%2Fa%2Fb");
  });

  it("reads back what it writes", () => {
    for (const l of [{ project: ID }, { project: ID, doc: "d1", v: "abc" }, { repo: "https://github.com/a/b", doc: "d.2", v: "f00" }]) {
      expect(parseLink(webLink(l))).toEqual(l);
      expect(parseLink(desktopLink(l))).toEqual(l);
    }
    expect(parseLink(new URLSearchParams(`project=${ID.toUpperCase()}`))).toEqual({ project: ID });
  });

  it("refuses what it should not open", () => {
    expect(parseLink("https://app.cadycam.com/")).toBeNull();
    expect(parseLink("https://app.cadycam.com/?project=../etc")).toBeNull();
    expect(parseLink("https://app.cadycam.com/?repo=file:///etc/passwd")).toBeNull();
    expect(parseLink("https://app.cadycam.com/?repo=git@github.com:a/b.git")).toBeNull();
    expect(checkLink({ project: ID, doc: "d1" })).toBeNull();
    expect(checkLink({ project: ID, doc: "d 1", v: "x" })).toBeNull();
    expect(parseLink("cadycam://project/")).toBeNull();
    expect(parseLink("cadycam://repo")).toBeNull();
    expect(parseLink("not a link")).toBeNull();
  });

  it("normalizes repository addresses", () => {
    expect(repoWebUrl("git@github.com:me/rover.git")).toBe("https://github.com/me/rover");
    expect(repoWebUrl("https://GitHub.com/me/rover.git/")).toBe("https://github.com/me/rover");
    expect(parseLink("https://app.cadycam.com/?repo=https%3A%2F%2Fgithub.com%2Fme%2Frover.git")).toEqual({ repo: "https://github.com/me/rover" });
  });

  it("keeps the README of the user, refreshing only its block", () => {
    const first = newReadme("Rover", null);
    expect(first).toContain("# Rover");
    expect(first).not.toContain("badges/open-in-cadycam.svg");
    const mine = first.replace("# Rover", "# Rover\n\nMy notes.");
    const next = withReadmeBlock(mine, "git@github.com:me/rover.git");
    expect(next).toContain("My notes.");
    expect(next).toContain(badgeMarkdown({ repo: "https://github.com/me/rover" }));
    expect(next.split(README_START).length).toBe(2);
    expect(withReadmeBlock(next, "git@github.com:me/rover.git")).toBe(next);
    const noMarkers = "# Hand written\n";
    expect(withReadmeBlock(noMarkers, "https://github.com/a/b")).toBe(noMarkers);
    expect(next.indexOf(README_END)).toBeGreaterThan(next.indexOf(README_START));
  });
});
