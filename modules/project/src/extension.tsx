import { defineExtension } from "@solidus-cad/sdk";
import { insertMenuCommand } from "@app/commands.ts";
import { contribute, onDocMoved, registerModuleAction, registerOverlay, registerProjectRoot, registerStartup } from "@app/host.ts";
import { tabRegistry } from "@app/plugins/tabs.ts";
import { keywordList, tourRegistry } from "@app/plugins/tours.ts";
import { viewerMode } from "@app/viewer/mode.ts";
import { showHome } from "@app/home/home.ts";
import { projectAiTools } from "./ai-tools.ts";
import { MAIN } from "./engine/index.ts";
import { OccurrenceBadge, OfficialGrantBadge, ReservationBanner, TabBadge } from "./ui/Badges.tsx";
import { installOfficialGrant } from "./ui/official-grant.ts";
import { installLinkGuard } from "./ui/link-guard.ts";
import { MergeReport } from "./ui/MergeReport.tsx";
import { ProposalMergeDialog } from "./ui/ProposalMerge.tsx";
import { EditBanner } from "./ui/EditFlow.tsx";
import { COMMUNITY_SECTION_ID, CommunityProjects } from "./ui/CommunityProjects.tsx";
import { ProjectPane } from "./ui/ProjectPane.tsx";
import { ProjectTour, startProjectTour } from "./ui/ProjectTour.tsx";
import { backend, createProject, followMovedFile, followOccurrence, freezeOccurrence, installLock, invitations, occurrenceOf, officialGrantState, openProject, project, reconnect, replaceByFork, updateOccurrence, watchInvitations } from "./ui/store.ts";
import { tt } from "./ui/texts.ts";
import { WikiDialog } from "./ui/WikiDialog.tsx";
import { ProjectLinkDialog, resumeProjectLink, showProjectLink } from "./ui/ProjectLinkDialog.tsx";
import { WhoOverlay, WhoToggle } from "./ui/WhoView.tsx";
import { installWhoTint } from "./ui/who-store.ts";
import { openWiki } from "./ui/wiki.ts";
import { GraphDialog } from "./ui/GraphDialog.tsx";
import { GitDialog } from "./ui/GitDialog.tsx";
import { BanDialog, ReportDialog } from "./ui/ModerationView.tsx";
import { ProjectRibbon } from "./ui/ProjectRibbon.tsx";
import { ProjectView } from "./ui/ProjectView.tsx";
import { closeProjectView, installProjectView, openProjectView, PROJECT_TAB, projectTabShown, projectViewOpen } from "./ui/view-state.ts";
import { ViewerProjects } from "./ui/ViewerProjects.tsx";
import "./ui/project.css";

/** Folder with a branch. */
const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9a1.5 1.5 0 0 0-1.5-1.5h-8L9.5 5H4.5A1.5 1.5 0 0 0 3 6.5z"/><circle cx="9" cy="11.5" r="1.2"/><circle cx="9" cy="16.5" r="1.2"/><circle cx="15" cy="12.5" r="1.2"/><path d="M9 12.7v2.6M15 13.7c0 1.6-1.2 2.3-4.6 2.7"/></svg>';

/**
 * Project (free, open): versioned project of documents, local folder first. Published versions with parents, branches
 * and personal forks, reservations that never block ("I'm taking care of this part") and fall asleep without a new
 * version, occurrences that follow the main branch or are frozen on a version. Right band tab, File › New / Open
 * project, tree and tab indicators, AI tools project_*. Official projects of the team: Premium tools offered in them.
 */
export default defineExtension({
  id: "pro.solidus.project",
  activate() {
    // Project tab at the far left of the ribbon (before Design), as soon as the user has a project: its central view
    // (My projects, Architecture, Discussion, Tasks…) replaces the 3D view; the right panel stays, as a summary.
    tabRegistry.add({
      id: PROJECT_TAB,
      label: () => tt("title"),
      order: -1,
      visible: projectTabShown,
      active: projectViewOpen,
      open: () => openProjectView(),
      body: () => <ProjectRibbon />,
      owns: projectViewOpen,
      priority: 100,
      overlay: true,
    });
    registerOverlay({ id: "project.view", isOn: projectViewOpen, close: closeProjectView });
    contribute("centerViews", { id: "project.view", when: projectViewOpen, component: ProjectView, priority: 100 });
    contribute("classes", { id: "project.view", target: "app", name: "project-view", when: projectViewOpen });
    installProjectView();
    // Dialogs of the project, mounted once (Project panel and Project tab open them).
    for (const [id, component] of [["graph", GraphDialog], ["git", GitDialog], ["report", ReportDialog], ["ban", BanDialog]] as const) contribute("dialogs", { id: `project.${id}`, component });
    contribute("rightTabs", { id: "right.project", order: 55, icon: ICON, label: () => tt("title"), legend: () => tt("legend"), width: "380px", component: ProjectPane, badge: () => invitations().length || null });
    // Viewer mode (phone, viewer.cadycam.com): the account's and the public projects, documents opened read-only.
    contribute("viewerTabs", {
      id: "projects",
      order: 60,
      icon: '<path d="M3 7h7l2 2h9v10H3z"/><path d="M3 7V5h6l2 2"/>',
      label: () => tt("viewer.tab"),
      when: () => true,
      component: ViewerProjects,
    });
    contribute("appBanners", { id: "project.banner", component: ReservationBanner });
    // « Propose a change » / « Send my change » at the top of an open document of the project (simple path).
    contribute("appBanners", { id: "project.edit", component: EditBanner });
    // Always mounted (a server pull may run with the Project tab closed): shown when a merge left documents in error.
    contribute("appBanners", { id: "project.mergeReport", component: MergeReport });
    contribute("appBanners", { id: "project.proposalMerge", component: ProposalMergeDialog });
    contribute("componentBadges", { id: "project.occurrence", component: OccurrenceBadge });
    // « Who works on what » in the 3D view of an assembly: toggle (tint by person + legend), label of the hovered part.
    contribute("viewportTools", { id: "project.who", component: WhoToggle });
    contribute("viewportOverlays", { id: "project.who", component: WhoOverlay });
    installWhoTint();
    contribute("docTabBadges", { id: "project.tab", component: TabBadge });
    contribute("componentMenuItems", {
      id: "project.occurrence",
      items: (id) => {
        const o = occurrenceOf(id);
        if (!o) return [];
        const wiki = { label: tt("wiki.menu"), run: () => openWiki(o.link.doc.id) };
        // An occurrence of a branch working copy (not main) is neither followed nor frozen.
        if (o.link.branch !== null && o.link.branch !== MAIN) return [wiki];
        // A fork placed here only: the other assemblies keep the part.
        const fork = o.status.latest
          ? [
              { label: tt("menu.forkHere"), run: () => void replaceByFork(id) },
              { label: tt("menu.forkHereAll"), run: () => void replaceByFork(id, true) },
            ]
          : [];
        if (o.status.mode === "follow") return [wiki, ...(o.status.latest ? [{ label: tt("menu.freeze"), run: () => void freezeOccurrence(id) }, ...fork] : [])];
        return [
          wiki,
          ...(o.status.updateAvailable ? [{ label: tt("menu.update"), run: () => void updateOccurrence(id) }] : []),
          { label: tt("menu.follow"), run: () => void followOccurrence(id) },
          ...fork,
        ];
      },
    });
    insertMenuCommand("menu.file", "file.openOptions", { id: "file.newProject", label: () => tt("cmd.new"), run: () => void createProject("") });
    insertMenuCommand("menu.file", "file.openOptions", { id: "file.openProject", label: () => tt("cmd.open"), run: () => void openProject() });
    // Community projects (official first) on the Home tab, after the community models; File › Community projects.
    contribute("homeSections", { id: "project.community", order: 10, component: CommunityProjects });
    insertMenuCommand("menu.file", "file.openOptions", {
      id: "file.communityProjects",
      label: () => tt("cmd.community"),
      run: () => {
        showHome();
        requestAnimationFrame(() => document.getElementById(COMMUNITY_SECTION_ID)?.scrollIntoView({ block: "start", behavior: "smooth" }));
      },
    });
    // Guided tour « Working together »: Help › Guided tours, after the first part.
    contribute("dialogs", { id: "project.tour", component: ProjectTour });
    // Wiki of a part or an assembly: banner of the document, tree menu, Project panel, graph, [[part]] links.
    contribute("dialogs", { id: "project.wiki", component: WikiDialog });
    // « Open in cadycam » links (README badge, permalink): ?project= / ?repo= on the web, cadycam://project/… on the
    // desktop; the application hands them over with this action, the dialog asks before opening.
    contribute("dialogs", { id: "project.link", component: ProjectLinkDialog });
    registerModuleAction("project.openLink", (l) => void showProjectLink(l as string));
    if (!viewerMode()) resumeProjectLink();
    insertMenuCommand("menu.help", "help.tour", { id: "help.tourProject", label: () => tt("tour.menu"), menuLabel: () => tt("tour.menuShort"), run: startProjectTour });
    // Offered by the help screw (Pip) when a question names it.
    tourRegistry.add({ id: "project", title: () => tt("tour.menu"), short: () => tt("tour.menuShort"), keywords: () => keywordList(tt("tour.keywords")), available: () => !viewerMode(), run: startProjectTour });
    for (const tool of projectAiTools) contribute("aiTools", { id: tool.spec.name, spec: tool.spec, run: tool.run });
    installLock();
    installLinkGuard();
    // Paths given to the AI tools are relative to the project folder; a document moved by them moves in the project.
    registerProjectRoot(() => (project() ? (backend()?.root ?? "") : null));
    onDocMoved(followMovedFile);
    // Official projects of the team: every Premium tool offered for their documents (the server says which are).
    installOfficialGrant(officialGrantState);
    contribute("statusItems", { id: "project.officialGrant", order: -10, component: OfficialGrantBadge });
    // Last project opened again in the background (never a prompt at startup).
    registerStartup(() => {
      void reconnect();
      watchInvitations();
    });
  },
});
