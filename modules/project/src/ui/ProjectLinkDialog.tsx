import { createEffect, createSignal, on, Show } from "solid-js";
import { isDesktop } from "@app/desktop.ts";
import { canSignIn, requestSignIn } from "@app/host.ts";
import { desktopLink, parseLink, type ProjectLink } from "../engine/index.ts";
import { getOnline, type OnlineView } from "./server-backend.ts";
import { cloneRepo } from "./git-store.ts";
import { busy, openMainDocument, openOnline, openVersion, projectApi, signedIn } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * Link « Open in cadycam » (README badge, permalink): `?project=<id>` / `?repo=<https address>` on the web,
 * `cadycam://project/<id>` / `cadycam://repo?url=…` on the desktop, with `doc` + `v` for one version of one document.
 * Nothing happens without a click: the dialog names the project, then opens it (or joins it when it is public), or on
 * the web offers the desktop app too. A repository needs the desktop app (system git). The link waits across a sign-in
 * (sessionStorage), the web sign-in leaving the page.
 */

const PENDING = "cad.project.link";
const [link, setLink] = createSignal<ProjectLink | null>(null);
const [info, setInfo] = createSignal<OnlineView | null>(null);
const [error, setError] = createSignal("");

const remember = (l: ProjectLink | null) => {
  try {
    if (l) sessionStorage.setItem(PENDING, JSON.stringify(l));
    else sessionStorage.removeItem(PENDING);
  } catch {
    /* storage unavailable: the link is simply not kept across a sign-in */
  }
};

/** Shows the dialog for a link (object, address or cadycam:// link); false if the link is not one. */
export function showProjectLink(input: ProjectLink | string | URLSearchParams): boolean {
  const l = typeof input === "object" && !(input instanceof URLSearchParams) ? parseLink(new URLSearchParams(Object.entries(input).filter(([, v]) => v) as [string, string][])) : parseLink(input);
  if (!l) return false;
  setInfo(null);
  setError("");
  setLink(l);
  remember(l);
  return true;
}

/** A link left before a sign-in (the web page reloaded): shown again. */
export function resumeProjectLink(): void {
  try {
    const raw = sessionStorage.getItem(PENDING);
    if (raw) showProjectLink(JSON.parse(raw) as ProjectLink);
  } catch {
    remember(null);
  }
}

const close = () => {
  setLink(null);
  remember(null);
};

/** After opening: the version of the permalink, read-only, or the main document. */
async function land(l: ProjectLink): Promise<void> {
  if (l.v && (await openVersion(l.v))) return;
  if (l.v) setError(tt("link.versionMissing"));
  await openMainDocument();
}

async function go(): Promise<void> {
  const l = link();
  if (!l) return;
  if (l.repo) {
    if (!(await cloneRepo(l.repo))) return;
    close();
    if (l.v) await openVersion(l.v);
    return;
  }
  const v = info();
  const ok = await openOnline(l.project!, v?.me ? "open" : "join", { name: v?.name });
  if (!ok) return;
  close();
  await land(l);
}

export function ProjectLinkDialog() {
  // Signed in (now or after the dialog opened): name, visibility and role of the project.
  createEffect(
    on([link, signedIn], ([l, yes]) => {
      if (!l?.project || !yes) return;
      getOnline(projectApi(), l.project)
        .then(setInfo)
        .catch(() => setError(tt("link.notFound")));
    }),
  );
  const title = () => info()?.name ?? (link()?.repo ? link()!.repo!.replace(/^https:\/\//, "") : tt("link.aProject"));
  return (
    <Show when={link()}>
      {(l) => (
        <div class="prj-modal" role="dialog" aria-modal="true" aria-label={tt("link.title")} data-testid="prj-link-dialog" onKeyDown={(e) => e.key === "Escape" && close()}>
          <div class="prj-modal-box">
            <strong>{tt("link.title")}</strong>
            <p>« {title()} »</p>
            <Show when={l().v}>
              <p class="prj-hint">{tt("link.permalink")}</p>
            </Show>
            <Show when={error()}>
              <p class="prj-hint warn">{error()}</p>
            </Show>
            <Show
              when={l().project}
              fallback={
                <Show when={isDesktop} fallback={<p class="prj-hint">{tt("link.repoDesktop")}</p>}>
                  <p class="prj-hint">{tt("link.repoClone")}</p>
                </Show>
              }
            >
              <Show when={!signedIn()}>
                <p class="prj-hint">{tt("link.signIn")}</p>
              </Show>
              <Show when={info() && !info()!.me}>
                <p class="prj-hint">{tt("link.joinHint")}</p>
              </Show>
            </Show>
            <div class="prj-row">
              <Show when={l().project && !signedIn() && canSignIn()}>
                <button class="btn primary" data-testid="prj-link-signin" onClick={() => requestSignIn()}>
                  {tt("link.signInBtn")}
                </button>
              </Show>
              <Show when={(l().project && signedIn() && !error()) || (l().repo && isDesktop)}>
                <button class="btn primary" data-testid="prj-link-open" disabled={busy() || (!!l().project && !info())} onClick={() => void go()}>
                  {l().repo ? tt("link.clone") : info()?.me ? tt("online.open") : tt("online.join")}
                </button>
              </Show>
              <Show when={!isDesktop}>
                <a class="btn" data-testid="prj-link-desktop" href={desktopLink(l())}>
                  {tt("link.desktop")}
                </a>
              </Show>
              <Show when={l().repo}>
                <a class="link-btn" href={l().repo} target="_blank" rel="noreferrer noopener">
                  {tt("link.viewRepo")}
                </a>
              </Show>
              <Show when={!isDesktop}>
                <a class="link-btn" href="https://cadycam.com/#telecharger" target="_blank" rel="noreferrer noopener">
                  {tt("link.download")}
                </a>
              </Show>
              <button class="link-btn" onClick={close}>
                {tt("page.cancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
