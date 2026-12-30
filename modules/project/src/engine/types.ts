// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
/**
 * Versioned project, data model (git-like, at the grain of the document). A project is a folder holding the documents
 * (.vpart, .vasm, .vdrw…) and a readable `.cadycam/` folder:
 *
 *   .cadycam/project.json                    name, members, settings, documents (id ↔ path)
 *   .cadycam/refs/<docId>.json                branches of a document and their head version
 *   .cadycam/versions/<docId>/<versionId>.json metadata of a published version (parents, author, message, date, branch)
 *   .cadycam/objects/<hh>/<hash>.json          content of a version, addressed by its hash (deduplicated, plain JSON)
 *   .cadycam/reservations/<docId>.json        "I am taking care of this part" (no lock; one file per document for
 *                                              git; the older single reservations.json is still read)
 *   .cadycam/work/<docId>/<branch>.<ext>       working file of a branch other than main (main: the document's path)
 *   .cadycam/snapshots/<docId>/<versionId>.<ext> read-only copy of a version (comparison, frozen occurrence)
 *   .cadycam/team.json, tasks/, comments/      tasks, progress and comments of the team (team.ts)
 *
 * Every function of the engine is pure (no I/O, injected clock): the same code will run on the server (L4b).
 */

export const PROJECT_FORMAT = 1;

/** Main branch of every document: what assemblies follow by default. */
export const MAIN = "main";

/** Prefix of personal branches (forks): `fork/<author>/<name>`. */
export const FORK_PREFIX = "fork/";

/** Days without a new version after which a reservation falls asleep (project setting, default). */
export const DEFAULT_RESERVATION_DAYS = 7;

/** Kind of a project document, as the application names it ("part", "assembly", "drawing", "cam"…). */
export type DocKind = string;

export interface ProjectDocument {
  /** Stable identifier in the project (survives a rename or a move of the file). */
  id: string;
  /** Working file of the main branch, relative to the project folder ("parts/Bride.vpart"). */
  path: string;
  kind: DocKind;
  name: string;
  addedAt: string;
  addedBy: string;
  /**
   * Number given at creation when the project names its documents (naming.ts): stable, unique in the project. `source`
   * "plm": the part number of a PLM vault, reused instead of a second number.
   */
  number?: DocNumber;
}

export interface DocNumber {
  /** Type letter (P, A, D…) or the PLM reference. */
  prefix: string;
  n: number;
  /** Code as shown ("P0012", or the PLM reference). */
  code: string;
  source?: "project" | "plm";
}

/**
 * Roles: the owner (one, the creator), maintainers ("admin" in the interface, designated by the owner: project
 * settings, naming, decisions on change requests) and contributors. Same names as the server.
 */
export type MemberRole = "owner" | "maintainer" | "contributor";
export const MEMBER_ROLES: readonly MemberRole[] = ["owner", "maintainer", "contributor"];

export interface ProjectMember {
  name: string;
  role: MemberRole;
  since: string;
}

/**
 * How a proposal is decided (L7): the owner of the node, N reviewer approvals, or a vote of the contributors. Stored
 * now so that a project created today keeps its rule.
 */
export type DecisionRule = "owner" | "review" | "vote";

export interface ProjectSettings {
  /** Days without a new version after which a reservation is "asleep" (the document is free again). */
  reservationDays: number;
  decision: DecisionRule;
  /** Approvals needed with the "review" rule. */
  reviewers: number;
  /** Automatic naming of the documents (absent: off). */
  naming?: NamingSettings;
  /** API of the forge of the git remote (level 2: pull requests, comments, issues); absent: defaults (forge.ts). */
  forge?: ForgeSettings;
  /** Badges of the project (badges.ts), next to the predefined ones: made by the owner or an admin, set by any member. */
  badges?: BadgeDef[];
}

/** Badge of a project: `c-<slug>` id, name, color (#rrggbb). */
export interface BadgeDef {
  id: string;
  name: string;
  color: string;
}

/** What the forge of the git remote is used for (set by the owner or an admin); rights stay the forge's. */
export interface ForgeSettings {
  /** « Proposer » pushes a branch and opens a pull request; accept / reject merge / close it. */
  pullRequests: boolean;
  /** Thread of a change request ↔ comments of its pull request. */
  comments: boolean;
  /** Tasks ↔ issues (an issue made from a task, state and title kept together). */
  issues: boolean;
  /** Self-hosted forge (GitHub Enterprise, Gitea): its host, as in the remote URL. */
  host?: string;
  kind?: "github" | "gitea";
  /** Forge login of a member (project name → login), for the assignees of issues. */
  logins?: Record<string, string>;
}

/** Pull request of a proposal on the forge. */
export interface ForgeLink {
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
  /** Git branch of the PR. */
  branch: string;
}

/**
 * Automatic naming: `{projet}-{type}{n:4}-{nom}` → "ROVER-P0012-Bride". Tokens: {projet} (project code), {type}
 * (prefix of the kind), {n} / {n:width} (number), {nom} (document name), {rev} (revision letter, empty if none). No
 * parent token (a shared part has several parents), no version in a file name.
 */
export interface NamingSettings {
  enabled: boolean;
  template: string;
  /** Project code ({projet}); default: the project name in capitals. */
  code?: string;
  /** Prefix by document kind ({type}): part P, assembly A, drawing D; other kinds: their first letter. */
  prefixes: Record<string, string>;
  /** Renames the file of a new document from the template (the document id stays). */
  renameFile: boolean;
}

export const DEFAULT_NAMING_TEMPLATE = "{projet}-{type}{n:4}-{nom}";
export const DEFAULT_PREFIXES: Readonly<Record<string, string>> = { part: "P", assembly: "A", drawing: "D" };

export interface Project {
  format: number;
  id: string;
  name: string;
  createdAt: string;
  createdBy: string;
  /** Local members (profile names); the first owner can release any reservation. */
  members: ProjectMember[];
  settings: ProjectSettings;
  documents: ProjectDocument[];
  /** Last number given by prefix (automatic naming). */
  counters?: Record<string, number>;
}

/** Published version of a document: an immutable snapshot with its parents (a commit). */
export interface Version {
  format: number;
  /** Hash of the metadata below (content, parents, author, date…): unique even when the content is the same. */
  id: string;
  docId: string;
  /** Hash of the content object (objects/<hh>/<hash>.json). */
  content: string;
  /** Previous versions (one; two for a merge, L7). Empty: first version. */
  parents: string[];
  author: string;
  message: string;
  at: string;
  /** Branch it was published on. */
  branch: string;
  /** Extension of the document file (".vpart"), to write the content back. */
  ext: string;
}

/**
 * State of a branch: proposals (L7) mark a fork `proposed`, then `merged` or `abandoned`. A merged or abandoned branch
 * takes no more versions.
 */
export type BranchStatus = "active" | "proposed" | "merged" | "abandoned";

export interface Branch {
  name: string;
  /** Last published version (null: nothing published yet). */
  head: string | null;
  /** Version it was created from (null: main, or a branch created before any version). */
  from: string | null;
  createdAt: string;
  createdBy: string;
  /** Personal branch of a contributor (`fork/<author>/<name>`). */
  fork: boolean;
  status: BranchStatus;
  /** Change request: message of the proposal, then the decision (accepted: merged; rejected: abandoned). */
  proposal?: Proposal;
}

export interface Proposal {
  message: string;
  by: string;
  at: string;
  /** Head of the branch when it was proposed. */
  head: string | null;
  decidedBy?: string;
  decidedAt?: string;
  /** Reason of a rejection. */
  reason?: string;
  /** Version of main that took the branch (accepted). */
  merge?: string;
  /** Pull request on the forge of the git remote (level 2). */
  forge?: ForgeLink;
  /** Votes of the members on the request (👍 / 👎, an optional word), by user name: one each, changed at will. */
  votes?: Record<string, RequestVote>;
  /** Content object with the pictures before / after (`preview.json`: { before, after } JPEG data URLs), if sent. */
  preview?: string;
}

/** Vote of a member on a change request. */
export interface RequestVote {
  vote: "up" | "down";
  comment?: string;
  at: string;
  /** Head of the branch the vote was cast on (absent in votes recorded before it was kept). */
  head?: string;
}

/** Branches of one document (refs/<docId>.json). */
export interface DocRefs {
  format: number;
  docId: string;
  branches: Record<string, Branch>;
}

/** "I am taking care of this document": visible everywhere, blocks nothing. */
export interface Reservation {
  docId: string;
  by: string;
  /** What and why (free text). */
  message: string;
  since: string;
  /** Planned end (ISO date), optional. */
  due?: string;
  /** Link to a task (L6), optional. */
  task?: string;
}

export interface Reservations {
  format: number;
  list: Reservation[];
}

/** Content of a version: the document files as JSON (derived data such as meshes and thumbnails left out). */
export interface ContentObject {
  format: "cadycam.object";
  kind: DocKind;
  ext: string;
  /** File name in the document archive → parsed JSON ("document.json", "assembly.json", "references.json"…). */
  files: Record<string, unknown>;
}

/** Who acts and when (injected: tests, server clock). */
export interface Actor {
  user: string;
  /** ISO date. */
  now: string;
}

export type ProjectErrorCode =
  | "bad-format"
  | "duplicate-document"
  | "duplicate-path"
  | "unknown-document"
  | "unknown-branch"
  | "duplicate-branch"
  | "bad-branch-name"
  | "stale"
  | "closed-branch"
  | "reserved"
  | "not-reserved"
  | "forbidden"
  | "no-version"
  | "unknown-task"
  | "duplicate-task"
  | "unknown-comment"
  | "duplicate-comment"
  | "unknown-member"
  | "cycle"
  | "unknown-page"
  | "duplicate-page"
  | "unknown-poll"
  | "poll-closed"
  | "not-proposed"
  | "main-moved"
  | "duplicate-number"
  | "unknown-badge";

export class ProjectError extends Error {
  constructor(
    readonly code: ProjectErrorCode,
    readonly target = "",
  ) {
    super(`${code}${target ? ` (${target})` : ""}`);
    this.name = "ProjectError";
  }
}
