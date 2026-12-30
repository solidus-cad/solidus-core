import { describe, expect, it } from "vitest";
import { autoGitNote, gitPlanAfterCreate, keySettingsUrl, sshConfigBlock, sshRemote, sshVerdict, validSshHost, validSshUser } from "../src/ui/git-setup.ts";

/** Decisions of the git setup (git-setup.ts): new project and git, ssh address, host rules (same as ssh.rs), ssh -T. */

describe("git after File › New project", () => {
  const plan = (o: Partial<Parameters<typeof gitPlanAfterCreate>[0]>) => gitPlanAfterCreate({ desktop: true, local: true, gitFound: true, insideRepo: false, ...o });
  it("desktop with git: init, or the repository the folder is already in kept", () => {
    expect(plan({})).toBe("init");
    expect(plan({ insideRepo: true })).toBe("reuse");
  });
  it("never blocks: no git, the web, an online project", () => {
    expect(plan({ gitFound: false })).toBe("no-git");
    expect(plan({ desktop: false, gitFound: false })).toBe("web");
    expect(plan({ local: false })).toBe("online");
  });
  it("note told after « Project created »", () => {
    expect(autoGitNote("created")).toBe("git.auto.created");
    expect(autoGitNote("existing")).toBe("git.auto.existing");
    expect(autoGitNote("no-git")).toBe("git.auto.noGit");
    expect(autoGitNote("web")).toBe("git.auto.web");
    expect(autoGitNote("failed")).toBe("git.auto.failed");
    expect(autoGitNote("online")).toBeNull();
  });
});

describe("ssh address of a remote", () => {
  it("scp-like and ssh:// addresses, user and port", () => {
    expect(sshRemote("git@github.com:ana/robot.git")).toEqual({ user: "git", host: "github.com", port: null });
    expect(sshRemote("ssh://git@codeberg.org/ana/robot.git")).toEqual({ user: "git", host: "codeberg.org", port: null });
    expect(sshRemote("ssh://ana@nas.local:2222/volume1/git/robot.git")).toEqual({ user: "ana", host: "nas.local", port: 2222 });
    expect(sshRemote("ssh://192.168.1.20/git/robot.git")).toEqual({ user: "git", host: "192.168.1.20", port: null });
  });
  it("https and bad addresses: none", () => {
    for (const u of ["https://github.com/ana/robot.git", "", "robot", "file:///srv/r.git", "-oProxyCommand=x@h:a", "git@-oProxy:a", "ssh://git@h:99999/a", "ssh://-l@h/a", "git@h a:b"]) expect(sshRemote(u), u).toBeNull();
  });
  it("host and user rules (ssh.rs has the same)", () => {
    for (const h of ["github.com", "nas", "192.168.1.20", "a-b.c"]) expect(validSshHost(h), h).toBe(true);
    for (const h of ["", "-oProxyCommand=x", "a..b", ".a", "a.", "-a.com", "a-.com", "a b", "a@b", "a:22", "a/b", "[::1]", "a".repeat(64)]) expect(validSshHost(h), h).toBe(false);
    expect(validSshUser("git")).toBe(true);
    for (const u of ["", "-l", "a b", "a@b", "root;x", "u".repeat(33)]) expect(validSshUser(u), u).toBe(false);
  });
});

describe("key and connection test", () => {
  it("config block offered, page of the forge", () => {
    expect(sshConfigBlock("nas")).toBe("Host nas\n  IdentityFile ~/.ssh/id_ed25519_cadycam\n  IdentitiesOnly yes\n");
    expect(keySettingsUrl("GitHub.com")).toBe("https://github.com/settings/keys");
    expect(keySettingsUrl("codeberg.org")).toBe("https://codeberg.org/user/settings/keys");
    expect(keySettingsUrl("nas")).toBeNull();
  });
  it("answers of ssh -T", () => {
    expect(sshVerdict(1, "Hi ana! You've successfully authenticated, but GitHub does not provide shell access.")).toBe("ok");
    expect(sshVerdict(0, "")).toBe("ok");
    expect(sshVerdict(255, "git@github.com: Permission denied (publickey).")).toBe("denied");
    expect(sshVerdict(255, "Host key verification failed.")).toBe("host-key");
    expect(sshVerdict(255, "ssh: Could not resolve hostname nas: Name or service not known")).toBe("unreachable");
    expect(sshVerdict(255, "ssh: connect to host nas port 22: Connection timed out")).toBe("unreachable");
    expect(sshVerdict(1, "something else")).toBe("unknown");
  });
});
