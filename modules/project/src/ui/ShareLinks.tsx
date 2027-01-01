import { createSignal, Show } from "solid-js";
import { badgeHtml, badgeMarkdown, BADGE_URL, repoWebUrl, webLink, type ProjectLink } from "../engine/index.ts";
import { gitView } from "./git-store.ts";
import { errorText, online, setMessage } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * « Open in cadycam » link and badge of the open project, to paste in a README, a forum or a chat: the online project
 * (its id), or the git repository once it has a remote. Permalinks of one version come from the History (copyPermalink).
 */

/** Link of the open project; null while it is only a local folder without a remote. */
export function currentLink(): ProjectLink | null {
  const o = online();
  if (o) return { project: o.id };
  const web = gitView().remote ? repoWebUrl(gitView().remote) : null;
  return web && web.startsWith("https://") ? { repo: web } : null;
}

const copy = (text: string, done: string) =>
  void navigator.clipboard
    .writeText(text)
    .then(() => setMessage(done))
    .catch((e) => setMessage(errorText(e)));

/** Link to one version of one document, opened read-only by whoever follows it (members, or anyone on a public project). */
export function copyPermalink(docId: string, versionId: string): void {
  const l = currentLink();
  if (!l) return setMessage(tt("link.noLink"));
  copy(webLink({ ...l, doc: docId, v: versionId }), tt("link.permalinkCopied"));
}

export function ShareLinks() {
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={currentLink()}>
      {(l) => (
        <div class="prj-share-links" data-testid="prj-share-links">
          <button class="link-btn" aria-expanded={open()} onClick={() => setOpen(!open())}>
            {open() ? "▾" : "▸"} {tt("link.share")}
          </button>
          <Show when={open()}>
            <p class="prj-hint">{l().project && online()?.visibility === "private" ? tt("link.privateHint") : tt("link.shareHint")}</p>
            <img src={BADGE_URL} alt="Open in cadycam" height="28" />
            <input type="text" readOnly aria-label={tt("link.share")} value={webLink(l())} onFocus={(e) => e.currentTarget.select()} />
            <div class="prj-row">
              <button class="btn" data-testid="prj-copy-link" onClick={() => copy(webLink(l()), tt("link.copied"))}>
                {tt("link.copyLink")}
              </button>
              <button class="btn" data-testid="prj-copy-badge" onClick={() => copy(badgeMarkdown(l()), tt("link.copied"))}>
                {tt("link.copyBadge")}
              </button>
              <button class="link-btn" onClick={() => copy(badgeHtml(l()), tt("link.copied"))}>
                HTML
              </button>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
