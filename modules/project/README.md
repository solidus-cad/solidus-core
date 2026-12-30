# Project module

cadycam **Project** (free, open): a versioned project of documents, git-like at the grain of the document, local folder
first (the server and real time come later). Nothing locks: a reservation says who takes care of a part, a fork lets
anyone work in parallel.

- `src/engine/` (pure, no I/O, injected clock; shared with the future server): `types.ts` data model, `project.ts`
  documents and members, `versions.ts` versions with parents, branches and forks (`fork/<author>/<name>`), history,
  `reservations.ts` reservations that fall asleep after N days without a version of their author (7 by default),
  `occurrences.ts` occurrences that follow main or are frozen, `content.ts` content objects and `.cadycam/` paths,
  `ops.ts` the project operations (`applyOp`). Adapted from the PLM engine of the same author.
- `src/ui/backend.ts`: `ProjectBackend` (local folder now; a server backend in L4b runs the same operations).
- `src/ui/store.ts`: open project, open document ↔ project document (by path), publish, branch, fork, reserve,
  freeze / follow / update an occurrence, read-only version copies (per-document lock of `@app/edition.ts`).
- `src/ui/ProjectRibbon.tsx` + `src/ui/ProjectView.tsx` (Project tab at the far left of the ribbon, before Design, shown as
  soon as the user has a project: its ribbon, and a central view in place of the 3D view with the sub-views My projects,
  Architecture (`ArchitectureView.tsx`: product graph full size, zoom, folded sub-assemblies, details, double click
  opens), Discussion, Tasks, Proposals, Wiki, Members, Activity, Moderation; logic in `view-logic.ts`, state in
  `view-state.ts`).
- « Who works on what » (`src/engine/who.ts`, `src/ui/who-store.ts`, `src/ui/WhoView.tsx`): reservations grouped by person
  with a stable color per person (avatars, Architecture holders, 3D tint, legend); in an assembly, the label of the hovered
  occurrence (holder, message) and the « Who does what » view tool that tints each occurrence by holder (asleep: greyed,
  free: grey) through `setOccurrenceTint` of the workspace, resolved once per change; section of the Members view.
- `src/ui/ProjectPane.tsx` (Project tab of the right band), `src/ui/Badges.tsx` (banner, assembly tree and tab
  indicators), `src/ai-tools.ts` (`project_status`, `project_publish_version`, `project_history`, `project_reserve`,
  `project_branch`).

Folder layout (readable JSON, sorted keys, ready for a git bridge):

```
.cadycam/project.json                          name, members, settings, documents (id ↔ path)
.cadycam/refs/<docId>.json                     branches of a document and their head
.cadycam/versions/<docId>/<versionId>.json      parents, author, message, date, branch, content hash
.cadycam/objects/<hh>/<hash>.json               content (top-level JSON of the document), deduplicated
.cadycam/reservations.json                      who takes care of what
.cadycam/work/<docId>/<branch>.<ext>            working copy of a branch other than main
.cadycam/snapshots/<docId>/<versionId>.<ext>    read-only copy of a version (comparison, frozen occurrence)
```

### Git mode: git is the history

A local project linked to a git repository (Projet git dialog, desktop) has one history only, git's:

- each project version is an **annotated tag** `cadycam/<docId>/<n>-<id12>` on the commit that carries it (`n`: generation
  of the version, `id12`: start of its id, so two members never make the same tag). The tag message holds the version and
  its content object as canonical JSON, checked on reading (id = hash of the metadata, content = hash of the object);
- `.cadycam/versions/` and `.cadycam/objects/` are **not committed** (`.gitignore`; a repository made before this rule has
  them removed from the index, kept on disk, at the next commit). They are a cache rebuilt from the tags after a clone or
  a pull, or when a branch head points to a version not on disk;
- tags are made at each commit for the versions not tagged yet and pushed with the branch (`push --follow-tags`); tags
  not pushed yet that a `pull --rebase` left on an old commit are made again on HEAD before the push;
- text only in git: `mesh.bin`, `shape.brp` and `thumbnail.jpg` stay out (unless kept in LFS). Each part saved in a
  git-linked project leaves them in a local cache, `.cadycam/cache/derived/` (ignored, least recently used out past
  2 GB, `localStorage["cadycam.derivedCacheMB"]`), keyed by the application's mesh key (`meshKey`, of the sorted
  document); an archive rebuilt from git gets them back when its content has the same key, otherwise the part is
  recomputed. Documents unchanged by a pull keep their archive as is;
- commit messages still carry `Cadycam-Version: <docId> <versionId>` trailers (history view), the tags are the reference.

A local project without git keeps everything in `.cadycam/` as above; an online project keeps it on the server.

### Discussion: pages and polls

The **Discussion** section of the Projet panel (`src/ui/DiscussionView.tsx`, engine `src/engine/discussion.ts`, free) holds
Markdown pages: architecture notes, decisions, general threads. Ops `page`, `page-update`, `vote`, `poll-close` through
`applyOp`, like the rest.

```
discussion/<slug of the first title>.md          text of the page (plain Markdown, also editable by hand / in git)
.cadycam/discussion/<pageId>.json               title, path, author, dates (no text)
.cadycam/discussion/ids.txt                     page ids, one per line (merge=union)
.cadycam/polls/<pollId>/<member>.json           one vote per member (file-safe name), rewritten to change it
.cadycam/polls/<pollId>/voters.txt              voters, one per line (merge=union)
.cadycam/polls/<pollId>/_closed.json            closing (by the page author or an owner)
```

- The file path is chosen at creation and kept on rename (rename = title): two people never rename the same file.
  Text edits: the last save wins (git keeps the history and merges the Markdown as text).
- A poll is a fenced ```` ```poll ```` block of a page (`id`, `question`, `options` as `- item` lines or `[a, b]`,
  `multiple`, `closes` (a day: end of that day UTC), `task` or `proposal`), or the same fields as JSON. A vote names its
  options by their text; an option removed from the page is no longer counted. Closed after `closes` or by hand.
- Preview: `src/ui/markdown.ts`, a small renderer without dependency that escapes every character of the source first
  (raw HTML shows as text), http(s)/mailto links only, `[[Name]]` and links to a document path or `doc:<id>` open the
  document (or a page of that title). Each page has its comment thread (team.ts comments on node `page:<pageId>`).
- Online project: a page is one team item with its text (`project_team`, kind `page`), a vote one item (`vote`), a
  closing one item (`poll`), sent by `/ops` and `/changes` like tasks (server migration 059). The pages are not written
  in the local folder of an online project. Publishing a local project online takes its pages, not its votes (local
  names are not accounts).

Tests: `pnpm test` (engine, Node), `pnpm test:e2e` (Chromium, OPFS project folder).

### Roles, change requests, automatic naming

- **Roles**: owner, maintainer (shown as "admin", named by the owner, local `member` op or `PATCH /projects/:id/members/:userId`) and contributor. Same names in the engine and on the server: no migration. Owner and admins change the settings and the naming and decide on change requests; only the owner changes roles.
- **Change requests**: a fork is proposed with a message (`branch-status` `proposed`, `message`). The owner or an admin accepts it (`accept`: the head of the branch becomes a version of main with the parents [head of main, head of the branch]; refused with `main-moved` when main moved since the fork, unless `force`, "accept anyway") or rejects it (`reject`, with a reason: the branch is abandoned). The proposer's tasks in review on the document go to done, or back to doing. A contributor cannot accept, not even their own request. The « Demandes de changement » list of the Projet panel shows them with a summary of what changed (features and parameters by id).
- **Automatic naming** (setting `naming`): template `{projet}-{type}{n:4}-{nom}` (→ `ROVER-P0012-Bride`), tokens `{projet} {type} {n:width} {nom} {rev}`, no parent token, no version in the name. The number is given when the document is added (`number` of the document, counters by prefix in `project.json`). Online, the server applies the op under a lock. In a git folder, after a pull, a number given twice is given again to the unpublished document (`renumberDuplicates`). The "rename the file from the template" option moves the file (`move-document`), and the document id stays.
- **PLM**: `add-document` takes a `plmNumber` (the reference of a vault item), which is kept instead of a project number. The PLM module exposes no hook today, so `setPlmNumberSource()` of the store is the place to plug one in. Until then, documents of a vault get a project number.
- **Fork in a sub-assembly**: the menu of an occurrence offers "Replace by a fork in this sub-assembly" (this occurrence, or all of them in this assembly): a personal branch of the part, placed in the active assembly only. The graph warns when a part is frozen on different versions within the same product.

### Forge API (level 2: GitHub, Gitea / Forgejo / Codeberg)
- `engine/forge.ts`: the `ForgeAdapter` interface, forge detection from the `origin` URL (`detectForge`: github.com, codeberg.org and gitea.com as Gitea, or the host of the `forge` setting for GitHub Enterprise `/api/v3` or Gitea `/api/v1`), and the mapping, all pure: `pullDraft` (title, message, link to the unfolded folder, hidden marker `<!-- cadycam:proposal doc= branch= -->`), `pullUpdates` (PR merged / closed on the forge → accept / reject here by a manager, link, open PR not pulled yet), `mergeThread` / `commentsToPost` (thread `<docId>:cr:<branch>` ↔ PR comments, marker `<!-- cadycam:comment id= -->`), `issueActions` (task ↔ issue: state and title, last change wins; assignee from `forge.logins`).
- `engine/forge-github.ts`: the GitHub adapter over REST (`fetch` injected; errors `no-token`, `unauthorized`, `forbidden`, `rate-limited` with `resetAt`, `not-found`, `not-mergeable`, `invalid`, `network`, `failed`). Merge commits only (versions are tags of the commits).
- `engine/forge-gitea.ts`: Gitea, Forgejo and Codeberg over API v1 (`Authorization: token …`, pages of 50, merge `Do: "merge"` then the merge commit read back, close by `PATCH state: closed`, conversation + review summaries + review comments on files, issues; 405 / 409 on a merge: `not-mergeable`, 429 or a spent `x-ratelimit-remaining`: `rate-limited`). `forge-settings.ts`: the settings alone (vendored on the server). A self-hosted host gets its type (GitHub Enterprise or Gitea / Forgejo) in « Projet git »; the texts name the forge (`{forge}`).
- After a PR accepted (merged on the forge, then accepted here by the owner or an admin on the desktop): the accepted version is committed and main pushed at once. A refused proposal: its author gets « Reset main to origin » (confirmation; refused with changes not committed): `fetch origin` then `reset --keep origin/<branch>`, the two extra git forms (never `--hard`); the proposal stays on its `cadycam-pr/` branch of the forge.
- Settings `forge` (owner, admins): `pullRequests`, `comments`, `issues`, `host`, `kind`, `logins`. Op `proposal-forge` stores the PR on the proposal (proposer or manager); `task-update` takes `issue`.
- « Proposer » with PRs on: the proposal is committed, HEAD pushed to `cadycam-pr/<docId>/<branch>` (the only extra push form of the git allowlist, never forced), the PR opened, its number committed and pushed to the same branch. Accept: merge on the forge, pull (rebase), accept here; reject: reason as a PR comment, close, reject here. The PRs are read back when the panel opens and with « Relire GitHub ».
- Token: fine-grained PAT of the user. Desktop: system keychain (`forge_token_*`, service `cadycam-forge`, session memory if no keychain), read back by the page to call the API. Web: memory of the tab only. Never in the project, a log or localStorage. No OAuth device flow (it needs a registered OAuth app id). The web reads `origin` from `.git/config` and can review, merge, close, comment and use issues; proposing needs the desktop (push).
- LFS: patterns of `.gitattributes` shown; LFS locks are not used (the LFS lock API has no CORS and cadycam reservations stand in for it).
