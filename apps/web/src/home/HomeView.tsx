import { createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { contributions, type Slots } from "../host.ts";
import { t, uiLang, UI_LANGS } from "../i18n.ts";
import { openDocument, importDocument } from "../files.ts";
import { newAssembly, newPart } from "../workspace.ts";
import { lengthUnit, draftingStandard } from "../units.ts";
import { profileReady, setUserName, userName } from "../profile.ts";
import { openUserSettings } from "../components/UserDialog.tsx";
import { ExampleCards } from "../components/ExampleCards.tsx";
import { CommunityModels } from "./CommunityModels.tsx";
import { TipCard } from "../components/TipsPane.tsx";
import { RecentList, RecentModeSwitch } from "../docfiles/RecentList.tsx";
import { TemplateList } from "./TemplateList.tsx";
import { recentFiles } from "../docfiles/recent.ts";
import { startFirstPartTour } from "../tour/FirstPartTour.tsx";
import { readOnly } from "../edition.ts";
import { hideHome, homeActive, homeEvent, LATE_OPENING, markAnswered, opening, postpone, postponedNow } from "./home.ts";

const svg = (body: string) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
  part: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'),
  assembly: svg('<rect x="3" y="11" width="8" height="8" rx="1"/><rect x="13" y="5" width="8" height="8" rx="1"/><path d="M11 15h4v-2"/>'),
  open: svg('<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>'),
  import: svg('<path d="M12 3v12M7 10l5 5 5-5M4 19h16"/>'),
  code: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>',
};

/** Public repository of the open-source core. */
const CORE_REPO = "https://github.com/solidus-cad/solidus-core";

const [osOpen, setOsOpen] = createSignal(false);
export const openOpenSourceInfo = () => setOsOpen(true);

/** Built-in question: the user's name (title blocks, revisions, comments), from the second opening. */
const [profileLoaded, setProfileLoaded] = createSignal(false);
void profileReady.then(() => setProfileLoaded(true));
function NameQuestion(props: { done: () => void }) {
  const [value, setValue] = createSignal("");
  const submit = (e: Event) => {
    e.preventDefault();
    if (!value().trim()) return;
    void setUserName(value());
    props.done();
  };
  return (
    <form class="home-q-form" onSubmit={submit}>
      <input value={value()} onInput={(e) => setValue(e.currentTarget.value)} placeholder={t("user.placeholder")} autocomplete="name" aria-label={t("user.name")} />
      <button class="btn primary" type="submit" disabled={!value().trim()}>
        {t("home.ok")}
      </button>
    </form>
  );
}
const BUILTIN_QUESTIONS: Slots["homeQuestions"][] = [
  { id: "name", from: 2, order: 0, pending: () => profileLoaded() && !userName(), title: () => t("home.q.name"), text: () => t("home.q.nameText"), component: NameQuestion },
];

/** First question still pending for this opening (none from the sixth). */
const question = createMemo(() =>
  opening >= LATE_OPENING
    ? undefined
    : [...BUILTIN_QUESTIONS, ...contributions("homeQuestions")]
        .filter((q) => opening >= q.from && !postponedNow(q.id) && q.pending())
        .sort((a, b) => a.from - b.from || (a.order ?? 100) - (b.order ?? 100))[0],
);

function Tile(props: { icon: string; label: string; sub: string; run: () => void; disabled?: boolean; halo?: boolean }) {
  return (
    <button class="home-tile" classList={{ "home-halo": props.halo && !props.disabled }} disabled={props.disabled} onClick={() => props.run()}>
      <span class="home-tile-icon" innerHTML={props.icon} />
      <strong>{props.label}</strong>
      <small>{props.sub}</small>
    </button>
  );
}

function OpenSourceDialog() {
  return (
    <Show when={osOpen()}>
      <div class="dialog-backdrop" onClick={() => setOsOpen(false)}>
        <div
          class="dialog home-os-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="home-os-title"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.key === "Escape" && setOsOpen(false)}
          tabIndex={-1}
          ref={(el) => queueMicrotask(() => el.focus())}
        >
          <h2 id="home-os-title">{t("home.os.title")}</h2>
          <p>{t("home.os.intro")}</p>
          <ul>
            <li>
              <strong>{t("home.os.noLock")}</strong> {t("home.os.noLockText")}
            </li>
            <li>{t("home.os.code")}</li>
            <li>{t("home.os.funding")}</li>
          </ul>
          <div class="dialog-actions">
            <a class="btn" href={CORE_REPO} target="_blank" rel="noopener noreferrer">
              {t("home.os.github")} ↗
            </a>
            <button class="btn primary" onClick={() => setOsOpen(false)}>
              {t("home.os.ok")}
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}

/** Home tab: new documents, recent files, examples, then account, open source and first steps in the side column. */
export function HomeView() {
  const late = opening >= LATE_OPENING;
  /** First opening: a halo on "New part" and on the first example, the two ways to start. */
  const first = opening === 1;
  const cards = () =>
    contributions("homeCards")
      .filter((c) => c.id !== question()?.hidesCard)
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  const prefs = () => `${UI_LANGS.find((l) => l.id === uiLang())?.name ?? uiLang()} · ${lengthUnit()} · ${draftingStandard()}`;
  return (
    <>
      <Show when={homeActive()}>
        <section class="home-view" aria-label={t("home.title")}>
          <div class="home-main">
            <div class="home-tiles">
              <Tile icon={ICONS.part} label={t("ws.newPart")} sub={t("home.newPartSub")} run={() => (homeEvent("newPart"), newPart())} disabled={readOnly()} halo={first} />
              <Tile icon={ICONS.assembly} label={t("ws.newAssembly")} sub={t("home.newAsmSub")} run={() => (homeEvent("newAssembly"), newAssembly())} disabled={readOnly()} />
              <Tile icon={ICONS.open} label={t("cmd.open")} sub={t("home.openSub")} run={() => (homeEvent("open"), void openDocument())} />
              <Tile icon={ICONS.import} label={t("cmd.import")} sub={t("home.importSub")} run={() => (homeEvent("import"), void importDocument())} />
            </div>
            {/* Sections of the modules (community projects…): high on the page, right under the tiles. */}
            <For each={contributions("homeSections").slice().sort((a, b) => (a.order ?? 100) - (b.order ?? 100))}>{(c) => <Dynamic component={c.component} />}</For>
            <TemplateList />
            <Show when={recentFiles().length}>
              <div class="home-section-head">
                <h3>{t("home.recent")}</h3>
                <RecentModeSwitch />
              </div>
              <RecentList onOpen={() => (homeEvent("recent"), hideHome())} />
            </Show>
            <details class="home-examples" open={recentFiles().length < 5}>
              <summary>{t("ex.title")}</summary>
              <ExampleCards onOpened={() => (homeEvent("example"), hideHome())} haloFirst={first} rotate={3} />
            </details>
            <CommunityModels onOpened={() => (homeEvent("example"), hideHome())} />
          </div>
          <aside class="home-side">
            <Show
              when={!late}
              fallback={
                <div class="home-card home-tip">
                  <TipCard />
                </div>
              }
            >
              <Show when={question()}>
                {(q) => (
                  <div class="home-card home-question">
                    <strong>{q().title()}</strong>
                    <small>{q().text()}</small>
                    <Dynamic component={q().component} done={() => markAnswered(q().id)} />
                    <button class="link-btn home-later" onClick={() => postpone(q().id)}>
                      {t("home.later")}
                    </button>
                  </div>
                )}
              </Show>
              <For each={cards()}>{(c) => <Dynamic component={c.component} />}</For>
            </Show>
            <div class="home-card">
              <button class="home-os-chip" onClick={openOpenSourceInfo}>
                <span innerHTML={ICONS.code} />
                {t("home.os.chip")}
              </button>
              <p>{t("home.os.short")}</p>
              <button class="link-btn" onClick={openOpenSourceInfo}>
                {t("home.os.why")} →
              </button>
            </div>
            <Show when={opening === 1 && !readOnly()}>
              <div class="home-card">
                <strong>{t("home.tour")}</strong>
                <p>{t("home.tourText")}</p>
                <button class="link-btn" onClick={() => (homeEvent("tour"), startFirstPartTour())}>
                  ▶ {t("home.tourStart")}
                </button>
              </div>
            </Show>
            <p class="home-prefs">
              {prefs()}{" "}
              <button class="link-btn" onClick={openUserSettings}>
                {t("home.prefsEdit")}
              </button>
            </p>
          </aside>
        </section>
      </Show>
      <OpenSourceDialog />
    </>
  );
}
