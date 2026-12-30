// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import { addDocument, documentOf, isManager, moveDocument, setMember, touchMember, updateSettings } from "./project.ts";
import { numberDocument } from "./naming.ts";
import { releaseReservation, reserve } from "./reservations.ts";
import { createBranch, headOf, isAncestor, newRefs, publishVersion, setBranchStatus } from "./versions.ts";
import {
  addComment,
  createTask,
  decideTasks,
  deleteComment,
  deleteTask,
  editComment,
  emptyTeam,
  proposeTasks,
  setNodeProgress,
  takeTask,
  updateTask,
  type CommentInput,
  type Team,
  type TaskInput,
  type TaskPatch,
  type TeamResult,
} from "./team.ts";
import { castVote, closePoll, createPage, updatePage } from "./discussion.ts";
import { setDocBadges, type BadgeState } from "./badges.ts";
import { MAIN, ProjectError, type Actor, type BranchStatus, type DocKind, type DocRefs, type ForgeLink, type MemberRole, type Project, type ProjectSettings, type Reservations, type Version } from "./types.ts";

/**
 * Operations on a project, as plain JSON: the local folder applies them with this code, and so will the server (L4b,
 * `POST /projects/:id/ops`) under the identity of the token. `applyOp` returns the new state and what changed (files
 * to write), the input is left unchanged.
 */
export type ProjectOp =
  /** `plmNumber`: part number of a PLM vault, reused by the automatic naming instead of a project number. */
  | { type: "add-document"; doc: { id: string; path: string; kind: DocKind; name: string }; plmNumber?: string }
  | { type: "move-document"; docId: string; path: string; name?: string }
  /** The content object (`version.content`) is stored before. */
  | { type: "publish"; version: Version }
  | { type: "branch"; docId: string; name: string; from?: string | null; fork?: boolean }
  /** `message`: what the change request is about (status "proposed"). */
  | { type: "branch-status"; docId: string; name: string; status: BranchStatus; message?: string; preview?: string }
  /**
   * Change request accepted (owner or maintainer): `version` is published on main with the content of the head of the
   * branch, parents [head of main, head of the branch]; refused ("main-moved") if main moved since the branch was made,
   * unless `force` (the reviewer accepts anyway; both parents are recorded).
   */
  | { type: "accept"; docId: string; name: string; version: Version; force?: boolean }
  /** Change request rejected (owner or maintainer), with a reason: the branch is abandoned. */
  | { type: "reject"; docId: string; name: string; reason: string }
  /** 👍 / 👎 of a member on a pending change request (null: vote withdrawn); never by its author. */
  | { type: "request-vote"; docId: string; name: string; vote: "up" | "down" | null; comment?: string }
  /** Pull request of a proposal (level 2): by the proposer or a manager. */
  | { type: "proposal-forge"; docId: string; name: string; forge: ForgeLink }
  /** Role of a member of a local project (owner only); null removes the member. Online: the members routes. */
  | { type: "member"; name: string; role: MemberRole | null }
  | { type: "reserve"; docId: string; message: string; due?: string; task?: string }
  | { type: "release"; docId: string }
  | { type: "settings"; patch: Partial<ProjectSettings> }
  // Team follow-up (team.ts): tasks, progress, comments.
  | { type: "task"; task: TaskInput }
  | { type: "task-update"; id: string; patch: TaskPatch }
  | { type: "task-delete"; id: string }
  | { type: "comment"; comment: CommentInput }
  | { type: "comment-edit"; id: string; text: string }
  | { type: "comment-delete"; id: string }
  | { type: "progress"; node: string; value: number | null }
  /** "Take the part": reservation of the document and its task in progress, in one operation. */
  | { type: "take"; docId: string; task: string; title?: string; message?: string; due?: string }
  // Discussion (discussion.ts): Markdown pages and their polls.
  /** `doc`: the wiki page of that document (id `w-<docId>`); `rev`: content object of the text (wiki history). */
  | { type: "page"; page: { id: string; title: string; text?: string; doc?: string; rev?: string } }
  /** `rev`, `restored`: revision of a wiki page (content object of the new text; date of the revision brought back). */
  | { type: "page-update"; id: string; title?: string; text?: string; rev?: string; restored?: string }
  /** No choice: the vote is withdrawn. */
  | { type: "vote"; poll: string; page?: string; choices: string[] }
  | { type: "poll-close"; poll: string; page?: string }
  /**
   * Badges of a document (badges.ts): its state (exclusive; null: none) and markers or project badges to set or remove.
   * Any member, directly (no proposal).
   */
  | { type: "doc-badges"; docId: string; state?: BadgeState | null; add?: string[]; remove?: string[] };

export interface ProjectState {
  project: Project;
  /** Branches of each document (by project document id). */
  refs: Record<string, DocRefs>;
  reservations: Reservations;
  /** Tasks, progress and comments (absent: none yet). */
  team?: Team;
}

export interface OpResult {
  state: ProjectState;
  /**
   * Files to write: the project, the refs of these documents, the reservations, these new versions, these tasks and
   * comment threads, the team index.
   */
  touched: { project?: boolean; refs?: string[]; reservations?: boolean; versions?: Version[]; tasks?: string[]; threads?: string[]; team?: boolean; pages?: string[]; votes?: string[]; closings?: string[]; badges?: string[] };
}

/**
 * Applies `op` by `actor`. `versions`: known versions of the documents concerned (a reservation counts its author's
 * versions as activity).
 */
export function applyOp(s: ProjectState, op: ProjectOp, actor: Actor, versions: readonly Version[] = []): OpResult {
  const need = (docId: string) => {
    if (!documentOf(s.project, docId)) throw new ProjectError("unknown-document", docId);
    return s.refs[docId] ?? newRefs(docId, actor);
  };
  const team = s.team ?? emptyTeam();
  const withTeam = (r: TeamResult, project = s.project): OpResult => {
    const member = touchMember(project, actor);
    return {
      state: { ...s, project: member, team: r.team },
      touched: {
        ...(r.tasks.length ? { tasks: r.tasks } : {}),
        ...(r.pages?.length ? { pages: r.pages } : {}),
        ...(r.votes?.length ? { votes: r.votes } : {}),
        ...(r.closings?.length ? { closings: r.closings } : {}),
        ...(r.badges?.length ? { badges: r.badges } : {}), ...(r.threads.length ? { threads: r.threads } : {}), ...(r.index ? { team: true } : {}), ...(member !== s.project ? { project: true } : {}) },
    };
  };
  const withRefs = (r: DocRefs, project = s.project): OpResult => ({ state: { ...s, project, refs: { ...s.refs, [r.docId]: r } }, touched: { refs: [r.docId], project: project !== s.project } });
  switch (op.type) {
    case "add-document": {
      const added = addDocument(s.project, op.doc, actor);
      const project = numberDocument(added, documentOf(added, op.doc.id)!, op.plmNumber ? { code: op.plmNumber } : null);
      const r = newRefs(op.doc.id, actor);
      return { state: { ...s, project, refs: { ...s.refs, [r.docId]: r } }, touched: { project: true, refs: [r.docId] } };
    }
    case "move-document": {
      const project = moveDocument(s.project, op.docId, op.path, op.name);
      return { state: { ...s, project }, touched: { project: true } };
    }
    case "publish": {
      if (op.version.author !== actor.user) throw new ProjectError("forbidden", op.version.author);
      const r = publishVersion(need(op.version.docId), op.version);
      const res = withRefs(r, touchMember(s.project, actor));
      res.touched.versions = [op.version];
      return res;
    }
    case "branch":
      return withRefs(createBranch(need(op.docId), op.name, actor, { ...(op.from !== undefined ? { from: op.from } : {}), ...(op.fork !== undefined ? { fork: op.fork } : {}) }));
    case "branch-status": {
      const r = need(op.docId);
      const b = r.branches[op.name];
      // Only its creator or a manager closes or proposes a branch; merged only by a manager (an accepted request).
      const manager = isManager(s.project, actor.user);
      if (b && b.createdBy !== actor.user && !manager) throw new ProjectError("forbidden", op.name);
      if (op.status === "merged" && !manager) throw new ProjectError("forbidden", op.name);
      let refs = setBranchStatus(r, op.name, op.status);
      if (op.status === "proposed") {
        const nb = refs.branches[op.name]!;
        if (op.preview !== undefined && !/^[0-9a-f]{64}$/.test(op.preview)) throw new ProjectError("bad-format", "preview");
        const proposal = { message: (op.message ?? "").trim().slice(0, 4000), by: actor.user, at: actor.now, head: nb.head, ...(op.preview ? { preview: op.preview } : {}) };
        refs = { ...refs, branches: { ...refs.branches, [op.name]: { ...nb, proposal } } };
      }
      const res = withRefs(refs);
      // Proposing a fork puts the actor's tasks in progress on the document to review.
      if (op.status === "proposed") {
        const t = proposeTasks(team, op.docId, actor);
        if (t.tasks.length) {
          res.state.team = t.team;
          res.touched.tasks = t.tasks;
        }
      }
      return res;
    }
    case "accept":
    case "reject": {
      if (!isManager(s.project, actor.user)) throw new ProjectError("forbidden", op.name);
      const r = need(op.docId);
      const b = r.branches[op.name];
      if (!b) throw new ProjectError("unknown-branch", op.name);
      if (b.status !== "proposed" || op.name === MAIN) throw new ProjectError("not-proposed", op.name);
      const proposer = b.proposal?.by ?? b.createdBy;
      const decided = { message: "", by: proposer, at: actor.now, head: b.head, ...b.proposal, decidedBy: actor.user, decidedAt: actor.now };
      let refs: DocRefs;
      let published: Version | null = null;
      if (op.type === "reject") {
        refs = setBranchStatus(r, op.name, "abandoned");
        refs = { ...refs, branches: { ...refs.branches, [op.name]: { ...refs.branches[op.name]!, proposal: { ...decided, reason: op.reason.trim().slice(0, 4000) } } } };
      } else {
        const v = op.version;
        const get = (id: string) => versions.find((x) => x.id === id);
        const main = headOf(r, MAIN);
        const head = b.head;
        const headV = head ? get(head) : undefined;
        if (!main || !head || !headV) throw new ProjectError("no-version", op.name);
        if (v.author !== actor.user) throw new ProjectError("forbidden", v.author);
        if (v.docId !== op.docId || v.branch !== MAIN || v.content !== headV.content || v.parents.length !== 2 || v.parents[0] !== main || v.parents[1] !== head) throw new ProjectError("bad-format", "version");
        // Main moved since the branch was made: the branch lacks those versions; only an explicit "accept anyway".
        if (!isAncestor(get, main, head) && !op.force) throw new ProjectError("main-moved", op.name);
        refs = publishVersion(r, v);
        refs = setBranchStatus(refs, op.name, "merged");
        refs = { ...refs, branches: { ...refs.branches, [op.name]: { ...refs.branches[op.name]!, proposal: { ...decided, merge: v.id } } } };
        published = v;
      }
      const res = withRefs(refs, touchMember(s.project, actor));
      if (published) res.touched.versions = [published];
      const t = decideTasks(team, op.docId, proposer, op.type === "accept", actor);
      if (t.tasks.length) {
        res.state.team = t.team;
        res.touched.tasks = t.tasks;
      }
      return res;
    }
    case "request-vote": {
      const r = need(op.docId);
      const b = r.branches[op.name];
      if (!b) throw new ProjectError("unknown-branch", op.name);
      if (b.status !== "proposed" || !b.proposal) throw new ProjectError("not-proposed", op.name);
      if (b.proposal.by === actor.user) throw new ProjectError("forbidden", op.name);
      if (op.vote !== null && op.vote !== "up" && op.vote !== "down") throw new ProjectError("bad-format", "vote");
      const votes = { ...(b.proposal.votes ?? {}) };
      if (op.vote === null) delete votes[actor.user];
      else {
        const comment = (op.comment ?? "").trim().slice(0, 1000);
        votes[actor.user] = { vote: op.vote, at: actor.now, ...(comment ? { comment } : {}), ...(b.head ? { head: b.head } : {}) };
      }
      return withRefs({ ...r, branches: { ...r.branches, [op.name]: { ...b, proposal: { ...b.proposal, votes } } } }, touchMember(s.project, actor));
    }
    case "proposal-forge": {
      const r = need(op.docId);
      const b = r.branches[op.name];
      if (!b?.proposal) throw new ProjectError("not-proposed", op.name);
      if (b.proposal.by !== actor.user && !isManager(s.project, actor.user)) throw new ProjectError("forbidden", op.name);
      const f = op.forge;
      if (!f || !Number.isInteger(f.number) || f.number < 1 || !["open", "closed", "merged"].includes(f.state) || typeof f.url !== "string" || !/^https:\/\//.test(f.url) || typeof f.branch !== "string")
        throw new ProjectError("bad-format", "forge");
      const forge: ForgeLink = { number: f.number, url: f.url.slice(0, 500), state: f.state, branch: f.branch.slice(0, 120) };
      return withRefs({ ...r, branches: { ...r.branches, [op.name]: { ...b, proposal: { ...b.proposal, forge } } } });
    }
    case "member": {
      const project = setMember(s.project, op.name, op.role, actor);
      return { state: { ...s, project }, touched: { project: true } };
    }
    case "reserve": {
      need(op.docId);
      const reservations = reserve(s.reservations, op, actor, { versions, days: s.project.settings.reservationDays });
      const project = touchMember(s.project, actor);
      return { state: { ...s, project, reservations }, touched: { reservations: true, project: project !== s.project } };
    }
    case "release": {
      const reservations = releaseReservation(s.reservations, op.docId, actor, { project: s.project, versions });
      return { state: { ...s, reservations }, touched: { reservations: true } };
    }
    case "settings": {
      const project = updateSettings(s.project, op.patch, actor);
      return { state: { ...s, project }, touched: { project: true } };
    }
    case "task":
      return withTeam(createTask(team, s.project, op.task, actor));
    case "task-update":
      return withTeam(updateTask(team, s.project, op.id, op.patch, actor));
    case "task-delete":
      return withTeam(deleteTask(team, s.project, op.id, actor));
    case "comment":
      return withTeam(addComment(team, s.project, op.comment, actor));
    case "comment-edit":
      return withTeam(editComment(team, op.id, op.text, actor));
    case "comment-delete":
      return withTeam(deleteComment(team, s.project, op.id, actor));
    case "progress":
      return withTeam(setNodeProgress(team, s.project, op.node, op.value));
    case "take": {
      need(op.docId);
      const t = takeTask(team, s.project, op.docId, { task: op.task, ...(op.title ? { title: op.title } : {}), ...(op.due ? { due: op.due } : {}) }, actor);
      const reservations = reserve(s.reservations, { docId: op.docId, message: op.message ?? t.team.tasks[op.task]!.title, ...(op.due ? { due: op.due } : {}), task: op.task }, actor, { versions, days: s.project.settings.reservationDays });
      const res = withTeam(t);
      res.state.reservations = reservations;
      res.touched.reservations = true;
      return res;
    }
    case "page":
      // A wiki page belongs to a document of the project.
      if (op.page.doc !== undefined && !documentOf(s.project, op.page.doc)) throw new ProjectError("unknown-document", op.page.doc);
      return withTeam(createPage(team, op.page, actor));
    case "page-update":
      return withTeam(
        updatePage(
          team,
          op.id,
          { ...(op.title !== undefined ? { title: op.title } : {}), ...(op.text !== undefined ? { text: op.text } : {}), ...(op.rev ? { rev: op.rev } : {}), ...(op.restored ? { restored: op.restored } : {}) },
          actor,
        ),
      );
    case "vote":
      return withTeam(castVote(team, { poll: op.poll, ...(op.page ? { page: op.page } : {}), choices: op.choices }, actor, s.project));
    case "poll-close":
      return withTeam(closePoll(team, s.project, { poll: op.poll, ...(op.page ? { page: op.page } : {}) }, actor));
    case "doc-badges":
      return withTeam(
        setDocBadges(team, s.project, { docId: op.docId, ...(op.state !== undefined ? { state: op.state } : {}), ...(op.add ? { add: op.add } : {}), ...(op.remove ? { remove: op.remove } : {}) }, actor),
      );
  }
}
