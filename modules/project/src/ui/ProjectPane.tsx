import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { BadgeBar, BadgeFilter, BadgePills, BadgeSettings } from "./DocBadges.tsx";
import { badgeFilter, passesBadgeFilter } from "./badges-store.ts";
import { kindOf } from "@app/docfiles/documents.ts";
import { docAtPath, docFile } from "@app/docfiles/fs.ts";
import { activate, isDirty } from "@app/workspace.ts";
import { isDesktop } from "@app/desktop.ts";
import { canSignIn, requestSignIn, showRightTab } from "@app/host.ts";
import { DEFAULT_NAMING_TEMPLATE, DEFAULT_PREFIXES, formatDocName, isManager, isOwner, MAIN, searchProject, shortId, type Branch, type NamingSettings, type ProjectDocument, type Version } from "../engine/index.ts";
import {
  addDocument,
  addOpenDocuments,
  branchesOf,
  busy,
  closeProject,
  createBranch,
  createProject,
  currentUser,
  addMember,
  acceptAndOpen,
  declineInvitation,
  invitations,
  loadInvitations,
  withdrawInvitation,
  docStatus,
  editedDoc,
  errorText,
  forkCurrent,
  forkDocument,
  isOnline,
  joinCurrent,
  listProjectsOnline,
  online,
  openOnline,
  removeMember,
  renameFromTemplate,
  setLocalRole,
  setNaming,
  setOnlineRole,
  setVisibility,
  shareOnline,
  signedIn,
  loadAllowance,
  privateAllowance,
  setPrivateOffer,
  fullPath,
  headVersion,
  historyOf,
  linkOf,
  openBranch,
  openProject,
  openVersion,
  project,
  publishVersion,
  refresh,
  releaseDoc,
  reserveDoc,
  run,
  unpublished,
  outdatedOf,
  confirmReloadLatest,
  keepMine,
  resumable,
  syncState,
  resumeProject,
  forgetResume,
  branchLabel,
  canPublishMain,
  myCopy,
  proposeEdit,
  sendEdit,
} from "./store.ts";
import { openSend } from "./EditFlow.tsx";
import type { OnlineProject } from "./server-backend.ts";
import { openGraph } from "./GraphDialog.tsx";
import { CloneRepo, openGit } from "./GitDialog.tsx";
import { TasksView } from "./TasksView.tsx";
import { DiscussionView, selectPage } from "./DiscussionView.tsx";
import { hasWiki, openWiki } from "./wiki.ts";
import { RequestsView } from "./RequestsView.tsx";
import { focusNode, takeDoc, tasks, team } from "./team-store.ts";
import { proposeWithPull, pullRequestsOn } from "./forge-store.ts";
import { tt, type ProjectKey } from "./texts.ts";
import { copyPermalink, currentLink, ShareLinks } from "./ShareLinks.tsx";
import { PrivateNote, PrivateOfferNote } from "./PrivateOffer.tsx";
import { defaultPublic, privateBlocked } from "./private-allowance.ts";
import { isOfficial } from "./official-grant.ts";
import { offerProjectTour, startProjectTour } from "./ProjectTour.tsx";
import { BannedBanner, ModerationSettings, MoreMenu, ReportProjectLink, ReportsBadge } from "./ModerationView.tsx";
import { openProjectView, projectTabShown } from "./view-state.ts";
import { canModerate } from "./moderation.ts";

const KIND_ICON: Record<string, string> = { part: "◧", assembly: "⧉", drawing: "▤" };

export const date = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** State of a project document, in words (free, reserved by…, asleep). */
export function stateText(docId: string): string {
  const st = docStatus(docId);
  if (!st.info) return tt("state.free");
  const r = st.info.reservation;
  if (st.state === "dormant") return tt("state.dormant").replace("{user}", r.by).replace("{days}", String(st.info.idleDays));
  const today = st.info.sinceDays < 1;
  if (r.by === currentUser()) return tt(today ? "state.mineToday" : "state.mine").replace("{days}", String(st.info.sinceDays));
  return tt(today ? "state.reservedToday" : "state.reserved").replace("{user}", r.by).replace("{days}", String(st.info.sinceDays));
}

export function VersionLine(p: { v: Version }) {
  return (
    <span class="prj-version" title={p.v.id}>
      <code>{shortId(p.v.id)}</code> · {p.v.author} · {date(p.v.at)}
      <Show when={p.v.message}> · « {p.v.message} »</Show>
    </span>
  );
}

/** « Sign in » where an action needs an account (shown when the account module offers it). */
function SignIn(p: { text: string }) {
  return (
    <div class="prj-signin">
      <p class="prj-hint">{p.text}</p>
      <Show when={canSignIn()}>
        <button class="btn primary" data-testid="prj-signin" onClick={() => requestSignIn()}>
          {tt("account.signIn")}
        </button>
      </Show>
    </div>
  );
}

/** Panel without a project: create one, or open one. */
export function NoProject() {
  const [name, setName] = createSignal("");
  return (
    <>
      <Show when={resumable()}>
        {(r) => (
          <div class="prj-card" data-testid="prj-resume">
            <p class="prj-hint warn">{r().reason}</p>
            <div class="prj-actions">
              <button class="btn primary" disabled={busy()} onClick={() => void resumeProject()}>
                {tt("pane.resume").replace("{name}", r().name || tt("title"))}
              </button>
              <button class="link-btn" onClick={() => forgetResume()}>
                {tt("pane.resumeForget")}
              </button>
            </div>
          </div>
        )}
      </Show>
      <p class="prj-hint">{tt("pane.none")}</p>
      <input type="text" aria-label={tt("pane.name")} placeholder={tt("pane.name")} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
      <div class="prj-actions">
        <button class="btn primary" data-testid="prj-new" disabled={busy()} onClick={() => void createProject(name().trim())}>
          {tt("cmd.new")}
        </button>
        <button class="btn" disabled={busy()} onClick={() => void openProject()}>
          {tt("cmd.open")}
        </button>
      </div>
      <Show when={!signedIn()}>
        <p class="prj-hint" data-testid="prj-new-account">{tt("pane.newNeedsAccount")}</p>
      </Show>
      <CloneRepo />
      <OnlineBrowser />
    </>
  );
}

/** Invitations waiting for an answer (counted on the Project icon): accept (then the working folder) or decline. */
export function Invitations() {
  return (
    <Show when={invitations().length}>
      <div class="prj-card prj-invitations">
        <h4>{tt("online.invitations")}</h4>
        <ul class="prj-online-list" data-testid="prj-invitations">
          <For each={invitations()}>
            {(i) => (
              <li data-invitation={i.id}>
                <strong>{i.projectName}</strong>
                <div class="prj-hint">
                  {tt("online.invitedBy").replace("{user}", i.invitedBy ?? "?")} ({tt(`online.role.${i.role}` as ProjectKey)})
                </div>
                <div class="prj-actions">
                  <button class="btn primary" disabled={busy()} title={tt("online.folderHint")} onClick={() => void acceptAndOpen(i)}>
                    {tt("online.accept")}
                  </button>
                  <button class="link-btn" disabled={busy()} onClick={() => void declineInvitation(i)}>
                    {tt("online.decline")}
                  </button>
                </div>
              </li>
            )}
          </For>
        </ul>
      </div>
    </Show>
  );
}

/** « All public projects » (Home tab, File menu): the Project tab with the list of public projects open. */
const [browseRequest, setBrowseRequest] = createSignal(0);
export function showPublicProjects(): void {
  setBrowseRequest((n) => n + 1);
  showRightTab("right.project");
}

/** Online projects of the account, or public ones: open, join, or fork in one click (then the working folder). */
export function OnlineBrowser() {
  const [open, setOpen] = createSignal(false);
  const [scope, setScope] = createSignal<"mine" | "public">("mine");
  const [q, setQ] = createSignal("");
  const [list, setList] = createSignal<OnlineProject[] | null>(null);
  const [error, setError] = createSignal("");
  const load = async () => {
    setError("");
    try {
      setList(await listProjectsOnline(scope(), q().trim()));
    } catch (e) {
      setList([]);
      setError(errorText(e));
    }
  };
  const toggle = () => {
    setOpen(!open());
    if (open() && signedIn()) void load();
  };
  createEffect(
    on(browseRequest, (n) => {
      if (!n) return;
      setOpen(true);
      setScope("public");
      if (signedIn()) void load();
    }),
  );
  return (
    <div class="prj-online">
      <button class="link-btn" aria-expanded={open()} onClick={toggle}>
        {open() ? "▾" : "▸"} {tt("online.browse")}
      </button>
      <Show when={open()}>
        <Show when={signedIn()} fallback={<SignIn text={tt("online.signIn")} />}>
          <div class="prj-row" role="radiogroup">
            <label class="check">
              <input type="radio" name="prj-online-scope" checked={scope() === "mine"} onChange={() => (setScope("mine"), void load())} />
              {tt("online.mine")}
            </label>
            <label class="check">
              <input type="radio" name="prj-online-scope" checked={scope() === "public"} onChange={() => (setScope("public"), void load())} />
              {tt("online.publicList")}
            </label>
          </div>
          <input type="search" aria-label={tt("online.search")} placeholder={tt("online.search")} value={q()} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && void load()} />
          <Show when={error()}>
            <p class="prj-hint warn">{error()}</p>
          </Show>
          {/* With a project open, the bar of the project shows it (OnlineBar). */}
          <Show when={!project()}>
            <PrivateOfferNote />
          </Show>
          <ul class="prj-online-list" data-testid="prj-online-list">
            <For each={list() ?? []} fallback={<li class="prj-hint">{list() ? tt("online.none") : "…"}</li>}>
              {(p) => (
                <li data-project={p.id}>
                  <strong>{p.name}</strong> <span class="prj-chip">{tt(p.visibility === "public" ? "online.public" : "online.private")}</span>
                  <div class="prj-hint">
                    {tt("online.by").replace("{owner}", p.owner).replace("{n}", String(p.documents)).replace("{m}", String(p.members))}
                  </div>
                  <div class="prj-actions">
                    <Show
                      when={p.role}
                      fallback={
                        <button class="btn primary" disabled={busy()} title={tt("online.folderHint")} onClick={() => void openOnline(p.id, "join", { name: p.name })}>
                          {tt("online.join")}
                        </button>
                      }
                    >
                      <button class="btn primary" disabled={busy()} title={tt("online.folderHint")} onClick={() => void openOnline(p.id, "open", { name: p.name })}>
                        {tt("online.open")}
                      </button>
                    </Show>
                    <button class="btn" disabled={busy()} title={tt("online.forkTitle")} onClick={() => void openOnline(p.id, "fork", { name: p.name })}>
                      {tt("online.fork")}
                    </button>
                    <button class="link-btn" disabled={busy()} onClick={() => void openOnline(p.id, p.role ? "open" : "join", { pick: true })}>
                      {tt("pane.chooseFolder")}
                    </button>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </div>
  );
}

/** Online state of the open project: share a local project, or join / fork / sync an online one. */
export function OnlineBar() {
  // Public proposed when the account cannot have one more private online project (free account, Premium limit).
  const [chosen, setChosen] = createSignal<boolean | null>(null);
  const makePublic = () => chosen() ?? defaultPublic(privateAllowance());
  const choosePublic = (pub: boolean, input: HTMLInputElement) => {
    const blocked = pub ? null : privateBlocked(privateAllowance());
    if (blocked) {
      input.checked = true;
      setPrivateOffer(blocked);
      return;
    }
    setChosen(pub);
  };
  createEffect(on(signedIn, (yes) => yes && void loadAllowance()));
  return (
    <Show
      when={isOnline()}
      fallback={
        <details class="prj-online">
          <summary>{tt("online.share")}</summary>
          <Show when={signedIn()} fallback={<SignIn text={tt("online.signIn")} />}>
            <p class="prj-hint">{tt("online.shareHint")}</p>
            <label class="check">
              <input type="checkbox" checked={makePublic()} onChange={(e) => choosePublic(e.currentTarget.checked, e.currentTarget)} />
              {tt("online.makePublic")}
            </label>
            <p class="prj-hint">
              {tt("priv.privateChoice")} <PrivateNote />
            </p>
            <PrivateOfferNote />
            <button class="btn primary" disabled={busy()} onClick={() => void shareOnline(makePublic() ? "public" : "private")}>
              {tt("online.share")}
            </button>
          </Show>
        </details>
      }
    >
      <Show when={online() && !online()!.me}>
        <p class="prj-hint warn" data-testid="prj-online-readonly">
          {tt("online.readOnly")}
        </p>
      </Show>
      <div class="prj-actions">
        <Show when={online() && !online()!.me}>
          <button class="btn primary" disabled={busy()} onClick={() => void joinCurrent()}>
            {tt("online.join")}
          </button>
        </Show>
        <button class="btn" disabled={busy()} data-testid="prj-online-fork" title={isOfficial(online()?.id) ? `${tt("online.forkTitle")}\n\n${tt("grant.forkNotice")}` : tt("online.forkTitle")} onClick={() => void forkCurrent()}>
          {tt("online.forkProject")}
        </button>
        <button class="link-btn" disabled={busy()} onClick={() => void refresh()}>
          {tt("online.sync")}
        </button>
      </div>
      <PrivateOfferNote />
      <InviteTop />
      <SyncLine />
    </Show>
  );
}

/** « Invite » at the top of a shared project (owner): an e-mail, sent at once. */
function InviteTop() {
  const [open, setOpen] = createSignal(false);
  const [email, setEmail] = createSignal("");
  return (
    <Show when={online()?.me?.role === "owner"}>
      <Show
        when={open()}
        fallback={
          <button class="btn" data-testid="prj-invite-top" onClick={() => setOpen(true)}>
            ＋ {tt("pane.inviteTop")}
          </button>
        }
      >
        <div class="prj-row">
          <input type="email" aria-label={tt("online.invite")} placeholder={tt("online.invite")} value={email()} onInput={(e) => setEmail(e.currentTarget.value)} />
          <button class="btn primary" disabled={busy() || !email().includes("@")} onClick={() => void addMember(email()).then((ok) => ok && (setEmail(""), setOpen(false)))}>
            {tt("online.inviteBtn")}
          </button>
        </div>
      </Show>
    </Show>
  );
}

/** When the project was last synchronised (every 30 s, and by « Sync »), or why the last try failed. */
export function SyncLine() {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 15_000);
  onCleanup(() => clearInterval(timer));
  const ago = (at: number) => {
    const s = Math.max(0, Math.round((now() - at) / 1000));
    return s < 60 ? tt("sync.seconds").replace("{n}", String(s)) : tt("sync.minutes").replace("{n}", String(Math.round(s / 60)));
  };
  return (
    <Show when={syncState().error} fallback={<Show when={syncState().at}>{(at) => <p class="prj-hint" data-testid="prj-sync">{tt("sync.upToDate").replace("{ago}", ago(at()))}</p>}</Show>}>
      {(err) => (
        <p class="prj-hint warn" data-testid="prj-sync">
          {tt("sync.failed").replace("{reason}", err())}
        </p>
      )}
    </Show>
  );
}

/** Members of an online project: the owner adds (e-mail) and removes; a member leaves. */
export function OnlineMembers() {
  const [email, setEmail] = createSignal("");
  const owner = () => online()?.me?.role === "owner";
  onMount(() => {
    void loadInvitations();
    void loadAllowance();
  });
  return (
    <Show when={online()}>
      {(o) => (
        <>
          <label class="check">
            <input
              type="checkbox"
              checked={o().visibility === "public"}
              disabled={!owner() || busy()}
              onChange={(e) => {
                const input = e.currentTarget;
                // Public → private: the right is needed (already private projects are never touched).
                const blocked = input.checked ? null : privateBlocked(privateAllowance());
                if (blocked) {
                  input.checked = true;
                  setPrivateOffer(blocked);
                  return;
                }
                void setVisibility(input.checked ? "public" : "private");
              }}
            />
            {tt("online.makePublic")}
          </label>
          <Show when={owner() && o().visibility === "public"}>
            <p class="prj-hint">
              {tt("priv.privateChoice")} <PrivateNote />
            </p>
          </Show>
          <ul class="prj-members" data-testid="prj-members">
            <For each={o().members}>
              {(m) => (
                <li>
                  {m.name} <span class="prj-hint">({tt(`online.role.${m.role}` as ProjectKey)})</span>
                  <Show when={owner() && m.userId && m.role !== "owner"}>
                    <button class="link-btn" data-testid="prj-role" disabled={busy()} onClick={() => void setOnlineRole(m.userId!, m.role === "maintainer" ? "contributor" : "maintainer")}>
                      {m.role === "maintainer" ? tt("role.demote") : tt("role.promote")}
                    </button>
                  </Show>
                  <Show when={m.userId && m.role !== "owner" && (owner() || canModerate() || m.name === o().me?.name)}>
                    <button class="link-btn" disabled={busy()} onClick={() => void removeMember(m.userId!)}>
                      {m.name === o().me?.name ? tt("online.leave") : tt("online.remove")}
                    </button>
                  </Show>
                  <Show when={m.moderator}>
                    {" "}
                    <span class="prj-chip">{tt("mod.designated")}</span>
                  </Show>
                  <MoreMenu target={{ kind: "member", key: m.name, label: m.name, author: m.name }} />
                </li>
              )}
            </For>
          </ul>
          <Show when={owner() && o().invitations?.length}>
            <p class="prj-hint">{tt("online.pending")}</p>
            <ul class="prj-members" data-testid="prj-pending">
              <For each={o().invitations}>
                {(i) => (
                  <li>
                    {i.email}
                    <button class="link-btn" disabled={busy()} onClick={() => void withdrawInvitation(i.id)}>
                      {tt("online.withdraw")}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={owner()}>
            <div class="prj-row">
              <input type="email" aria-label={tt("online.invite")} placeholder={tt("online.invite")} value={email()} onInput={(e) => setEmail(e.currentTarget.value)} />
              <button class="btn" disabled={busy() || !email().includes("@")} onClick={() => void addMember(email()).then((ok) => ok && setEmail(""))}>
                {tt("online.inviteBtn")}
              </button>
            </div>
          </Show>
        </>
      )}
    </Show>
  );
}

/** Card of the active document: state, branch, last version and the actions. */
export function ActiveDoc() {
  const [message, setMessage] = createSignal("");
  const [resMessage, setResMessage] = createSignal("");
  const [due, setDue] = createSignal("");
  const [branchName, setBranchName] = createSignal("");
  const [proposal, setProposal] = createSignal("");
  const [showHistory, setShowHistory] = createSignal(false);
  const appId = () => editedDoc();
  const link = () => linkOf(appId());
  return (
    <Show when={kindOf(appId())} fallback={<p class="prj-hint">{tt("pane.noDoc")}</p>}>
      <Show
        when={link()}
        fallback={
          <div class="prj-card">
            {/* A new empty document (never saved, nothing drawn): nothing to add, and adding it would put an empty
                part in a shared project. */}
            <Show when={docFile(appId()) || isDirty(appId())} fallback={<p class="prj-hint">{tt("pane.notInEmpty")}</p>}>
              <p class="prj-hint">{tt("pane.notIn")}</p>
              <button class="btn" disabled={busy()} onClick={() => void addDocument(appId())}>
                {tt("pane.add")}
              </button>
            </Show>
          </div>
        }
      >
        {(l) => {
          const doc = () => l().doc;
          const branch = () => l().branch ?? MAIN;
          const head = () => headVersion(doc().id, branch());
          const st = () => docStatus(doc().id);
          const mine = () => st().info?.reservation.by === currentUser();
          const othersActive = () => st().state === "reserved" && !mine();
          const canRelease = () => !!st().info && (mine() || st().state === "dormant" || isManager(project()!, currentUser()));
          const current = () => branchesOf(doc().id).find((b) => b.name === branch());
          return (
            <div class="prj-card" data-doc={doc().id}>
              <h3>
                {KIND_ICON[doc().kind] ?? "◇"} {doc().name}
                <Show when={doc().number}>
                  <span class="prj-chip" data-testid="prj-number" title={formatDocName(project()!, doc())}>
                    {doc().number!.code}
                  </span>
                </Show>
                <span class="prj-chip" classList={{ fork: branch() !== MAIN }} data-testid="prj-branch" title={l().snapshot ? l().snapshot! : branch()}>
                  {l().snapshot ? shortId(l().snapshot!) : branchLabel(branch(), doc().id)}
                </span>
                <button class="link-btn prj-wiki-icon" classList={{ empty: !hasWiki(doc().id) }} data-testid="prj-active-wiki" title={tt(hasWiki(doc().id) ? "wiki.openTitle" : "wiki.emptyTitle")} onClick={() => openWiki(doc().id)}>
                  📖 {tt("wiki.button")}
                </button>
              </h3>
              <div class="prj-row prj-card-badges">
                <BadgeBar docId={doc().id} />
              </div>
              <Show
                when={!l().snapshot}
                fallback={
                  <>
                    <p class="prj-hint">{tt("pane.snapshot").replace("{v}", shortId(l().snapshot!))}</p>
                    <button class="btn" onClick={() => void openBranch(doc().id, MAIN)}>
                      {tt("pane.openWorking")}
                    </button>
                  </>
                }
              >
                <p class="prj-state" data-state={st().state} data-testid="prj-state">
                  {stateText(doc().id)}
                  <Show when={st().info?.reservation.message}> — « {st().info!.reservation.message} »</Show>
                </p>
                <Show when={mine() && st().info?.reminder}>
                  <p class="prj-hint warn">{tt("state.reminder")}</p>
                </Show>
                <p class="prj-hint">
                  {tt("pane.last")} : <Show when={head()} fallback={tt("pane.noVersion")}>{(v) => <VersionLine v={v()} />}</Show>
                </p>
                <Show when={unpublished(appId())}>
                  <p class="prj-hint warn" data-testid="prj-unpublished">
                    ● {tt("pane.unpublished")}
                  </p>
                </Show>
                <Show when={outdatedOf(appId())}>
                  {(v) => (
                    <div class="prj-card warn" data-testid="prj-outdated">
                      <p class="prj-hint warn">{tt("banner.newer").replace("{v}", shortId(v().id)).replace("{author}", v().author)}</p>
                      <div class="prj-actions">
                        <button class="btn primary" disabled={busy()} onClick={() => void confirmReloadLatest(appId())}>
                          {tt("stale.reload")}
                        </button>
                        <Show when={branch() === MAIN}>
                          <button class="btn" disabled={busy()} onClick={() => void keepMine(appId(), message())}>
                            {tt("stale.propose")}
                          </button>
                        </Show>
                      </div>
                    </div>
                  )}
                </Show>

                <Show when={branch() === MAIN && !canPublishMain() && myCopy(doc().id)?.status !== "proposed"}>
                  <button class="btn primary prj-wide" data-testid="prj-propose-edit" disabled={busy()} onClick={() => void proposeEdit(appId())}>
                    ✎ {myCopy(doc().id) ? tt("edit.resume") : tt("edit.propose")}
                  </button>
                </Show>
                <Show when={current()?.fork && current()?.status === "active" && current()?.createdBy === currentUser()}>
                  <button class="btn primary prj-wide" data-testid="prj-send-open" disabled={busy()} onClick={() => openSend(doc().id, branch(), doc().name)}>
                    ✉ {tt("edit.send")}
                  </button>
                </Show>
                <div class="prj-row">
                  <input type="text" aria-label={tt("pane.message")} placeholder={tt("pane.message")} value={message()} onInput={(e) => setMessage(e.currentTarget.value)} />
                  <button
                    class="btn"
                    classList={{ primary: canPublishMain() || branch() !== MAIN }}
                    title={tt("pane.publishTitle")}
                    disabled={busy()}
                    onClick={() => void publishVersion(appId(), message()).then((v) => v && setMessage(""))}
                  >
                    {tt("pane.publish")}
                  </button>
                </div>

                <Show when={branch() === MAIN}>
                  <div class="prj-row">
                    <Show
                      when={!mine()}
                      fallback={
                        <button class="btn" disabled={busy()} onClick={() => void releaseDoc(doc().id)}>
                          {tt("pane.release")}
                        </button>
                      }
                    >
                      <input type="text" aria-label={tt("pane.reserveMessage")} placeholder={tt("pane.reserveMessage")} value={resMessage()} onInput={(e) => setResMessage(e.currentTarget.value)} />
                      <button class="btn" disabled={busy() || othersActive()} title={tt("pane.takeTitle")} data-testid="prj-take" onClick={() => void takeDoc(doc().id, resMessage()).then((ok) => ok && setResMessage(""))}>
                        {tt("pane.take")}
                      </button>
                      <Show when={!mine() && canRelease()}>
                        <button class="btn" disabled={busy()} onClick={() => void releaseDoc(doc().id)}>
                          {tt("pane.release")}
                        </button>
                      </Show>
                    </Show>
                  </div>
                </Show>

                <button class="link-btn" data-testid="prj-doc-tasks" onClick={() => focusNode(doc().id)}>
                  ☐ {tt("pane.tasksOf").replace("{n}", String(tasks().filter((t) => t.node.split(":")[0] === doc().id && t.status !== "done").length))}
                </button>

                <details class="prj-advanced" data-testid="prj-advanced">
                <summary>{tt("pane.advanced")} — {tt("pane.branches")}</summary>
                <Show when={branch() === MAIN && !mine()}>
                  <div class="prj-row">
                    <input type="number" min="0" class="prj-days" aria-label={tt("pane.due")} placeholder={tt("pane.due")} value={due()} onInput={(e) => setDue(e.currentTarget.value)} />
                    <button class="btn" title={tt("pane.reserveTitle")} disabled={busy() || othersActive()} onClick={() => void reserveDoc(doc().id, resMessage(), Number(due()) || undefined).then((ok) => ok && setResMessage(""))}>
                      {tt("pane.reserve")}
                    </button>
                  </div>
                </Show>
                <ul class="prj-branches">
                  <For each={branchesOf(doc().id)}>
                    {(b: Branch) => (
                      <li classList={{ current: b.name === branch() }}>
                        <span class="prj-branch-name" title={b.name}>
                          {branchLabel(b.name, doc().id)}
                        </span>
                        <Show when={b.status !== "active"}>
                          <span class="prj-chip">{tt(`status.${b.status}` as ProjectKey)}</span>
                        </Show>
                        <Show when={b.head}>
                          <code title={b.head!}>{shortId(b.head!)}</code>
                        </Show>
                        <Show when={b.name !== branch()} fallback={<span class="prj-hint"> ({tt("pane.current")})</span>}>
                          <button class="link-btn" disabled={busy()} onClick={() => void openBranch(doc().id, b.name)}>
                            {tt("pane.switch")}
                          </button>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
                <div class="prj-row">
                  <input type="text" aria-label={tt("pane.branchName")} placeholder={tt("pane.branchName")} value={branchName()} onInput={(e) => setBranchName(e.currentTarget.value)} />
                  <button class="btn" disabled={busy() || !branchName().trim()} onClick={() => void createBranch(appId(), branchName()).then((id) => id && setBranchName(""))}>
                    {tt("pane.newBranch")}
                  </button>
                  <button class="btn" disabled={busy()} onClick={() => void createBranch(appId(), branchName(), true).then((id) => id && setBranchName(""))}>
                    {tt("pane.fork")}
                  </button>
                </div>
                <Show when={current()?.fork && current()?.status === "active" && current()?.createdBy === currentUser() && head()}>
                  <div class="prj-row">
                    <input type="text" aria-label={tt("cr.message")} placeholder={tt("cr.message")} data-testid="prj-propose-message" value={proposal()} onInput={(e) => setProposal(e.currentTarget.value)} />
                    <button class="btn" data-testid="prj-propose" disabled={busy()} onClick={() => void (pullRequestsOn() ? proposeWithPull(doc().id, branch(), proposal()) : sendEdit(doc().id, branch(), proposal())).then((ok) => ok && setProposal(""))}>
                      {tt("pane.propose")}
                    </button>
                  </div>
                </Show>
                </details>
              </Show>

              <button class="link-btn" aria-expanded={showHistory()} onClick={() => setShowHistory(!showHistory())}>
                {showHistory() ? "▾" : "▸"} {tt("pane.history")} ({historyOf(doc().id).length})
              </button>
              <Show when={showHistory()}>
                <ul class="prj-history">
                  <For each={historyOf(doc().id)}>
                    {(v) => (
                      <li>
                        <span class="prj-chip" classList={{ fork: v.branch !== MAIN }} title={v.branch}>
                          {branchLabel(v.branch, doc().id)}
                        </span>{" "}
                        <VersionLine v={v} />
                        <button class="link-btn" title={tt("pane.openTitle")} onClick={() => void openVersion(v.id)}>
                          {tt("pane.open")}
                        </button>
                        <Show when={currentLink()}>
                          <button class="link-btn" data-testid="prj-copy-permalink" title={tt("link.permalinkTitle")} onClick={() => copyPermalink(doc().id, v.id)}>
                            {tt("link.permalink.short")}
                          </button>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          );
        }}
      </Show>
    </Show>
  );
}

export function DocRow(p: { d: ProjectDocument }) {
  const head = () => headVersion(p.d.id);
  const st = () => docStatus(p.d.id);
  /** Reserved by someone else, or asleep: fork it in one click. */
  const forkable = () => !!head() && !!st().info && (st().state === "dormant" || st().info!.reservation.by !== currentUser());
  const open = () => {
    const id = docAtPath(fullPath(p.d.path));
    if (id) activate(id);
    else void openBranch(p.d.id, MAIN);
  };
  return (
    <li>
      <button class="prj-doc" onClick={open} title={p.d.path}>
        <span>{KIND_ICON[p.d.kind] ?? "◇"}</span>
        <span class="prj-doc-name">
          <Show when={p.d.number}>
            <code class="prj-doc-number">{p.d.number!.code}</code>{" "}
          </Show>
          {p.d.name}
        </span>
        <BadgePills docId={p.d.id} />
        <span class="prj-doc-state" data-state={docStatus(p.d.id).state}>
          {stateText(p.d.id)}
        </span>
        <code>{head() ? shortId(head()!.id) : "—"}</code>
      </button>
      <button
        class="link-btn prj-wiki-icon"
        classList={{ empty: !hasWiki(p.d.id) }}
        data-testid="prj-doc-wiki"
        data-filled={hasWiki(p.d.id) ? "1" : "0"}
        title={tt(hasWiki(p.d.id) ? "wiki.openTitle" : "wiki.emptyTitle")}
        aria-label={`${tt("wiki.button")} ${p.d.name}`}
        onClick={() => openWiki(p.d.id)}
      >
        📖
      </button>
      <Show when={p.d.number && project()!.settings.naming?.enabled && !p.d.path.endsWith(`${formatDocName(project()!, p.d)}${p.d.path.slice(p.d.path.lastIndexOf("."))}`)}>
        <button class="link-btn" disabled={busy()} title={formatDocName(project()!, p.d)} onClick={() => void renameFromTemplate(p.d.id)}>
          {tt("naming.rename")}
        </button>
      </Show>
      <Show when={forkable()}>
        <button class="link-btn prj-doc-fork" disabled={busy()} title={tt("doc.forkTitle")} data-testid="prj-doc-fork" onClick={() => void forkDocument(p.d.id)}>
          ⑂ {tt("doc.fork")}
        </button>
      </Show>
    </li>
  );
}

/** Search of the project: documents, their wiki (title and text), discussion pages. */
export function Search() {
  const [q, setQ] = createSignal("");
  const hits = () => (q().trim() ? searchProject(project()!, team(), q()) : []);
  const go = (h: ReturnType<typeof hits>[number]) => {
    if (h.kind === "page") {
      selectPage(h.id);
      const d = document.querySelector<HTMLDetailsElement>('details[data-testid="prj-discussion"]');
      if (d) d.open = true;
      queueMicrotask(() => d?.scrollIntoView?.({ block: "nearest" }));
    } else openWiki(h.id);
  };
  return (
    <div class="prj-search" data-testid="prj-search">
      <input type="search" data-testid="prj-search-input" aria-label={tt("search.label")} placeholder={tt("search.label")} value={q()} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")} />
      <Show when={q().trim()}>
        <ul class="prj-search-hits" data-testid="prj-search-hits">
          <For each={hits()} fallback={<li class="prj-hint">{tt("search.none")}</li>}>
            {(h) => (
              <li>
                <button class="prj-doc" data-testid="prj-search-hit" data-kind={h.kind} onClick={() => go(h)}>
                  <span>{h.kind === "page" ? "☰" : "📖"}</span>
                  <span class="prj-doc-name">
                    {h.title}
                    <Show when={h.snippet}>
                      <small class="prj-search-snippet">{h.snippet}</small>
                    </Show>
                  </span>
                  <span class="prj-doc-state">{tt(h.kind === "page" ? "search.page" : h.kind === "wiki" ? "search.wiki" : "search.doc")}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/** Automatic naming (owner or admin): template, project code, prefixes, file renamed from the template. */
function NamingSettingsView() {
  const p = () => project()!;
  const cur = (): NamingSettings => p().settings.naming ?? { enabled: false, template: DEFAULT_NAMING_TEMPLATE, prefixes: { ...DEFAULT_PREFIXES }, renameFile: false };
  const can = () => isManager(p(), currentUser());
  const save = (patch: Partial<NamingSettings>) => void setNaming({ ...cur(), ...patch });
  const example = () => formatDocName({ ...p(), settings: { ...p().settings, naming: { ...cur(), enabled: true } } }, { name: tt("naming.exampleName"), kind: "part", number: { prefix: cur().prefixes.part ?? "P", n: 12, code: "" } });
  return (
    <div class="prj-naming" data-testid="prj-naming">
      <h4>{tt("naming.title")}</h4>
      <label class="check">
        <input type="checkbox" data-testid="prj-naming-enabled" checked={cur().enabled} disabled={!can() || busy()} onChange={(e) => save({ enabled: e.currentTarget.checked })} />
        {tt("naming.enabled")}
      </label>
      <label>
        {tt("naming.template")}
        <input type="text" data-testid="prj-naming-template" value={cur().template} disabled={!can() || busy()} onChange={(e) => save({ template: e.currentTarget.value })} />
      </label>
      <label>
        {tt("naming.code")}
        <input type="text" data-testid="prj-naming-code" value={cur().code ?? ""} placeholder={formatDocName({ ...p(), settings: { ...p().settings, naming: { ...cur(), enabled: true, template: "{projet}" } } }, { name: "", kind: "part", number: { prefix: "", n: 0, code: "" } })} disabled={!can() || busy()} onChange={(e) => save({ code: e.currentTarget.value })} />
      </label>
      <div class="prj-row">
        <For each={["part", "assembly", "drawing"] as const}>
          {(k) => (
            <label>
              {tt(`naming.kind.${k}` as ProjectKey)}
              <input type="text" class="prj-days" value={cur().prefixes[k] ?? ""} disabled={!can() || busy()} onChange={(e) => save({ prefixes: { ...cur().prefixes, [k]: e.currentTarget.value.trim() } })} />
            </label>
          )}
        </For>
      </div>
      <label class="check">
        <input type="checkbox" checked={cur().renameFile} disabled={!can() || busy()} onChange={(e) => save({ renameFile: e.currentTarget.checked })} />
        {tt("naming.renameFile")}
      </label>
      <p class="prj-hint">
        {tt("naming.example")} : <code data-testid="prj-naming-example">{example()}</code>
      </p>
      <p class="prj-hint">{tt("naming.tokens")}</p>
      <Show when={!can()}>
        <p class="prj-hint">{tt("naming.managersOnly")}</p>
      </Show>
    </div>
  );
}

/** Members of a local project (roles set by the owner). */
export function LocalMembers() {
  const p = () => project()!;
  return (
    <ul class="prj-members" data-testid="prj-local-members">
      <For each={p().members}>
        {(m) => (
          <li>
            {m.name} <span class="prj-hint">({tt(`online.role.${m.role}` as ProjectKey)})</span>
            <Show when={isOwner(p(), currentUser()) && m.role !== "owner"}>
              <button class="link-btn" disabled={busy()} onClick={() => void setLocalRole(m.name, m.role === "maintainer" ? "contributor" : "maintainer")}>
                {m.role === "maintainer" ? tt("role.demote") : tt("role.promote")}
              </button>
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

/** Settings of the project (owner or admin): days before a reservation falls asleep, naming, members. */
export function Settings() {
  const p = () => project()!;
  return (
    <details class="prj-settings">
      <summary>
        {tt("pane.settings")}
        <ReportsBadge />
      </summary>
      <label>
        {tt("pane.days")}
        <input
          type="number"
          min="1"
          value={p().settings.reservationDays}
          disabled={!isManager(p(), currentUser())}
          onChange={(e) => void run({ type: "settings", patch: { reservationDays: Number(e.currentTarget.value) } })}
        />
      </label>
      <label>
        {tt("rule.label")}
        <select
          data-testid="prj-rule-select"
          value={p().settings.decision ?? "owner"}
          disabled={!isManager(p(), currentUser()) || busy()}
          onChange={(e) => void run({ type: "settings", patch: { decision: e.currentTarget.value as "owner" | "review" | "vote" } })}
        >
          <option value="owner">{tt("rule.opt.owner")}</option>
          <option value="review">{tt("rule.opt.review")}</option>
          <option value="vote">{tt("rule.opt.vote")}</option>
        </select>
      </label>
      <Show when={p().settings.decision === "review"}>
        <label>
          {tt("rule.reviewers")}
          <input type="number" min="1" value={p().settings.reviewers} disabled={!isManager(p(), currentUser()) || busy()} onChange={(e) => void run({ type: "settings", patch: { reviewers: Number(e.currentTarget.value) } })} />
        </label>
      </Show>
      <NamingSettingsView />
      <BadgeSettings />
      <Show
        when={isOnline()}
        fallback={
          <>
            <h4>{tt("pane.members")}</h4>
            <LocalMembers />
          </>
        }
      >
        <h4>{tt("pane.members")}</h4>
        <OnlineMembers />
        <ModerationSettings />
        <ReportProjectLink />
      </Show>
      <div class="prj-actions">
        <button class="link-btn" onClick={() => void refresh()}>
          {tt("cmd.refresh")}
        </button>
        <button class="link-btn" onClick={closeProject}>
          {tt("cmd.close")}
        </button>
      </div>
    </details>
  );
}

/** Next step after creating a project (audit 26): publish a first version, then share it. */
export function NextStep() {
  const text = () => {
    const p = project();
    if (!p?.documents.length || !isManager(p, currentUser())) return "";
    if (p.documents.some((d) => !headVersion(d.id))) return tt("pane.next.publish");
    return isOnline() ? "" : tt("pane.next.share");
  };
  return (
    <Show when={text()}>
      <p class="prj-hint prj-next" data-testid="prj-next">
        {text()}
      </p>
    </Show>
  );
}

/** Project tab of the right band. */
export function ProjectPane() {
  // First opening of the tab: the guided tour is offered once (« Later » / « Start »).
  onMount(() => setTimeout(offerProjectTour, 400));
  return (
    <div class="prj-pane">
      <div class="prj-tour-bar">
        <Show when={projectTabShown()}>
          <button class="btn prj-open-tab" data-testid="prj-open-tab" title={tt("view.openTabTitle")} onClick={() => openProjectView()}>
            ⊞ {tt("view.openTab")}
          </button>
        </Show>
        <button class="link-btn" data-testid="prj-tour-open" title={tt("tour.buttonTitle")} onClick={startProjectTour}>
          ? {tt("tour.button")}
        </button>
      </div>
      <Invitations />
      <Show when={project() && browseRequest()}>
        <OnlineBrowser />
      </Show>
      <Show when={project()} fallback={<NoProject />}>
        <p class="prj-hint prj-title">
          <strong>{project()!.name}</strong> ·{" "}
          <Show when={online()} fallback={tt("local")}>
            {(o) => (
              <span data-testid="prj-online">
                {tt("online.badge")} ({tt(o().visibility === "public" ? "online.public" : "online.private")})
              </span>
            )}
          </Show>
        </p>
        <OnlineBar />
        <ShareLinks />
        <BannedBanner />
        <NextStep />
        <ActiveDoc />
        <h4>
          {tt("pane.documents")} ({project()!.documents.length})
        </h4>
        <Search />
        <BadgeFilter />
        <ul class="prj-docs">
          <For each={project()!.documents.filter((d) => passesBadgeFilter(d.id))}>{(d) => <DocRow d={d} />}</For>
        </ul>
        <Show when={badgeFilter() && !project()!.documents.some((d) => passesBadgeFilter(d.id))}>
          <p class="prj-hint">{tt("badge.filterEmpty")}</p>
        </Show>
        <div class="prj-actions">
          <button class="link-btn" disabled={busy()} onClick={() => void addOpenDocuments()}>
            + {tt("pane.addOpen")}
          </button>
          <button class="btn" disabled={!project()!.documents.length} onClick={openGraph}>
            {tt("graph.open")}
          </button>
          <button class="btn" data-testid="prj-git-open" title={isDesktop ? undefined : tt("git.webOnly")} onClick={openGit}>
            {tt("git.title")}
          </button>
        </div>
        <RequestsView />
        <TasksView />
        <DiscussionView />
        <Settings />
      </Show>
    </div>
  );
}
