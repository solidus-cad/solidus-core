import { createSignal } from "solid-js";
import { strFromU8 } from "fflate";
import { docFs } from "@app/docfiles/fs.ts";
import { invokeDesktop, isDesktop } from "@app/desktop.ts";
import { setMessage } from "@app/store.ts";
import {
  commentsToPost,
  detectForge,
  docLink,
  documentOf,
  ForgeError,
  forgeCommentBody,
  forgeName,
  GiteaAdapter,
  GitHubAdapter,
  isManager,
  issueActions,
  lfsPatterns,
  normalizeForge,
  originUrl,
  prBranch,
  pullDraft,
  pullUpdates,
  requestNode,
  unfoldedPath,
  commentsOf,
  liveTasks,
  type ChangeRequest,
  type ForgeAdapter,
  type ForgeComment,
  type ForgeIssue,
  type ForgePull,
  type ForgeRepo,
  type ForgeSettings,
  type PullUpdate,
} from "../engine/index.ts";
import { commit, gitView, gitErrorText, pullRepo, pushProposalBranch, pushRepo, resetToOrigin } from "./git-store.ts";
import { acceptRequest, backend, busy, currentUser, errorText, fullPath, project, proposeBranch, refresh, rejectRequest, requests, run } from "./store.ts";
import { newTeamId, team } from "./team-store.ts";
import { setForgeNameOf, tt, type ProjectKey } from "./texts.ts";

/**
 * Level 2 of a git-linked project: the forge of the `origin` remote (GitHub; Gitea, Forgejo, Codeberg). The token is the user's (fine-grained
 * personal access token): on the desktop in the system keychain (`forge_token_*`, forge.rs), on the web in memory for
 * the session only; never in the project, a log or localStorage. The forge's own rights apply to every call.
 */

const [pulls, setPulls] = createSignal<ForgePull[]>([]);
const [remoteOnly, setRemoteOnly] = createSignal<PullUpdate[]>([]);
const [login, setLogin] = createSignal<string | null>(null);
const [forgeError, setForgeError] = createSignal("");
const [webRemote, setWebRemote] = createSignal("");
const [lfs, setLfs] = createSignal<string[]>([]);
const [syncing, setSyncing] = createSignal(false);
const [tokenWhere, setTokenWhere] = createSignal<"keyring" | "session" | null>(null);
export { pulls as forgePulls, remoteOnly as forgeRemoteOnly, login as forgeLogin, forgeError, lfs as forgeLfs, syncing as forgeSyncing, tokenWhere as forgeTokenWhere };

/** Tokens of the web version, by host: this tab's memory only. */
const memory = new Map<string, string>();

export const forgeRemote = (): string => gitView().remote || webRemote();
export const forgeSettings = (): ForgeSettings => normalizeForge(project()?.settings.forge);
export const forgeRepo = () => detectForge(forgeRemote(), project()?.settings.forge);
export const canSetForge = (): boolean => !!project() && isManager(project()!, currentUser());
// « {forge} » in the texts: the forge of this project's remote.
setForgeNameOf(() => forgeName(forgeRepo()));

async function token(): Promise<string | null> {
  const r = forgeRepo();
  if (!r) return null;
  if (memory.has(r.host)) return memory.get(r.host)!;
  if (!isDesktop) return null;
  return invokeDesktop<string | null>("forge_token_get", { host: r.host }).catch(() => null);
}

const adapterOf = (r: ForgeRepo, tok: () => Promise<string | null>): ForgeAdapter => (r.kind === "gitea" ? new GiteaAdapter(r, tok) : new GitHubAdapter(r, tok));

/** Adapter of the remote's forge; null: no known forge. */
export function forgeAdapter(): ForgeAdapter | null {
  const r = forgeRepo();
  return r ? adapterOf(r, token) : null;
}

export function forgeErrorText(e: unknown): string {
  if (e instanceof ForgeError) {
    if (e.code === "rate-limited") return tt("forge.err.rate-limited").replace("{t}", (e.resetAt ?? "").slice(11, 16));
    return `${tt(`forge.err.${e.code}` as ProjectKey)}${e.detail && e.code !== "no-token" ? ` (${e.detail})` : ""}`;
  }
  return gitErrorText(e);
}

async function guard<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    const out = await fn();
    setForgeError("");
    return out;
  } catch (e) {
    const t = e instanceof ForgeError ? forgeErrorText(e) : errorText(e);
    setForgeError(t);
    setMessage(t);
    return null;
  }
}

const readText = async (rel: string): Promise<string | null> => {
  const p = fullPath(rel);
  return (await docFs.exists(p).catch(() => false)) ? strFromU8(await docFs.read(p)) : null;
};

/** Remote and LFS read from the folder (the web has no git: `.git/config` is read as a file). */
export async function loadForge(): Promise<void> {
  if (!project() || backend()?.kind !== "local") return;
  if (!gitView().remote) setWebRemote(originUrl(await readText(".git/config").catch(() => null)));
  setLfs(lfsPatterns(await readText(".gitattributes").catch(() => null)));
  const r = forgeRepo();
  if (!r) return;
  if (memory.has(r.host)) setTokenWhere("session");
  else if (isDesktop && (await token())) setTokenWhere("keyring");
  else setTokenWhere(null);
  if (tokenWhere()) await syncForge();
}

/** Token of the user for the forge of the remote: checked (login), then kept. */
export async function setForgeToken(value: string): Promise<boolean> {
  const r = forgeRepo();
  const t = value.trim();
  if (!r || !t) return false;
  memory.set(r.host, t);
  const who = await guard(() => adapterOf(r, async () => t).whoami());
  if (!who) return (memory.delete(r.host), false);
  setLogin(who);
  if (isDesktop) {
    const where = await invokeDesktop<string>("forge_token_set", { host: r.host, token: t }).catch(() => "session");
    if (where === "keyring") memory.delete(r.host);
    setTokenWhere(where === "keyring" ? "keyring" : "session");
  } else setTokenWhere("session");
  setMessage(tt("forge.connected").replace("{login}", who));
  await syncForge();
  return true;
}

export async function forgetForgeToken(): Promise<void> {
  const r = forgeRepo();
  if (!r) return;
  memory.delete(r.host);
  if (isDesktop) await invokeDesktop("forge_token_forget", { host: r.host }).catch(() => undefined);
  setTokenWhere(null);
  setLogin(null);
  setPulls([]);
  setRemoteOnly([]);
}

export const setForgeSettings = (patch: Partial<ForgeSettings>) => run({ type: "settings", patch: { forge: { ...forgeSettings(), ...patch } } });

/** The PR of a change request (stored on the proposal, or found by its marker). */
export function pullOf(r: Pick<ChangeRequest, "docId" | "branch" | "proposal">): ForgePull | undefined {
  const n = r.proposal?.forge?.number;
  return pulls().find((p) => (n ? p.number === n : p.head === prBranch(r.docId, r.branch)));
}

/**
 * Reads the PRs back and applies what changed on the forge: link (number, state) on the proposals, merged → accepted
 * and closed → rejected here when the user decides (owner, admin); open PRs not pulled yet are listed. Then comments
 * written here are posted, and tasks follow their issues.
 */
export async function syncForge(): Promise<void> {
  const a = forgeAdapter();
  if (!a || syncing()) return;
  setSyncing(true);
  try {
    await guard(async () => {
      if (!login()) setLogin(await a.whoami());
      const list = await a.listPulls("cadycam-pr/");
      setPulls(list);
      const updates = pullUpdates(requests(), list);
      setRemoteOnly(updates.filter((u) => u.action === "remote"));
      const p = project()!;
      const manager = isManager(p, currentUser());
      for (const u of updates) {
        const link = { number: u.pull.number, url: u.pull.url, state: u.pull.state, branch: u.pull.head };
        const r = requests().find((x) => x.docId === u.docId && x.branch === u.branch);
        if (!r || (!manager && r.author !== currentUser())) continue;
        if (u.action === "remote") continue;
        await run({ type: "proposal-forge", docId: u.docId, name: u.branch, forge: link }, u.docId);
        if (manager && u.action === "accept" && (await acceptRequest(u.docId, u.branch, r.mainMoved))) await publishMain(u.pull.number);
        if (manager && u.action === "reject") await rejectRequest(u.docId, u.branch, tt("forge.closedThere"));
      }
      if (forgeSettings().comments) await postPendingComments(a);
      if (forgeSettings().issues) await syncIssues(a);
    });
  } finally {
    setSyncing(false);
  }
}

// --- Proposals ↔ pull requests --------------------------------------------------------------------------------------------

/** Pull requests used for this project: a GitHub remote, the setting on, a token. */
export const pullRequestsOn = (): boolean => !!forgeRepo() && forgeSettings().pullRequests && !!tokenWhere();

/**
 * « Proposer » on a GitHub project: the proposal is committed, HEAD pushed to `cadycam-pr/<doc>/<branch>`, a PR opened
 * (title, message, link to the document), its number stored on the proposal and pushed to the same branch.
 */
export async function proposeWithPull(docId: string, branch: string, message: string): Promise<boolean> {
  const a = forgeAdapter();
  if (!a || !isDesktop) return proposeBranch(docId, branch, message);
  if (!(await proposeBranch(docId, branch, message))) return false;
  const p = project()!;
  const doc = documentOf(p, docId)!;
  const head = prBranch(docId, branch);
  const out = await guard(async () => {
    await commit(tt("forge.commitProposal").replace("{name}", doc.name).replace("{branch}", branch));
    await pushProposalBranch(head);
    const info = await a.repoInfo();
    const r = requests().find((x) => x.docId === docId && x.branch === branch)!;
    const pull = await a.createPull(pullDraft(r, { base: info.defaultBranch, head, link: docLink(a.repo, head, unfoldedPath(doc.path)), texts: { open: tt("forge.openDoc") } }));
    await run({ type: "proposal-forge", docId, name: branch, forge: { number: pull.number, url: pull.url, state: pull.state, branch: head } }, docId);
    await commit(tt("forge.commitLink").replace("{n}", String(pull.number)));
    await pushProposalBranch(head);
    setPulls([pull, ...pulls().filter((x) => x.number !== pull.number)]);
    setMessage(tt("forge.opened").replace("{n}", String(pull.number)));
    return true;
  });
  return !!out;
}

/** Accept with a PR: merged on the forge (merge commit), pulled here, then accepted as a version of main. */
export async function acceptWithPull(r: ChangeRequest, force = false): Promise<boolean> {
  const a = forgeAdapter();
  const pull = pullOf(r);
  if (!a || !pull || pull.state !== "open") return acceptRequest(r.docId, r.branch, force);
  const done = await guard(() => a.mergePull(pull.number, { title: tt("forge.mergeTitle").replace("{n}", String(pull.number)).replace("{branch}", r.branch), body: r.message }));
  if (!done) return false;
  setPulls(pulls().map((x) => (x.number === pull.number ? { ...x, state: "merged" as const } : x)));
  if (isDesktop && gitView().repo) await pullRepo("rebase");
  const ok = await acceptRequest(r.docId, r.branch, force);
  if (ok) await run({ type: "proposal-forge", docId: r.docId, name: r.branch, forge: { number: pull.number, url: pull.url, state: "merged", branch: pull.head } }, r.docId);
  if (ok) await publishMain(pull.number);
  return ok;
}

/**
 * After a PR merged on the forge and accepted here (owner, admin, desktop): the accepted version is committed and main
 * pushed at once (the fixed `commit` and `push` forms), so the others pull it with the merge. A refused push (someone
 * pushed first) leaves the commit here, with the usual message.
 */
async function publishMain(n: number): Promise<void> {
  const p = project();
  if (!isDesktop || !p || !isManager(p, currentUser()) || !gitView().repo || !gitView().remote) return;
  if (!(await commit(tt("forge.commitAccepted").replace("{n}", String(n))))) return;
  await pushRepo();
}

/**
 * A proposal refused or a PR closed: is the contributor's main ahead of origin with it? (desktop, their own request).
 * The cleanup puts main back on origin/main; the proposal stays on the forge, on its `cadycam-pr/` branch.
 */
export function canCleanUp(r: ChangeRequest): boolean {
  const st = gitView().status;
  const closed = r.state === "rejected" || pullOf(r)?.state === "closed" || r.proposal?.forge?.state === "closed";
  return isDesktop && gitView().repo && !!st?.upstream && st.ahead > 0 && r.author === currentUser() && closed && !!r.proposal?.forge;
}

/** Cleanup after a refusal (explicit button with confirmation): `fetch origin`, then `reset --keep origin/<branch>`; refused with changes not committed. */
export async function cleanUpRejected(r: ChangeRequest): Promise<boolean> {
  if (!canCleanUp(r)) return false;
  const ok = await resetToOrigin();
  if (ok) setMessage(tt("forge.cleanedUp").replace("{branch}", r.proposal?.forge?.branch ?? prBranch(r.docId, r.branch)));
  return ok;
}

/** Reject with a PR: closed on the forge with the reason as a comment, then rejected here. */
export async function rejectWithPull(r: ChangeRequest, reason: string): Promise<boolean> {
  const a = forgeAdapter();
  const pull = pullOf(r);
  if (a && pull && pull.state === "open") {
    const done = await guard(async () => {
      if (reason.trim()) await a.addComment(pull.number, reason.trim());
      return a.closePull(pull.number);
    });
    if (!done) return false;
    setPulls(pulls().map((x) => (x.number === pull.number ? done : x)));
  }
  const ok = await rejectRequest(r.docId, r.branch, reason);
  if (ok && pull) await run({ type: "proposal-forge", docId: r.docId, name: r.branch, forge: { number: pull.number, url: pull.url, state: "closed", branch: pull.head } }, r.docId);
  return ok;
}

/** An open PR whose proposal is not here yet: merged from here (then pulled), or closed. */
export async function decideRemote(u: PullUpdate, accept: boolean): Promise<void> {
  const a = forgeAdapter();
  if (!a) return;
  const done = await guard<unknown>(() => (accept ? a.mergePull(u.pull.number, { title: tt("forge.mergeTitle").replace("{n}", String(u.pull.number)).replace("{branch}", u.branch) }) : a.closePull(u.pull.number)));
  if (!done) return;
  if (accept && isDesktop && gitView().repo) {
    await pullRepo("rebase");
    await refresh();
  }
  await syncForge();
}

// --- Comments -------------------------------------------------------------------------------------------------------------

export async function pullComments(n: number): Promise<ForgeComment[]> {
  const a = forgeAdapter();
  return a ? ((await guard(() => a.listComments(n))) ?? []) : [];
}

/** Comment on a change request: in its thread here, and on its PR when comments are shared. */
export async function commentRequest(r: ChangeRequest, text: string): Promise<boolean> {
  const id = newTeamId("c");
  if (!(await run({ type: "comment", comment: { id, node: requestNode(r.docId, r.branch), text } }, r.docId))) return false;
  const a = forgeAdapter();
  const pull = pullOf(r);
  const c = commentsOf(team(), requestNode(r.docId, r.branch)).find((x) => x.id === id);
  if (a && pull && c && forgeSettings().comments) await guard(() => a.addComment(pull.number, forgeCommentBody(c)));
  return true;
}

async function postPendingComments(a: ForgeAdapter): Promise<void> {
  for (const r of requests()) {
    const pull = pullOf(r);
    if (!pull || pull.state !== "open") continue;
    const local = commentsOf(team(), requestNode(r.docId, r.branch));
    if (!local.some((c) => c.author === currentUser())) continue;
    const remote = await a.listComments(pull.number);
    for (const c of commentsToPost(local, remote, currentUser())) await a.addComment(pull.number, forgeCommentBody(c));
  }
}

// --- Tasks ↔ issues -------------------------------------------------------------------------------------------------------

export async function issueFromTask(taskId: string): Promise<boolean> {
  const a = forgeAdapter();
  const t = team()?.tasks[taskId];
  if (!a || !t || t.issue) return false;
  const login = t.assignee ? forgeSettings().logins?.[t.assignee] : undefined;
  const doc = project() ? documentOf(project()!, t.node.split(":")[0]!) : undefined;
  const body = `${doc ? `**${doc.name}** · ${docLink(a.repo, "HEAD", unfoldedPath(doc.path))}\n\n` : ""}${tt("forge.issueFrom")} (${t.createdBy})`;
  const issue = await guard(() => a.createIssue({ title: t.title, body, ...(login ? { assignees: [login] } : {}) }));
  if (!issue) return false;
  const ok = await run({ type: "task-update", id: taskId, patch: { issue: issue.number } }, doc?.id);
  if (ok) setMessage(tt("forge.issueMade").replace("{n}", String(issue.number)));
  return ok;
}

async function syncIssues(a: ForgeAdapter): Promise<void> {
  const linked = liveTasks(team()).filter((t) => t.issue).slice(0, 50);
  if (!linked.length) return;
  const issues = new Map<number, ForgeIssue>();
  for (const t of linked) issues.set(t.issue!, await a.getIssue(t.issue!));
  for (const act of issueActions(linked, issues, forgeSettings().logins)) {
    if (act.kind === "task") await run({ type: "task-update", id: act.task, patch: act.patch });
    else await a.updateIssue(act.issue, act.patch);
  }
}

export const issueUrl = (n: number): string => `${forgeRepo()?.web ?? ""}/issues/${n}`;
export const forgeBusy = (): boolean => busy() || syncing();
