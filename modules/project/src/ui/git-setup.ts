/**
 * Decisions of the git setup, without I/O (unit tests): what a new project does with git, the ssh remote of a
 * repository address, the host rules (same as apps/desktop/src-tauri/src/ssh.rs), the `~/.ssh/config` block offered
 * for the cadycam key, and how to read the answer of `ssh -T`.
 */

/** What a project just created does with git. */
export type GitPlan = "init" | "reuse" | "no-git" | "web" | "online";

/**
 * A new project gets its git repository when the desktop app finds the system git; a folder already inside a
 * repository keeps it (no second `git init`); without git (web, git not installed) the project is created all the same.
 */
export function gitPlanAfterCreate(o: { desktop: boolean; local: boolean; gitFound: boolean; insideRepo: boolean }): GitPlan {
  if (!o.local) return "online";
  if (!o.desktop) return "web";
  if (!o.gitFound) return "no-git";
  return o.insideRepo ? "reuse" : "init";
}

/** Result of the automatic setup, told after « Project created ». */
export type AutoGit = "created" | "existing" | "no-git" | "web" | "online" | "failed";

/** Key of the text appended to the creation message (null: nothing to tell). */
export const autoGitNote = (r: AutoGit): "git.auto.created" | "git.auto.existing" | "git.auto.noGit" | "git.auto.web" | "git.auto.failed" | null =>
  r === "created" ? "git.auto.created" : r === "existing" ? "git.auto.existing" : r === "no-git" ? "git.auto.noGit" : r === "web" ? "git.auto.web" : r === "failed" ? "git.auto.failed" : null;

/** Host name or IPv4 address: labels of letters, digits and `-` (not at their ends), 253 characters at most. */
export function validSshHost(h: string): boolean {
  if (!h || h.length > 253 || h.startsWith(".") || h.endsWith(".")) return false;
  return h.split(".").every((l) => l.length >= 1 && l.length <= 63 && /^[A-Za-z0-9-]+$/.test(l) && !l.startsWith("-") && !l.endsWith("-"));
}

/** User of an ssh address: `git`, or a plain name (letters, digits, `._-`, not starting with a sign). */
export const validSshUser = (u: string): boolean => u === "git" || (u.length <= 32 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(u));

export interface SshRemote {
  user: string;
  host: string;
  port: number | null;
}

/** The ssh side of a repository address (`ssh://[user@]host[:port]/…` or `user@host:…`); null for https or a bad one. */
export function sshRemote(url: string): SshRemote | null {
  const u = url.trim();
  let m = /^ssh:\/\/(?:([^@/]+)@)?([^:/]+)(?::(\d{1,5}))?\//.exec(u);
  if (m) {
    const user = m[1] ?? "git";
    const port = m[3] ? Number(m[3]) : null;
    if (!validSshUser(user) || !validSshHost(m[2]!) || (port !== null && (port < 1 || port > 65535))) return null;
    return { user, host: m[2]!, port };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return null;
  m = /^([^@:/]+)@([^:/]+):/.exec(u);
  if (m && validSshUser(m[1]!) && validSshHost(m[2]!)) return { user: m[1]!, host: m[2]!, port: null };
  return null;
}

/** File of the key cadycam creates (never an existing key: ssh.rs refuses to overwrite one). */
export const CADYCAM_KEY = "~/.ssh/id_ed25519_cadycam";

/** Block offered for `~/.ssh/config` (appended only on an explicit click, after being shown). */
export const sshConfigBlock = (host: string): string => `Host ${host}\n  IdentityFile ${CADYCAM_KEY}\n  IdentitiesOnly yes\n`;

/** Page where the public key is pasted, for the forges whose address is known. */
export function keySettingsUrl(host: string): string | null {
  const h = host.toLowerCase();
  if (h === "github.com" || h === "ssh.github.com") return "https://github.com/settings/keys";
  if (h === "gitlab.com") return "https://gitlab.com/-/user_settings/ssh_keys";
  if (h === "codeberg.org") return "https://codeberg.org/user/settings/keys";
  return null;
}

/** What the answer of `ssh -T` means. */
export type SshVerdict = "ok" | "denied" | "host-key" | "unreachable" | "unknown";

/**
 * GitHub, GitLab, Gitea and Codeberg greet a known key and close (exit 1, « successfully authenticated », « Welcome »);
 * a NAS account opens a shell that ends at once (exit 0).
 */
export function sshVerdict(code: number, output: string): SshVerdict {
  const o = output.toLowerCase();
  if (/successfully authenticated|welcome to|you've successfully|hi .+!|logged in as/.test(o)) return "ok";
  if (/host key verification failed|remote host identification has changed/.test(o)) return "host-key";
  if (/permission denied|no more authentication methods|too many authentication failures/.test(o)) return "denied";
  if (/could not resolve|connection timed out|connection refused|network is unreachable|no route to host|operation timed out/.test(o)) return "unreachable";
  return code === 0 ? "ok" : "unknown";
}
