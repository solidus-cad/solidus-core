import { createResource, createSignal, For, Show } from "solid-js";
import { canSignIn, requestSignIn } from "@app/host.ts";
import { uiLang } from "@app/i18n.ts";
import { hideHome, homeEvent } from "@app/home/home.ts";
import { spotlightPropose } from "./EditFlow.tsx";
import { showPublicProjects } from "./ProjectPane.tsx";
import { listCommunity, type CommunityProject } from "./server-backend.ts";
import { busy, listProjectsOnline, openMainDocument, openOnline, projectApi, signedIn } from "./store.ts";
import { tt } from "./texts.ts";
import { noteOfficial } from "./official-grant.ts";
import { offerProjectTour, startProjectTour } from "./ProjectTour.tsx";

import { COMMUNITY_SECTION_ID } from "./ids.ts";
export { COMMUNITY_SECTION_ID };

/** Folder with a branch, for a card without picture. */
const PLACEHOLDER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9a1.5 1.5 0 0 0-1.5-1.5h-8L9.5 5H4.5A1.5 1.5 0 0 0 3 6.5z"/><circle cx="9" cy="11.5" r="1.2"/><circle cx="9" cy="16.5" r="1.2"/><circle cx="15" cy="12.5" r="1.2"/><path d="M9 12.7v2.6M15 13.7c0 1.6-1.2 2.3-4.6 2.7"/></svg>';

/**
 * Home tab, right under the tiles: official community projects (badge of the team), with their progress, their
 * participants and what waits for a decision. Join opens the project in the default folder and its main document,
 * then shows « Propose a change »; Make my copy forks it; See opens it to read. Without account: one sign-in button.
 * A server out of reach hides nothing else of the Home tab: one short line instead of the cards.
 */
/** Cards shown before « See the n others » (two rows on a usual screen). */
const FIRST_CARDS = 8;

/** `inView`: inside the Project tab (« My projects »), without the Home tab's anchor. */
export function CommunityProjects(props: { inView?: boolean } = {}) {
  const available = () => !!projectApi().url;
  // Official ones; none yet: the public ones (the list is never empty because of a filter).
  const [cards] = createResource(
    () => (available() ? uiLang() : null),
    async (lang) => {
      try {
        const official = await listCommunity(projectApi(), { official: true, lang });
        const list = official.length ? official : (await listCommunity(projectApi(), { lang })).slice(0, 6);
        // The server's word on each card: the fork button says what the copy leaves behind.
        for (const p of list) noteOfficial(p.id, p.official);
        return list;
      } catch (e) {
        console.warn("community projects:", e);
        return null;
      }
    },
  );
  // Projects the account already belongs to: « Open » instead of « Join ».
  const [mine] = createResource(
    () => (signedIn() ? cards() : null),
    () => listProjectsOnline("mine").then((l) => new Set(l.map((p) => p.id))).catch(() => new Set<string>()),
  );
  const [working, setWorking] = createSignal<string | null>(null);
  // Medium-sized section high on the Home tab: the first cards (official ones first), the others on request.
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? (cards() ?? []) : (cards() ?? []).slice(0, FIRST_CARDS));
  const hidden = () => Math.max(0, (cards()?.length ?? 0) - FIRST_CARDS);
  const act = async (p: CommunityProject, mode: "open" | "join" | "fork") => {
    setWorking(p.id);
    try {
      homeEvent("example");
      const ok = await openOnline(p.id, mode, { name: p.name });
      if (!ok) return;
      hideHome();
      if (mode === "open") await openMainDocument();
      if (mode === "join") {
        spotlightPropose();
        // First Join: the guided tour is offered once.
        setTimeout(offerProjectTour, 800);
      }
    } finally {
      setWorking(null);
    }
  };
  return (
    <Show when={available()}>
      <details class="home-examples home-community prj-community" id={props.inView ? undefined : COMMUNITY_SECTION_ID} data-testid="prj-community" open>
        <summary>{tt("community.title")}</summary>
        <div class="community-bar">
          <span class="prj-hint">{tt("community.intro")}</span>
          <button class="link-btn" data-testid="prj-community-tour" title={tt("tour.buttonTitle")} onClick={startProjectTour}>
            {tt("tour.button")}
          </button>
          <button class="btn" data-testid="prj-community-all" onClick={showPublicProjects}>
            {tt("community.all")}
          </button>
        </div>
        <Show when={!signedIn()}>
          <div class="prj-community-signin" data-testid="prj-community-signin">
            <span>{tt("community.signInText")}</span>
            <Show when={canSignIn()}>
              <button class="btn primary" onClick={() => requestSignIn()}>
                {tt("community.signIn")}
              </button>
            </Show>
          </div>
        </Show>
        <Show when={cards() !== null} fallback={<p class="community-empty" data-testid="prj-community-offline">{tt("community.offline")}</p>}>
          <div class="prj-community-cards">
            <For each={shown()} fallback={<p class="community-empty">{cards.loading ? "…" : tt("community.empty")}</p>}>
              {(p) => {
                const member = () => mine()?.has(p.id) ?? false;
                const disabled = () => busy() || working() !== null;
                return (
                  <article class="prj-community-card" data-project={p.id} aria-busy={working() === p.id}>
                    <Show when={p.thumbnail} fallback={<div class="prj-community-pic placeholder" innerHTML={PLACEHOLDER} />}>
                      <img class="prj-community-pic" src={p.thumbnail!} alt="" loading="lazy" width="480" height="360" />
                    </Show>
                    <div class="prj-community-body">
                      <strong>
                        {p.name}
                        <Show when={p.official}>
                          {" "}
                          <b class="community-badge" data-testid="prj-community-official">
                            {tt("community.official")}
                          </b>
                        </Show>
                      </strong>
                      <Show when={p.official}>
                        <p class="prj-community-tools" data-testid="prj-community-tools" title={tt("grant.cardTitle")}>
                          {tt("grant.card")}
                        </p>
                      </Show>
                      <Show when={p.description}>
                        <p class="prj-community-desc" title={p.description}>
                          {p.description}
                        </p>
                      </Show>
                      <div class="prj-community-progress" title={tt("community.progressTitle")}>
                        <span style={{ width: `${Math.max(0, Math.min(100, p.progress))}%` }} />
                      </div>
                      <ul class="prj-community-stats">
                        <For
                          each={tt("community.stats")
                            .replace("{progress}", String(p.progress))
                            .replace("{members}", String(p.members))
                            .replace("{requests}", String(p.openRequests))
                            .replace("{tasks}", String(p.openTasks))
                            .split(" · ")}
                        >
                          {(part) => <li>{part}</li>}
                        </For>
                      </ul>
                      <Show when={signedIn()}>
                        <div class="prj-actions">
                          <Show
                            when={member()}
                            fallback={
                              <button class="btn primary" data-testid="prj-community-join" disabled={disabled()} title={tt("community.joinTitle")} onClick={() => void act(p, "join")}>
                                {working() === p.id ? tt("community.opening") : tt("community.join")}
                              </button>
                            }
                          >
                            <button class="btn primary" data-testid="prj-community-open" disabled={disabled()} onClick={() => void act(p, "open")}>
                              {working() === p.id ? tt("community.opening") : tt("community.open")}
                            </button>
                          </Show>
                          <Show when={!member()}>
                            <button class="btn" data-testid="prj-community-see" disabled={disabled()} title={tt("community.seeTitle")} onClick={() => void act(p, "open")}>
                              {tt("community.see")}
                            </button>
                          </Show>
                          <button class="btn" data-testid="prj-community-fork" disabled={disabled()} title={p.official ? `${tt("community.forkTitle")}\n\n${tt("grant.forkNotice")}` : tt("community.forkTitle")} onClick={() => void act(p, "fork")}>
                            {tt("community.fork")}
                          </button>
                        </div>
                      </Show>
                    </div>
                  </article>
                );
              }}
            </For>
          </div>
          <Show when={hidden() > 0}>
            <button class="link-btn prj-community-more" data-testid="prj-community-more" onClick={() => setAll(!all())}>
              {all() ? tt("community.less") : tt("community.more").replace("{n}", String(hidden()))}
            </button>
          </Show>
        </Show>
      </details>
    </Show>
  );
}
