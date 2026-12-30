import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { showRightTab } from "@app/host.ts";
import { hideHome, showHome } from "@app/home/home.ts";
import { COMMUNITY_SECTION_ID } from "./ids.ts";
import { canDecide, createProject, project, projectApi } from "./store.ts";
import { tt, type ProjectKey } from "./texts.ts";
import { mayOffer, placeBubble, type Box } from "./tour-layout.ts";

/**
 * Guided tour « Working together » (Help › Guided tours, button of the Project tab, link of the community projects):
 * eleven bubbles that point at the real elements (Home tab cards, « Propose a change » banner, sections of the Project
 * tab…). It changes nothing by itself: a step whose element is not on screen shows its text in the middle, with
 * « Show me » that opens the place where it lives. Offered once, never to automated browsers unless asked
 * (`cad.tour.test`), at the first opening of the Project tab and at the first Join.
 */

/** Set once the tour has been offered, started or closed: no more automatic offer. */
export const PROJECT_TOUR_SEEN = "cad.tour.project";
/** Under automation the tour is offered only when a test sets this key to "1" (same rule as the Home tab). */
export const PROJECT_TOUR_TEST = "cad.tour.test";

const PROJECT_TAB = "right.project";

type StepId = "what" | "join" | "official" | "propose" | "send" | "vote" | "tasks" | "discuss" | "wiki" | "invite" | "help";

interface Step {
  id: StepId;
  /** Elements pointed at, the first one on screen wins; none: text in the middle. */
  targets: string[];
  /** « Show me »: opens the place of the element. */
  show?: () => void;
}

const openPane = (): void => {
  hideHome();
  showRightTab(PROJECT_TAB);
};
/** Home tab, community projects in view (no server configured: the Project tab, where a project is created). */
const showCommunity = (): void => {
  if (!projectApi().url) return openPane();
  showHome();
  requestAnimationFrame(() => document.getElementById(COMMUNITY_SECTION_ID)?.scrollIntoView({ block: "center", behavior: "smooth" }));
};
/** Opens a section (details) of the Project tab. */
const openSection = (testId: string) => () => {
  openPane();
  setTimeout(() => {
    const d = document.querySelector<HTMLDetailsElement>(`details[data-testid="${testId}"]`);
    if (d) d.open = true;
  }, 50);
};

export const STEPS: Step[] = [
  { id: "what", targets: [] },
  { id: "join", targets: [`#${COMMUNITY_SECTION_ID} [data-testid="prj-community-join"]`, `#${COMMUNITY_SECTION_ID} [data-testid="prj-community-open"]`, `#${COMMUNITY_SECTION_ID}`, '[data-testid="prj-new"]'], show: showCommunity },
  { id: "official", targets: ['[data-testid="prj-edit-banner"]', '[data-testid="prj-branch"]'], show: openPane },
  { id: "propose", targets: ['[data-testid="prj-edit-propose"]', '[data-testid="prj-propose-edit"]'], show: openPane },
  { id: "send", targets: ['[data-testid="prj-edit-send"]', '[data-testid="prj-send-open"]'], show: openPane },
  { id: "vote", targets: ['[data-testid="prj-requests"] > summary', '[data-testid="prj-rule-select"]'], show: openSection("prj-requests") },
  { id: "tasks", targets: ['[data-testid="prj-tasks"] > summary'], show: openSection("prj-tasks") },
  { id: "discuss", targets: ['[data-testid="prj-discussion"] > summary'], show: openSection("prj-discussion") },
  { id: "wiki", targets: ['[data-testid="prj-wiki-open"]', '[data-testid="prj-active-wiki"]', '[data-testid="prj-doc-wiki"]'], show: openPane },
  { id: "invite", targets: ['[data-testid="prj-invite-top"]', '[data-testid="prj-members"]'], show: openPane },
  { id: "help", targets: ['[data-menu="menu.help"]'] },
];

type Stage = "intro" | "run" | "done";
const [stage, setStage] = createSignal<Stage | null>(null);
const [index, setIndex] = createSignal(0);

const store = (): Storage | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};
function markSeen(): void {
  try {
    localStorage.setItem(PROJECT_TOUR_SEEN, "1");
  } catch {
    /* storage unavailable: the offer may come back next time */
  }
}

/** Starts the tour at its first step (menu, button of the Project tab, Home tab link). */
export function startProjectTour(): void {
  markSeen();
  setIndex(0);
  setStage("run");
}

/** Offers the tour once (« Later » / « Start »), unless it was already offered or another tour is on screen. */
export function offerProjectTour(): void {
  if (stage() || !mayOffer(store(), !!navigator.webdriver, PROJECT_TOUR_SEEN, PROJECT_TOUR_TEST)) return;
  if (document.querySelector(".tour-bubble")) return;
  markSeen();
  setStage("intro");
}

function quit(): void {
  markSeen();
  setStage(null);
}

const boxOf = (el: Element | null): Box | null => {
  const r = el?.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return null;
  // Outside the window (scrolled away, hidden panel): not on screen.
  if (r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};
const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

const BUBBLE_W = 340;

export function ProjectTour() {
  const step = () => STEPS[index()];
  const [target, setTarget] = createSignal<Box | null>(null);
  const [area, setArea] = createSignal<Box | null>(null);
  const [height, setHeight] = createSignal(180);
  let bubble: HTMLDivElement | undefined;

  // Target found again on each frame (panels opening, Home tab, layout): the bubble follows.
  createEffect(
    on(
      () => !!stage(),
      (shown) => {
        if (!shown) return;
        let raf = 0;
        // Step whose target was brought to the middle of its scrolling panel (once per step: the user may scroll after).
        let centred = -1;
        const tick = () => {
          let tb: Box | null = null;
          if (stage() === "run") {
            for (const sel of step().targets) {
              const el = document.querySelector(sel);
              const r = el?.getBoundingClientRect();
              if (!el || !r || r.width <= 0 || r.height <= 0) continue;
              // Cut by the edge of the window or of its panel: scrolled to the middle, once.
              const cut = r.top < 40 || r.bottom > window.innerHeight - 60;
              if (cut && centred !== index()) {
                centred = index();
                el.scrollIntoView({ block: "center" });
              }
              tb = boxOf(el);
              if (tb) break;
            }
          }
          const ab = boxOf(document.querySelector(".workspace > .center")) ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
          if (!same(tb, target())) setTarget(tb);
          if (!same(ab, area())) setArea(ab);
          const h = bubble?.getBoundingClientRect().height ?? 0;
          if (h > 0 && Math.abs(h - height()) > 1) setHeight(h);
          raf = requestAnimationFrame(tick);
        };
        tick();
        onCleanup(() => cancelAnimationFrame(raf));
      },
    ),
  );

  const pos = () => {
    const vw = window.innerWidth;
    const w = Math.min(BUBBLE_W, vw - 16);
    const p = placeBubble(stage() === "run" ? target() : null, area() ?? { left: 0, top: 0, width: vw, height: window.innerHeight }, vw, window.innerHeight, w, height());
    return { left: `${p.left}px`, top: `${p.top}px`, width: `${w}px` };
  };
  // Step 9 for a contributor: only the owner and the admins invite (no « Invite » button to point at).
  const key = (k: string) => tt((step().id === "invite" && k === "text" && project() && !canDecide() ? "tour.invite.textMember" : `tour.${step().id}.${k}`) as ProjectKey);
  const last = () => index() === STEPS.length - 1;

  const joinOfficial = () => {
    quit();
    showCommunity();
  };
  const createMine = () => {
    quit();
    openPane();
    void createProject("");
  };

  return (
    <Show when={stage()}>
      <div class="tour-layer prj-tour" aria-live="polite">
        <Show when={stage() === "run" && target()}>
          {(b) => <div class="tour-spot" style={{ left: `${b().left - 4}px`, top: `${b().top - 4}px`, width: `${b().width + 8}px`, height: `${b().height + 8}px` }} />}
        </Show>
        <div ref={bubble} class="tour-bubble" role="dialog" aria-label={tt("tour.menu")} data-testid="prj-tour" data-step={stage() === "run" ? step().id : stage()!} style={pos()}>
          <Show when={stage() === "intro"}>
            <strong class="tour-title">{tt("tour.intro.title")}</strong>
            <p>{tt("tour.intro.text")}</p>
            <div class="tour-actions">
              <button class="btn" onClick={quit}>
                {tt("tour.later")}
              </button>
              <button class="btn primary" onClick={startProjectTour}>
                {tt("tour.start")}
              </button>
            </div>
          </Show>
          <Show when={stage() === "run"}>
            <span class="tour-count">{tt("tour.count").replace("{n}", String(index() + 1)).replace("{total}", String(STEPS.length))}</span>
            <strong class="tour-title">{key("title")}</strong>
            <p>{key("text")}</p>
            <div class="tour-actions prj-tour-actions">
              <button class="link-btn prj-tour-quit" onClick={quit}>
                {tt("tour.quit")}
              </button>
              <Show when={step().show && !target()}>
                <button class="btn" data-testid="prj-tour-show" onClick={() => step().show!()}>
                  {tt("tour.show")}
                </button>
              </Show>
              <Show when={index() > 0}>
                <button class="btn" data-testid="prj-tour-back" onClick={() => setIndex(index() - 1)}>
                  {tt("tour.back")}
                </button>
              </Show>
              <button class="btn primary" data-testid="prj-tour-next" onClick={() => (last() ? setStage("done") : setIndex(index() + 1))}>
                {tt("tour.next")}
              </button>
            </div>
          </Show>
          <Show when={stage() === "done"}>
            <strong class="tour-title">{tt("tour.done.title")}</strong>
            <p>{tt("tour.done.text")}</p>
            <div class="prj-tour-next">
              <button class="btn primary" data-testid="prj-tour-join" onClick={joinOfficial}>
                {tt("tour.done.join")}
              </button>
              <button class="btn" data-testid="prj-tour-create" onClick={createMine}>
                {tt("tour.done.create")}
              </button>
            </div>
            <div class="tour-actions">
              <button class="btn" onClick={quit}>
                {tt("tour.close")}
              </button>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  );
}
