import { createMemo, createSignal, For, Match, onMount, Show, Switch } from "solid-js";
import { MAIN, shortId, type ProjectDocument } from "../engine/index.ts";
import {
  backend,
  busy,
  closeProject,
  currentUser,
  forgetRecent,
  headVersion,
  isOnline,
  online,
  openOnline,
  openProjectAt,
  openVersion,
  project,
  recentProjects,
  requests,
  signedIn,
  versions,
} from "./store.ts";
import { tasks } from "./team-store.ts";
import { ArchitectureView, selectArchDoc } from "./ArchitectureView.tsx";
import { WhoSection } from "./WhoView.tsx";
import { CommunityProjects } from "./CommunityProjects.tsx";
import { DiscussionView, Preview } from "./DiscussionView.tsx";
import { ModerationSettings, ReportProjectLink, ReportsBadge } from "./ModerationView.tsx";
import { date, Invitations, LocalMembers, NoProject, OnlineBar, OnlineMembers, stateText, VersionLine } from "./ProjectPane.tsx";
import { RequestsView } from "./RequestsView.tsx";
import { DiscordLinks, DiscordSetting } from "./DiscordLinks.tsx";
import { TasksView } from "./TasksView.tsx";
import { hasWiki, openWiki, wikiPage } from "./wiki.ts";
import { availableSubviews, type Subview } from "./view-logic.ts";
import { loadOnlineMine, onlineMine, setSubview, subview } from "./view-state.ts";
import { canModerate } from "./moderation.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Central view of the Project tab (in place of the 3D view): a bar of sub-views (My projects, Architecture,
 * Discussion, Tasks, Proposals, Wiki, Members, Activity, Moderation) and the chosen one, full width. The sub-views
 * reuse the components of the Project panel (`full`: always open, without their folding title).
 */

const KIND_ICON: Record<string, string> = { part: "◧", assembly: "⧉", drawing: "▤" };

/** Role of the user in the open project, in words. */
function roleText(): string {
  const o = online();
  if (o?.me) return tt(`online.role.${o.me.role}` as ProjectKey);
  const m = project()?.members.find((x) => x.name === currentUser());
  return m ? tt(`online.role.${m.role}` as ProjectKey) : "";
}

const pendingRequests = () => requests().filter((r) => r.state === "pending").length;
const openTasks = () => tasks().filter((t) => t.status !== "done").length;

/** Last published version of the project (activity). */
const lastVersion = () => Object.values(versions()).reduce<{ at: string; author: string } | null>((a, v) => (!a || v.at > a.at ? v : a), null);

function CurrentProject() {
  return (
    <Show when={project()}>
      {(p) => (
        <section class="prj-view-card prj-view-current" data-testid="prj-view-current">
          <h3>
            {p().name} <span class="prj-chip">{isOnline() ? `${tt("online.badge")} · ${tt(online()?.visibility === "public" ? "online.public" : "online.private")}` : tt("local")}</span>
            <Show when={roleText()}>
              <span class="prj-chip">{roleText()}</span>
            </Show>
          </h3>
          <p class="prj-hint" data-testid="prj-view-stats">
            {tt("view.stats").replace("{docs}", String(p().documents.length)).replace("{requests}", String(pendingRequests())).replace("{tasks}", String(openTasks()))}
          </p>
          <Show when={lastVersion()}>
            {(v) => (
              <p class="prj-hint">
                {tt("pane.last")} : {v().author} · {date(v().at)}
              </p>
            )}
          </Show>
          <DiscordLinks />
          <div class="prj-actions">
            <button class="btn primary" onClick={() => setSubview("architecture")}>
              {tt("view.sub.architecture")}
            </button>
            <button class="btn" onClick={() => setSubview("discussion")}>
              {tt("view.sub.discussion")}
            </button>
            <button class="btn" onClick={() => setSubview("requests")}>
              {tt("view.sub.requests")} ({pendingRequests()})
            </button>
            <button class="link-btn" onClick={closeProject}>
              {tt("cmd.close")}
            </button>
          </div>
        </section>
      )}
    </Show>
  );
}

/** Projects opened before on this computer, and those of the account online: switch from one to the other. */
function MyProjects() {
  onMount(() => void loadOnlineMine());
  const currentRoot = () => (project() ? (backend()?.root ?? null) : null);
  const recent = () => recentProjects().filter((r) => r.root !== currentRoot());
  const online_ = () => onlineMine().filter((o) => o.id !== online()?.id);
  return (
    <div class="prj-view-projects" data-testid="prj-view-projects">
      <Invitations />
      <CurrentProject />
      <Show when={!project()}>
        <section class="prj-view-card">
          <Show when={!recent().length && !online_().length}>
            <p class="prj-hint">{tt("view.none")}</p>
          </Show>
          <NoProject />
        </section>
      </Show>
      <div class="prj-view-cols">
        <Show when={recent().length}>
          <section class="prj-view-card">
            <h4>{tt("view.recent")}</h4>
            <ul class="prj-view-list" data-testid="prj-view-recent">
              <For each={recent()}>
                {(r) => (
                  <li data-root={r.root}>
                    <div>
                      <strong>{r.name || r.root || tt("title")}</strong>
                      <div class="prj-hint" title={r.root}>
                        {r.root || "/"}
                        <Show when={r.at}> · {date(r.at)}</Show>
                      </div>
                    </div>
                    <div class="prj-actions">
                      <button class="btn" disabled={busy()} onClick={() => void openProjectAt(r.root)}>
                        {tt("view.openThis")}
                      </button>
                      <button class="link-btn" title={tt("view.forget")} aria-label={tt("view.forget")} onClick={() => forgetRecent(r.root)}>
                        ✕
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
        <Show when={signedIn() && online_().length}>
          <section class="prj-view-card">
            <h4>{tt("view.online")}</h4>
            <ul class="prj-view-list" data-testid="prj-view-online">
              <For each={online_()}>
                {(o) => (
                  <li data-project={o.id}>
                    <div>
                      <strong>{o.name}</strong> <span class="prj-chip">{tt(o.visibility === "public" ? "online.public" : "online.private")}</span>
                      <div class="prj-hint">
                        {tt("view.onlineStats")
                          .replace("{role}", o.role ? tt(`online.role.${o.role}` as ProjectKey) : "—")
                          .replace("{docs}", String(o.documents))
                          .replace("{members}", String(o.members))
                          .replace("{date}", date(o.updatedAt))}
                      </div>
                    </div>
                    <div class="prj-actions">
                      <button class="btn" disabled={busy()} title={tt("online.folderHint")} onClick={() => void openOnline(o.id, "open", { name: o.name })}>
                        {tt("view.openThis")}
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
      </div>
      <CommunityProjects inView />
    </div>
  );
}

/** Wiki of every document: list on the left, the chosen page on the right. */
function WikiList() {
  const [pick, setPick] = createSignal<string | null>(null);
  const docs = () => project()?.documents ?? [];
  const current = () => docs().find((d) => d.id === pick()) ?? docs().find((d) => hasWiki(d.id)) ?? docs()[0];
  return (
    <div class="prj-view-split" data-testid="prj-view-wiki">
      <ul class="prj-view-list prj-view-side">
        <For each={docs()}>
          {(d: ProjectDocument) => (
            <li>
              <button class="prj-doc" classList={{ active: current()?.id === d.id }} onClick={() => setPick(d.id)}>
                <span>{KIND_ICON[d.kind] ?? "◇"}</span>
                <span class="prj-doc-name">{d.name}</span>
                <span class="prj-doc-state">{hasWiki(d.id) ? "📖" : tt("wikiView.empty")}</span>
              </button>
            </li>
          )}
        </For>
      </ul>
      <Show when={current()}>
        {(d) => (
          <section class="prj-view-card prj-view-main">
            <h3>
              {KIND_ICON[d().kind] ?? "◇"} {d().name}
              <button class="btn" data-testid="prj-view-wiki-open" onClick={() => openWiki(d().id)}>
                📖 {tt(hasWiki(d().id) ? "wiki.openTitle" : "wiki.emptyTitle")}
              </button>
            </h3>
            <p class="prj-hint">{stateText(d().id)}</p>
            <Show when={hasWiki(d().id) ? wikiPage(d().id) : null} fallback={<p class="prj-hint">{tt("wikiView.empty")}</p>}>
              {(pg) => <Preview page={pg()} />}
            </Show>
          </section>
        )}
      </Show>
    </div>
  );
}

function Members() {
  return (
    <div class="prj-view-narrow" data-testid="prj-view-members">
      <section class="prj-view-card">
        <OnlineBar />
      </section>
      <section class="prj-view-card">
        <h4>{tt("pane.members")}</h4>
        <Show when={isOnline()} fallback={<LocalMembers />}>
          <OnlineMembers />
        </Show>
      </section>
      <section class="prj-view-card">
        <WhoSection
          onPick={(docId) => {
            selectArchDoc(docId);
            setSubview("architecture");
          }}
        />
      </section>
      <section class="prj-view-card">
        <DiscordSetting />
      </section>
    </div>
  );
}

/** Published versions of the project, newest first. */
function Activity() {
  const name = (docId: string) => project()?.documents.find((d) => d.id === docId)?.name ?? docId;
  const list = createMemo(() => Object.values(versions()).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)));
  return (
    <section class="prj-view-card prj-view-narrow" data-testid="prj-view-activity">
      <h4>{tt("activity.title")}</h4>
      <ul class="prj-history prj-view-activity">
        <For each={list()} fallback={<li class="prj-hint">{tt("pane.noVersion")}</li>}>
          {(v) => (
            <li>
              <strong>{name(v.docId)}</strong>{" "}
              <span class="prj-chip" classList={{ fork: v.branch !== MAIN }} title={v.branch}>
                {v.branch === MAIN ? MAIN : v.branch}
              </span>{" "}
              <Show when={headVersion(v.docId)?.id === v.id}>
                <span class="prj-chip">{shortId(v.id)} ✓</span>{" "}
              </Show>
              <VersionLine v={v} />
              <button class="link-btn" title={tt("pane.openTitle")} onClick={() => void openVersion(v.id)}>
                {tt("pane.open")}
              </button>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}

function Moderation() {
  return (
    <section class="prj-view-card prj-view-narrow" data-testid="prj-view-moderation">
      <ModerationSettings />
      <ReportProjectLink />
    </section>
  );
}

/** Project tab: central view. */
export function ProjectView() {
  const subs = () => availableSubviews({ open: !!project(), canModerate: canModerate() });
  return (
    <div class="prj-view" data-testid="prj-view" data-sub={subview()}>
      <header class="prj-view-head">
        <Show when={project()}>
          <strong class="prj-view-name" title={project()!.name}>
            {project()!.name}
          </strong>
        </Show>
        <nav class="prj-view-tabs" role="tablist" aria-label={tt("title")}>
          <For each={subs()}>
            {(s: Subview) => (
              <button role="tab" data-sub={s} classList={{ active: subview() === s }} aria-selected={subview() === s} onClick={() => setSubview(s)}>
                {tt(`view.sub.${s}` as ProjectKey)}
                <Show when={s === "requests" && pendingRequests()}>
                  <span class="prj-badge">{pendingRequests()}</span>
                </Show>
                <Show when={s === "tasks" && openTasks()}>
                  <span class="prj-badge">{openTasks()}</span>
                </Show>
                <Show when={s === "moderation"}>
                  <ReportsBadge />
                </Show>
              </button>
            )}
          </For>
        </nav>
      </header>
      <div class="prj-view-body" classList={{ "prj-view-fill": subview() === "architecture" }}>
        <Switch>
          <Match when={subview() === "projects"}>
            <MyProjects />
          </Match>
          <Match when={subview() === "architecture"}>
            <ArchitectureView />
          </Match>
          <Match when={subview() === "discussion"}>
            <DiscussionView full />
          </Match>
          <Match when={subview() === "tasks"}>
            <TasksView full />
          </Match>
          <Match when={subview() === "requests"}>
            <RequestsView full />
          </Match>
          <Match when={subview() === "wiki"}>
            <WikiList />
          </Match>
          <Match when={subview() === "members"}>
            <Members />
          </Match>
          <Match when={subview() === "activity"}>
            <Activity />
          </Match>
          <Match when={subview() === "moderation"}>
            <Moderation />
          </Match>
        </Switch>
      </div>
    </div>
  );
}
