import { Show } from "solid-js";
import { openExternal } from "@app/desktop.ts";
import { showRightTab, type RibbonGroupSpec } from "@app/host.ts";
import { RibbonEditable } from "@app/components/RibbonEditable.tsx";
import { activeKind } from "@app/workspace.ts";
import { MAIN } from "../engine/index.ts";
import { busy, canPublishMain, createProject, editedDoc, isOnline, linkOf, myCopy, openProject, project, proposeEdit, refresh } from "./store.ts";
import { startProjectTour } from "./ProjectTour.tsx";
import { closeProjectView, openProjectView, projectDiscordUrl } from "./view-state.ts";
import { setWhoShown } from "./who-store.ts";
import { tt, type ProjectKey } from "./texts.ts";

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  new: svg('<path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9a1.5 1.5 0 0 0-1.5-1.5h-8L9.5 5H4.5A1.5 1.5 0 0 0 3 6.5z"/><path d="M12 10.5v6M9 13.5h6"/>'),
  open: svg('<path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h13l3.5-8H8l-3.5 8"/><path d="M3 7.5V6.5A1.5 1.5 0 0 1 4.5 5h5l2 2.5h6A1.5 1.5 0 0 1 19 9v2.5"/>'),
  sync: svg('<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M20 20v-4h-4"/>'),
  propose: svg('<path d="M14.5 4.5l5 5L9 20H4v-5z"/><path d="M12.5 6.5l5 5"/><path d="M3 4h6"/>'),
  invite: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.3-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M19 8v6M16 11h6"/>'),
  who: svg('<circle cx="8" cy="8" r="3"/><path d="M2.5 19c.6-3.3 2.7-5 5.5-5s4.9 1.7 5.5 5"/><path d="M14 6.5 18 4.5l4 2v4.5l-4 2-4-2z"/>'),
  tour: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7"/><circle cx="12" cy="17" r=".6"/>'),
  discord: svg('<path d="M8.5 7.5C7 7.8 5.6 8.3 4.5 9 3 11.5 2.5 14 2.8 16.5c1.3 1 2.7 1.6 4.2 2l.9-1.6"/><path d="M15.5 7.5c1.5.3 2.9.8 4 1.5 1.5 2.5 2 5 1.7 7.5-1.3 1-2.7 1.6-4.2 2l-.9-1.6"/><path d="M7 16c3.2 1.4 6.8 1.4 10 0M8.5 7.5 9 6.3a10 10 0 0 1 6 0l.5 1.2"/><circle cx="9.3" cy="12.5" r="1.1"/><circle cx="14.7" cy="12.5" r="1.1"/>'),
};

interface Btn {
  id: string;
  label: ProjectKey;
  title?: ProjectKey;
  icon: string;
  enabled?: () => boolean;
  run: () => void;
}

/** Document of the project shown in the work area, on its main branch: a change can be proposed for it. */
const proposable = (): boolean => {
  const l = linkOf(editedDoc());
  return !!l && !l.snapshot && (l.branch ?? MAIN) === MAIN;
};

/** « Propose a change »: the guided path for a contributor; a manager publishes from the Project panel. */
function propose(): void {
  const id = editedDoc();
  const l = linkOf(id);
  if (l && !canPublishMain() && myCopy(l.doc.id)?.status !== "proposed") void proposeEdit(id);
  else showRightTab("right.project");
}

const GROUPS: { id: string; label: ProjectKey; buttons: Btn[] }[] = [
  {
    id: "project",
    label: "ribbon.g.project",
    buttons: [
      { id: "new", label: "ribbon.new", icon: ICONS.new, run: () => void createProject("") },
      { id: "open", label: "ribbon.open", icon: ICONS.open, run: () => void openProject() },
      { id: "sync", label: "ribbon.sync", title: "ribbon.syncTitle", icon: ICONS.sync, enabled: () => !!project(), run: () => void refresh() },
    ],
  },
  {
    id: "work",
    label: "ribbon.g.work",
    buttons: [
      { id: "propose", label: "ribbon.propose", title: "ribbon.proposeTitle", icon: ICONS.propose, enabled: proposable, run: propose },
      { id: "invite", label: "ribbon.invite", icon: ICONS.invite, enabled: () => !!project(), run: () => openProjectView("members") },
      // The assembly shown again, tinted by person (« who works on what »); without an assembly open: the Members view.
      {
        id: "who",
        label: "ribbon.who",
        title: "who.toggleTitle",
        icon: ICONS.who,
        enabled: () => !!project(),
        run: () => {
          if (activeKind() !== "assembly") return openProjectView("members");
          setWhoShown(true);
          closeProjectView();
        },
      },
    ],
  },
  {
    id: "community",
    label: "ribbon.g.community",
    buttons: [
      { id: "tour", label: "ribbon.tour", icon: ICONS.tour, run: startProjectTour },
      { id: "discord", label: "ribbon.discord", title: "ribbon.discordTitle", icon: ICONS.discord, run: () => openExternal(projectDiscordUrl()) },
    ],
  },
];

/**
 * Groups of the Project ribbon for the shared editable ribbon (user layout "project"); stable ids `project.<id>`,
 * `data-prj-cmd` kept on the buttons (tests, tour).
 */
const SPECS: RibbonGroupSpec[] = GROUPS.map((g) => ({
  id: g.id,
  label: () => tt(g.label),
  items: g.buttons.map((b) => ({
    id: `project.${b.id}`,
    label: () => tt(b.label),
    icon: b.icon,
    run: b.run,
    disabled: () => busy() || !(b.enabled?.() ?? true),
    title: () => (b.title ? tt(b.title) : tt(b.label)),
    attrs: { "data-prj-cmd": b.id },
  })),
}));

/** Name of the open project, after the groups. */
function ProjectName() {
  return (
    <Show when={project()}>
      <div class="prj-ribbon-name" title={project()!.name}>
        <strong>{project()!.name}</strong>
        <span class="prj-hint">{isOnline() ? tt("online.badge") : tt("local")}</span>
      </div>
    </Show>
  );
}

/** Ribbon body of the Project tab. */
export function ProjectRibbon() {
  return <RibbonEditable bench="project" groups={SPECS} bodyClass="prj-ribbon" bodyAttrs={{ "data-testid": "prj-ribbon" }} after={ProjectName} />;
}
