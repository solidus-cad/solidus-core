// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { strFromU8 } from "fflate";
import { keptInVersion, makeContent, PROJECT_DIR } from "./content.ts";
import { canonicalJson, isSha256, sha256Hex } from "./hash.ts";
import { documentAt } from "./project.ts";
import { foldedPath, foldEntries, safeRelative, UNFOLD_MANIFEST, unfoldedPath } from "./unfold.ts";
import { contentHash, readVersion } from "./versions.ts";
import type { ContentObject, Project, Version } from "./types.ts";

/**
 * A project folder as a git repository (hybrid storage: git keeps the documents, unfolded, and the project files of
 * `.cadycam/`; the cadycam server keeps reservations, tasks, votes and real time). The system `git` runs the commands:
 * on the desktop through a Tauri command (apps/desktop/src-tauri/src/git.rs), which checks the arguments again with the
 * same rules as `checkGitArgs`; in tests through Node. Only a few subcommands, with fixed options, are allowed; paths
 * stay inside the project folder.
 */

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `git <args>` in the project folder; `env`: author and committer only. */
export type GitRunner = (args: string[], env?: GitEnv) => Promise<GitResult>;
export type GitEnv = Partial<Record<"GIT_AUTHOR_NAME" | "GIT_AUTHOR_EMAIL" | "GIT_COMMITTER_NAME" | "GIT_COMMITTER_EMAIL", string>>;
export const GIT_ENV_KEYS = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;

export const LOG_FORMAT = "--format=%H%x1f%an%x1f%aI%x1f%s%x1f%(trailers:key=Cadycam-Version,valueonly,separator=%x1d)%x1e";
export const VERSION_TRAILER = "Cadycam-Version";

/**
 * Git mode: git is the history. Each project version is an annotated tag `cadycam/<docId>/<n>-<id12>` on the commit
 * that carries it (n: generation of the version, id12: start of its id, so two people never make the same tag); the tag
 * message holds the version and its content object as canonical JSON. `.cadycam/versions/` and `.cadycam/objects/` are
 * not committed (GITIGNORE): they are a cache rebuilt from the tags after a clone or a pull (`versionTags`).
 */
export const VERSION_TAG_PREFIX = "cadycam/";
export const VERSION_TAG_REFS = "refs/tags/cadycam/";
export const TAG_FORMAT = "--format=%(refname:strip=2)%1f%(contents)%1e";
export const TAG_NAME_FORMAT = "--format=%(refname:strip=2)";
/** Message of the tag being made (a file: a content object is too long for a command line on Windows). */
export const TAG_MESSAGE_FILE = `${PROJECT_DIR}/cache/tag-message.txt`;
/** Zip of the unfolded folder of a document at a tagged commit (`git archive`), read to rebuild the version's object. */
export const TAG_ARCHIVE_FILE = `${PROJECT_DIR}/cache/tag-archive.zip`;
/** Tags made here and not pushed yet (made again on the new commit if a rebase moved it away). */
export const PENDING_TAGS_FILE = `${PROJECT_DIR}/cache/pending-tags.json`;
/** Derived folders, never committed (removed from the index of a repository made before this rule). */
export const DERIVED_DIRS = [`${PROJECT_DIR}/objects`, `${PROJECT_DIR}/versions`] as const;

export class GitError extends Error {
  constructor(
    readonly code: "refused" | "failed" | "conflict" | "dirty" | "no-git",
    readonly detail = "",
  ) {
    super(`${code}${detail ? `: ${detail}` : ""}`);
    this.name = "GitError";
  }
}

// --- Allowed commands ----------------------------------------------------------------------------------------------------

const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
/** Remote of a project: https, ssh or scp-like `git@host:owner/repo` (GitHub, GitLab, Gitea, Codeberg, self-hosted); never `ext::`, a local path or an option. */
const URL_RE = /^(https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?\/|ssh:\/\/([A-Za-z0-9][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?\/|[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:)[A-Za-z0-9._~%/+-]*$/;
const validBranch = (b: string) => BRANCH.test(b) && !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock") && !b.includes("//");
const validPath = (p: string) => p === "." || (safeRelative(p) && !p.startsWith("-") && p.split("/")[0] !== ".git");
const validText = (s: string) => s.length > 0 && s.length <= 10000 && !s.includes("\0");
const TAG_RE = /^cadycam\/[A-Za-z0-9_-]{1,64}\/[1-9][0-9]{0,5}-[0-9a-f]{12}$/;
export const validVersionTag = (t: string): boolean => TAG_RE.test(t);
/** Refspec of a push of HEAD to a pull request branch (`HEAD:refs/heads/cadycam-pr/…`). */
export const PR_REFSPEC = "HEAD:refs/heads/";

/**
 * Are these arguments one of the allowed commands? (The same rules as the desktop command.) No `-c`, no hooks options,
 * no arbitrary flags: each subcommand has its fixed forms.
 */
export function checkGitArgs(args: readonly string[]): boolean {
  const [sub, ...a] = args;
  const is = (...xs: string[]) => a.length === xs.length && xs.every((x, i) => a[i] === x);
  switch (sub) {
    case "clone":
      // Into the (empty) folder the command runs in.
      return a.length === 3 && a[0] === "--" && URL_RE.test(a[1]!) && !a[1]!.includes("..") && a[2] === ".";
    case "init":
      return is() || (a.length === 2 && a[0] === "-b" && validBranch(a[1]!));
    case "status":
      return is("--porcelain=v1", "-b", "-z");
    case "add":
      return a.length >= 3 && a[0] === "-A" && a[1] === "--" && a.slice(2).every(validPath);
    case "commit":
      // Never signed: a signing setup of the user (commit.gpgSign) must not stop the project's commits.
      return a.length === 3 && a[0] === "--no-gpg-sign" && a[1] === "-m" && validText(a[2]!);
    case "pull":
      return (a.length === 1 || (a.length === 3 && REMOTE.test(a[1]!) && validBranch(a[2]!))) && (a[0] === "--ff-only" || a[0] === "--rebase");
    case "push": {
      const b = a[0] === "--follow-tags" ? a.slice(1) : a;
      // HEAD to a pull request branch of cadycam (level 2: a proposal pushed for review, never a force push).
      const pr = (r: string) => r.startsWith(PR_REFSPEC) && r.slice(PR_REFSPEC.length).startsWith("cadycam-pr/") && validBranch(r.slice(PR_REFSPEC.length));
      return (b.length === 2 && REMOTE.test(b[0]!) && (validBranch(b[1]!) || pr(b[1]!))) || (b.length === 3 && b[0] === "-u" && REMOTE.test(b[1]!) && validBranch(b[2]!));
    }
    case "tag":
      return a.length === 7 && a[0] === "-a" && a[1] === "-f" && a[2] === "--no-sign" && a[3] === "-F" && a[4] === TAG_MESSAGE_FILE && validVersionTag(a[5]!) && a[6] === "HEAD";
    case "archive":
      // The unfolded folder of a document at a version tag, into the fixed cache file.
      return (
        a.length === 6 && a[0] === "--format=zip" && a[1] === "-o" && a[2] === TAG_ARCHIVE_FILE && a[3]!.startsWith("refs/tags/") && validVersionTag(a[3]!.slice(10)) && validPath(a[5]!) && a[5] !== "." && a[4] === "--"
      );
    case "for-each-ref":
      return is(TAG_FORMAT, VERSION_TAG_REFS) || is("--no-merged", "HEAD", TAG_NAME_FORMAT, VERSION_TAG_REFS);
    case "rm":
      return is("-r", "-q", "--cached", "--ignore-unmatch", "--", ...DERIVED_DIRS);
    case "log":
      return a.length === 3 && a[0] === "-n" && /^[1-9][0-9]{0,3}$/.test(a[1]!) && a[2] === LOG_FORMAT;
    case "remote":
      return is("-v") || (a.length === 3 && (a[0] === "add" || a[0] === "set-url") && REMOTE.test(a[1]!) && URL_RE.test(a[2]!));
    case "checkout":
      return a.length === 3 && (a[0] === "--ours" || a[0] === "--theirs") && a[1] === "--" && validPath(a[2]!) && a[2] !== ".";
    case "rebase":
    case "merge":
      return is("--abort") || (sub === "rebase" && (is("--continue") || is("--show-current-patch")));
    case "rev-parse":
      return is("--abbrev-ref", "HEAD") || is("--is-inside-work-tree");
    case "fetch":
      // A named remote only (no URL, no refspec, no option).
      return a.length === 1 && REMOTE.test(a[0]!);
    case "reset": {
      // Local branch back to its remote branch, keeping local changes or refusing (never --hard): a proposal refused on the forge.
      const at = a[1]?.indexOf("/") ?? -1;
      return a.length === 2 && a[0] === "--keep" && at > 0 && REMOTE.test(a[1]!.slice(0, at)) && validBranch(a[1]!.slice(at + 1));
    }
    default:
      return false;
  }
}

export const validRemoteUrl = (u: string): boolean => URL_RE.test(u.trim());
export const validGitBranch = validBranch;

// --- Parsing ---------------------------------------------------------------------------------------------------------------

export interface GitFileStatus {
  path: string;
  /** Two-letter porcelain code ("M ", "??", "UU"…). */
  code: string;
}

export interface GitStatus {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
  /** Files left in conflict by a merge or a rebase. */
  conflicts: string[];
}

const CONFLICT_CODES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** `git status --porcelain=v1 -b -z`. */
export function parseStatus(out: string): GitStatus {
  const parts = out.split("\0");
  const s: GitStatus = { branch: "", upstream: null, ahead: 0, behind: 0, files: [], conflicts: [] };
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!;
    if (!line) continue;
    if (line.startsWith("## ")) {
      let head = line.slice(3).replace(/^(No commits yet on |Initial commit on )/, "");
      const bracket = / \[(.*)\]$/.exec(head);
      if (bracket) head = head.slice(0, bracket.index);
      const [branch = "", upstream] = head.split("...");
      s.branch = branch;
      s.upstream = upstream ?? null;
      s.ahead = Number(/ahead (\d+)/.exec(bracket?.[1] ?? "")?.[1] ?? 0);
      s.behind = Number(/behind (\d+)/.exec(bracket?.[1] ?? "")?.[1] ?? 0);
      continue;
    }
    const code = line.slice(0, 2);
    const path = line.slice(3);
    // Renamed / copied: the original path follows in the next field.
    if (code[0] === "R" || code[0] === "C") i++;
    s.files.push({ code, path });
    if (CONFLICT_CODES.has(code)) s.conflicts.push(path);
  }
  return s;
}

export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  subject: string;
  /** Project versions recorded with the commit: `docId versionId`. */
  versions: { docId: string; version: string }[];
}

export function parseLog(out: string): GitCommit[] {
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n+/, ""))
    .filter(Boolean)
    .map((r) => {
      const [hash = "", author = "", date = "", subject = "", trailers = ""] = r.split("\x1f");
      const versions = trailers
        .split(/[\x1d\n]/)
        .map((t) => t.trim().split(/\s+/))
        .filter((x) => x.length >= 2 && x[0] && /^[0-9a-f]{64}$/.test(x[1]!))
        .map(([docId, version]) => ({ docId: docId!, version: version! }));
      return { hash, author, date, subject, versions };
    });
}

// --- Repository files --------------------------------------------------------------------------------------------------------

export const GITATTRIBUTES = `# cadycam: documents unfolded (Name.vpart.d/), readable JSON merged as text; derived geometry in LFS.
*.json text eol=lf
.cadycam/comments/**/ids.txt text eol=lf merge=union
.cadycam/discussion/ids.txt text eol=lf merge=union
.cadycam/polls/**/voters.txt text eol=lf merge=union
discussion/**/*.md text eol=lf
wiki/**/*.md text eol=lf
*.brp filter=lfs diff=lfs merge=lfs -text
*.bin filter=lfs diff=lfs merge=lfs -text
*.jpg filter=lfs diff=lfs merge=lfs -text
*.vpart binary
*.vasm binary
*.vdrw binary
*.vcam binary
`;

export const GITIGNORE = `# cadycam: the documents are kept unfolded (Name.vpart.d/); the archives are rebuilt from them.
*.vpart
*.vasm
*.vdrw
*.vcam
*.tmp-solidus
# Local working copies, read-only version copies and caches of the project.
${PROJECT_DIR}/work/
${PROJECT_DIR}/snapshots/
${PROJECT_DIR}/cache/
${PROJECT_DIR}/remote.json
# Git is the history: versions are annotated tags (cadycam/<docId>/<n>-<id>); these folders are rebuilt from them.
${PROJECT_DIR}/versions/
${PROJECT_DIR}/objects/
`;

/** Adds the lines of `wanted` missing from `current` (a file the user edited keeps their lines). */
export function mergeLines(current: string | null, wanted: string): string {
  if (!current) return wanted;
  const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = wanted.split("\n").filter((l) => l.trim() && !l.startsWith("#") && !have.has(l.trim()));
  if (!missing.length) return current;
  return `${current.replace(/\n*$/, "\n")}${missing.join("\n")}\n`;
}

// --- Conflicts ---------------------------------------------------------------------------------------------------------------

export interface ConflictItem {
  /** File in conflict (relative to the project folder). */
  path: string;
  /** Project document concerned (by its unfolded folder), if any. */
  docId?: string;
  docName?: string;
  /** What the file holds in the document: "document" (its skeleton), "features", "mates"…; "project" for `.cadycam/`. */
  part: string;
  /** Id of the item (feature, component, mate…), when the file is one item. */
  itemId?: string;
}

/** What each conflicting file is, in the terms of the project: which document, which feature or mate. */
export function describeConflicts(paths: readonly string[], project: Project | null): ConflictItem[] {
  return paths.map((path) => {
    const res = /^\.cadycam\/reservations\/([^/]+)\.json$/.exec(path);
    if (res) {
      const doc = project?.documents.find((d) => d.id === res[1]);
      return { path, part: "reservation", docId: res[1]!, ...(doc ? { docName: doc.name } : {}) };
    }
    // Badges of a document (lot 12): mergeDocBadges (badges.ts) joins both sides; « keep mine / theirs » also works.
    const badges = /^\.cadycam\/badges\/([^/]+)\.json$/.exec(path);
    if (badges) {
      const doc = project?.documents.find((d) => d.id === badges[1]);
      return { path, part: "badges", docId: badges[1]!, ...(doc ? { docName: doc.name } : {}) };
    }
    if (path.startsWith(`${PROJECT_DIR}/`)) return { path, part: "project" };
    const segs = path.split("/");
    for (let i = segs.length - 1; i >= 1; i--) {
      const docPath = foldedPath(segs.slice(0, i).join("/"));
      if (!docPath) continue;
      const doc = project ? documentAt(project, docPath) : undefined;
      const inner = segs.slice(i);
      const base: ConflictItem = { path, part: "document", ...(doc ? { docId: doc.id, docName: doc.name } : { docName: docPath.split("/").pop() }) };
      if (inner.length === 1) return { ...base, part: inner[0] === UNFOLD_MANIFEST ? "manifest" : inner[0]!.replace(/\.json$/, "") };
      const file = inner.at(-1)!;
      return { ...base, part: inner.at(-2)!, itemId: file.replace(/\.json$/, "") };
    }
    return { path, part: "file" };
  });
}

// --- Repository ----------------------------------------------------------------------------------------------------------------

export interface Author {
  name: string;
  email?: string;
}

/** E-mail of a member without one: stable, never delivered. */
export const authorEmail = (a: Author): string => a.email?.trim() || `${(a.name.normalize("NFD").replace(/[^\w.-]+/g, ".").replace(/^\.+|\.+$/g, "") || "member").toLowerCase()}@users.noreply.cadycam.com`;

const identity = (a: Author): GitEnv => {
  const email = authorEmail(a);
  return { GIT_AUTHOR_NAME: a.name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: a.name, GIT_COMMITTER_EMAIL: email };
};

/** Commit message with the versions it carries, as git trailers (`Cadycam-Version: <docId> <versionId>`). */
export function commitMessage(message: string, versions: readonly { docId: string; version: string }[]): string {
  const m = message.trim() || "cadycam";
  if (!versions.length) return m;
  return `${m}\n\n${versions.map((v) => `${VERSION_TRAILER}: ${v.docId} ${v.version}`).join("\n")}`;
}

/** Repository operations over a runner; every command is checked before it runs. */
export class GitRepo {
  constructor(private readonly runner: GitRunner) {}

  async run(args: string[], env?: GitEnv): Promise<GitResult> {
    if (!checkGitArgs(args)) throw new GitError("refused", args[0] ?? "");
    return this.runner(args, env);
  }

  private async ok(args: string[], env?: GitEnv): Promise<string> {
    const r = await this.run(args, env);
    if (r.code !== 0) throw new GitError("failed", (r.stderr || r.stdout).trim());
    return r.stdout;
  }

  /** Clones `url` into the empty folder the runner works in (credentials: the system git's helper or ssh agent). */
  async clone(url: string): Promise<void> {
    await this.ok(["clone", "--", url.trim(), "."]);
  }

  async isRepo(): Promise<boolean> {
    const r = await this.run(["rev-parse", "--is-inside-work-tree"]);
    return r.code === 0 && r.stdout.trim() === "true";
  }

  init(branch = "main"): Promise<string> {
    return this.ok(["init", "-b", branch]);
  }

  async status(): Promise<GitStatus> {
    return parseStatus(await this.ok(["status", "--porcelain=v1", "-b", "-z"]));
  }

  async rebasing(): Promise<boolean> {
    // Not REBASE_HEAD: git leaves it behind once the rebase is over.
    return (await this.run(["rebase", "--show-current-patch"])).code === 0;
  }

  /** Stages everything and commits; false when there was nothing to commit. */
  async commitAll(message: string, author: Author, versions: readonly { docId: string; version: string }[] = []): Promise<boolean> {
    await this.ok(["add", "-A", "--", "."]);
    if (!(await this.status()).files.length) return false;
    const email = authorEmail(author);
    const env: GitEnv = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: email };
    await this.ok(["commit", "--no-gpg-sign", "-m", commitMessage(message, versions)], env);
    return true;
  }

  async log(n = 50): Promise<GitCommit[]> {
    const r = await this.run(["log", "-n", String(n), LOG_FORMAT]);
    return r.code === 0 ? parseLog(r.stdout) : []; // no commit yet
  }

  async remotes(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const line of (await this.ok(["remote", "-v"])).split("\n")) {
      const m = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
      if (m) out[m[1]!] = m[2]!;
    }
    return out;
  }

  async setRemote(url: string, name = "origin"): Promise<void> {
    const have = await this.remotes();
    await this.ok(["remote", have[name] ? "set-url" : "add", name, url.trim()]);
  }

  /**
   * Pull of the current branch. Conflicts are left in the working tree (resolved with `resolve`, then `continue`);
   * other failures throw. "ff-only": refused when both sides changed (nothing is touched).
   */
  async pull(mode: "ff-only" | "rebase", remote?: string, branch?: string, author?: Author): Promise<{ conflicts: string[] }> {
    const args = ["pull", mode === "ff-only" ? "--ff-only" : "--rebase", ...(remote && branch ? [remote, branch] : [])];
    // A rebase writes commits again: the member is their committer (no identity needed in the git config).
    const r = await this.run(args, author ? identity(author) : undefined);
    if (r.code === 0) return { conflicts: [] };
    const s = await this.status();
    if (s.conflicts.length) return { conflicts: s.conflicts };
    throw new GitError("failed", (r.stderr || r.stdout).trim());
  }

  /** Push of the branch with the version tags of the commits pushed. */
  async push(remote: string, branch: string, setUpstream = false): Promise<void> {
    await this.ok(["push", "--follow-tags", ...(setUpstream ? ["-u"] : []), remote, branch]);
  }

  /** Push of HEAD to the pull request branch `branch` (`cadycam-pr/…`) with the version tags, for a proposal. */
  async pushHeadTo(remote: string, branch: string): Promise<void> {
    await this.ok(["push", "--follow-tags", remote, `${PR_REFSPEC}${branch}`]);
  }

  async fetch(remote: string): Promise<void> {
    await this.ok(["fetch", remote]);
  }

  /** `reset --keep <remote>/<branch>`: the current branch moved to the remote one; git refuses if local changes would be lost. */
  async resetKeep(remote: string, branch: string): Promise<void> {
    await this.ok(["reset", "--keep", `${remote}/${branch}`]);
  }

  /** Version tags of the repository (an unreadable tag is left out). */
  async versionTags(): Promise<VersionTag[]> {
    const r = await this.run(["for-each-ref", TAG_FORMAT, VERSION_TAG_REFS]);
    return r.code === 0 ? (await parseVersionTags(r.stdout)).tags : [];
  }

  /** Version tags not reachable from HEAD (a rebase moved their commit away). */
  async unmergedTags(): Promise<string[]> {
    const r = await this.run(["for-each-ref", "--no-merged", "HEAD", TAG_NAME_FORMAT, VERSION_TAG_REFS]);
    return r.code === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter(validVersionTag) : [];
  }

  /** Tags HEAD with `name`; the message is in TAG_MESSAGE_FILE (written by the caller). Moves a tag of that name. */
  async tag(name: string, author: Author): Promise<void> {
    const email = authorEmail(author);
    await this.ok(["tag", "-a", "-f", "--no-sign", "-F", TAG_MESSAGE_FILE, name, "HEAD"], { GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: email });
  }

  /** Writes the unfolded folder `folder` as it is at the commit of version tag `tag` to TAG_ARCHIVE_FILE (zip); false if git refused. */
  async archiveAt(tag: string, folder: string): Promise<boolean> {
    return (await this.run(["archive", "--format=zip", "-o", TAG_ARCHIVE_FILE, `refs/tags/${tag}`, "--", folder])).code === 0;
  }

  /** Removes `.cadycam/versions/` and `.cadycam/objects/` from the index (kept on disk): a repository made before tags. */
  async untrackDerived(): Promise<void> {
    await this.ok(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...DERIVED_DIRS]);
  }

  /**
   * Keeps one side of a conflicting file. "mine": the local version; during a rebase, git's "ours" is the upstream
   * side being rebased onto, so the sides are swapped.
   */
  async resolve(path: string, keep: "mine" | "theirs"): Promise<void> {
    const rebasing = await this.rebasing();
    const ours = keep === "mine" ? !rebasing : rebasing;
    await this.ok(["checkout", ours ? "--ours" : "--theirs", "--", path]);
    await this.ok(["add", "-A", "--", path]);
  }

  /** After the conflicts are resolved: ends the rebase, or commits the merge. */
  async continue(author: Author): Promise<void> {
    const email = authorEmail(author);
    const env: GitEnv = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: email };
    if (await this.rebasing()) {
      // A rebase step may end with nothing left to commit (both sides made the same change).
      const r = await this.run(["rebase", "--continue"], env);
      if (r.code !== 0 && (await this.status()).conflicts.length) throw new GitError("conflict");
      if (r.code !== 0) throw new GitError("failed", (r.stderr || r.stdout).trim());
      return;
    }
    await this.ok(["commit", "--no-gpg-sign", "-m", "Merge"], env);
  }

  async abort(): Promise<void> {
    if (await this.rebasing()) await this.ok(["rebase", "--abort"]);
    else await this.run(["merge", "--abort"]);
  }
}

// --- Versions as tags ---------------------------------------------------------------------------------------------------------

export interface VersionTag {
  tag: string;
  version: Version;
  /** Object held in the tag (first format, or a content the tagged commit does not hold). */
  object?: ContentObject;
  /** Unfolded folder of the document at the tagged commit, whose content hashes to `version.content`. */
  folder?: string;
}

/** Generation of a version: 1 for a first version, 1 + the highest of its parents (a missing parent counts 0). */
export function versionNumber(v: Version, byId: ReadonlyMap<string, Version>): number {
  const memo = new Map<string, number>();
  const gen = (x: Version, depth: number): number => {
    const m = memo.get(x.id);
    if (m !== undefined) return m;
    if (depth > 100000) return 1;
    let n = 1;
    for (const p of x.parents) {
      const pv = byId.get(p);
      n = Math.max(n, 1 + (pv ? gen(pv, depth + 1) : 0));
    }
    memo.set(x.id, n);
    return n;
  };
  return gen(v, 0);
}

export const versionTagName = (v: Version, byId: ReadonlyMap<string, Version>): string => `${VERSION_TAG_PREFIX}${v.docId}/${versionNumber(v, byId)}-${v.id.slice(0, 12)}`;

/**
 * Message of a version tag: a subject line, then the version metadata as canonical JSON with either `folder`, the
 * unfolded folder of the document in the tagged commit (its content is the version's, checked by hash when it is read
 * back), or, when the commit does not hold that content (an older version tagged later), the object itself.
 */
export function versionTagMessage(v: Version, where: ContentObject | { folder: string }): string {
  const body = "folder" in where && typeof where.folder === "string" ? { format: "cadycam.version-tag", version: v, folder: where.folder } : { format: "cadycam.version-tag", version: v, object: where };
  return `cadycam version ${v.docId} ${v.id}\n\n${canonicalJson(body)}\n`;
}

/** Unfolded folder named in a tag: relative, inside the project, a `.d` folder of a document. */
const validTagFolder = (f: unknown): f is string => typeof f === "string" && f.length <= 1000 && validPath(f) && f !== "." && !!foldedPath(f) && !f.startsWith(`${PROJECT_DIR}/`);

/**
 * Content object of a document rebuilt from the zip of its unfolded folder (`git archive` of a tagged commit). Only the
 * entries under `folder/` with safe relative names are read; null if the folder does not fold.
 */
export async function objectFromFolderZip(
  zip: Record<string, Uint8Array>,
  folder: string,
  docId: string,
  kind: string,
  toProject: (abs: string) => string | null,
): Promise<ContentObject | null> {
  const prefix = `${folder}/`;
  const files: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(zip)) {
    if (!name.startsWith(prefix) || name.endsWith("/")) continue;
    const rel = name.slice(prefix.length);
    if (safeRelative(rel)) files[rel] = data;
  }
  try {
    const { ext, entries } = await foldEntries(async (rel) => files[rel] ?? null);
    const parsed: Record<string, unknown> = {};
    for (const [name, bytes] of Object.entries(entries)) if (keptInVersion(name)) parsed[name] = JSON.parse(strFromU8(bytes));
    return makeContent(kind, ext, parsed, docId, foldedPath(folder)!, toProject);
  } catch {
    return null;
  }
}

/**
 * Output of `for-each-ref TAG_FORMAT`: the tags whose version and object check out (the id is the hash of the metadata,
 * the content the hash of the object, the tag name matches); the others are listed in `invalid`.
 */
export async function parseVersionTags(out: string): Promise<{ tags: VersionTag[]; invalid: string[] }> {
  const tags: VersionTag[] = [];
  const invalid: string[] = [];
  for (const rec of out.split("\x1e")) {
    const r = rec.replace(/^\n+/, "");
    if (!r.trim()) continue;
    const [tag = "", contents = ""] = r.split("\x1f");
    try {
      if (!validVersionTag(tag)) throw new Error("name");
      const body = contents.slice(contents.indexOf("\n\n") + 2).trim();
      const data = JSON.parse(body) as { format?: string; version?: unknown; object?: ContentObject; folder?: unknown };
      const embedded = !!data.object && typeof data.object === "object";
      if (data.format !== "cadycam.version-tag" || (!embedded && !validTagFolder(data.folder))) throw new Error("format");
      const version = readVersion(data.version);
      if (!isSha256(version.id) || !isSha256(version.content)) throw new Error("hash");
      const { id, ...meta } = version;
      if ((await sha256Hex(canonicalJson(meta))) !== id || (embedded && (await contentHash(data.object!)) !== version.content)) throw new Error("hash");
      const [, docId, nid] = tag.split("/");
      if (docId !== version.docId || !nid!.endsWith(`-${id.slice(0, 12)}`)) throw new Error("name");
      tags.push(embedded ? { tag, version, object: data.object! } : { tag, version, folder: data.folder as string });
    } catch {
      invalid.push(tag);
    }
  }
  return { tags, invalid };
}

/** Versions not tagged yet, older first (a parent is tagged before its children). */
export function untaggedVersions(all: readonly Version[], tagged: ReadonlySet<string>): Version[] {
  const byId = new Map(all.map((v) => [v.id, v]));
  return all
    .filter((v) => !tagged.has(v.id))
    .map((v) => ({ v, n: versionNumber(v, byId) }))
    .sort((a, b) => a.n - b.n || a.v.at.localeCompare(b.v.at) || a.v.id.localeCompare(b.v.id))
    .map((x) => x.v);
}

/** Documents of the project whose unfolded folder holds conflicts (to be folded again once resolved). */
export const conflictDocs = (items: readonly ConflictItem[]): string[] => [...new Set(items.map((i) => i.docId).filter((x): x is string => !!x))];

/** Unfolded folders of the project documents (for the conversion and for the reading after a pull). */
export const unfoldedDocs = (p: Project): { docId: string; path: string; folder: string }[] => p.documents.map((d) => ({ docId: d.id, path: d.path, folder: unfoldedPath(d.path) }));

