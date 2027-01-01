import { createResource, createSignal, For, Show } from "solid-js";
import { BadgeBar } from "./DocBadges.tsx";
import { diffContent, MAIN, type ChangeRequest, type ContentDiff } from "../engine/index.ts";
import { bannerFor, busy, canPublishMain, contentOf, editedDoc, editPreview, headVersion, linkOf, myCopy, pendingChanges, proposeEdit, requests, sendEdit, tallyOfRequest } from "./store.ts";
import { tt } from "./texts.ts";
import { hasWiki, openWiki } from "./wiki.ts";

/**
 * Simple path of a contributor (audit, lot 5): on a part of the project, « Propose a change » makes the personal copy
 * (fork) and opens it alone; on that copy, « Send my change » shows the pictures before / after and what changes, then
 * saves, publishes and proposes it in one go. No git word here.
 */

const [sending, setSending] = createSignal<{ docId: string; branch: string; name: string } | null>(null);
export const openSend = (docId: string, branch: string, name: string): void => void setSending({ docId, branch, name });

/** Readable list of what changes between the official version and the head of the copy. */
export function ChangeList(p: { docId: string; head: string | null; base?: string | null }) {
  const [diff] = createResource(
    () => p.head,
    async (head) => {
      const base = p.base === undefined ? headVersion(p.docId)?.id : p.base;
      const [a, b] = await Promise.all([base ? contentOf(base) : Promise.resolve(null), contentOf(head)]);
      return b ? diffContent(a, b) : null;
    },
  );
  return <DiffText diff={diff() ?? null} />;
}

/** A change in words: changed, added, removed, parameters (old → new). */
export function DiffText(p: { diff: ContentDiff | null; empty?: string }) {
  const parts = () => {
    const d = p.diff;
    if (!d) return [];
    return [
      d.changed.length ? `${tt("cr.changed")} ${d.changed.join(", ")}` : "",
      d.added.length ? `${tt("cr.added")} ${d.added.join(", ")}` : "",
      d.removed.length ? `${tt("cr.removed")} ${d.removed.join(", ")}` : "",
      d.params.length ? `${tt("cr.params")} ${d.params.join(", ")}` : "",
    ].filter(Boolean);
  };
  return (
    <Show when={parts().length} fallback={p.empty ? <p class="prj-hint">{p.empty}</p> : undefined}>
      <p class="prj-hint" data-testid="prj-cr-diff">
        {parts().join(" · ")}
      </p>
    </Show>
  );
}

/** Two pictures side by side: before (official version) and after (the copy). */
export function BeforeAfter(p: { before: string | null; after: string | null; afterLabel?: string }) {
  const pic = (src: string | null, label: string, id: string) => (
    <figure class="prj-pic" data-testid={id}>
      <Show when={src} fallback={<div class="prj-pic-none">{tt("edit.noPicture")}</div>}>
        <img src={src!} alt={label} />
      </Show>
      <figcaption>{label}</figcaption>
    </figure>
  );
  return (
    <div class="prj-before-after">
      {pic(p.before, tt("edit.before"), "prj-pic-before")}
      {pic(p.after, p.afterLabel ?? tt("edit.after"), "prj-pic-after")}
    </div>
  );
}

/** « Send my change »: message, pictures before / after, what changes; one click saves, publishes and proposes. */
function SendDialog() {
  const [message, setMessage] = createSignal("");
  return (
    <Show when={sending()}>
      {(s) => {
        const pics = editPreview(s().docId, s().branch);
        const [diff] = createResource(() => pendingChanges(s().docId, s().branch));
        const close = () => (setSending(null), setMessage(""));
        return (
          <div class="prj-modal" role="dialog" aria-modal="true" aria-label={tt("edit.send")} data-testid="prj-send" onKeyDown={(e) => e.key === "Escape" && close()}>
            <div class="prj-modal-box">
              <h3>
                {tt("edit.send")} — {s().name}
              </h3>
              <BeforeAfter before={pics.before} after={pics.after} />
              <h4>{tt("edit.changes")}</h4>
              <DiffText diff={diff() ?? null} empty={diff.loading ? "…" : tt("edit.nothing")} />
              <label>
                {tt("cr.message")}
                <textarea rows="3" data-testid="prj-send-message" value={message()} onInput={(e) => setMessage(e.currentTarget.value)} />
              </label>
              <div class="prj-actions">
                <button
                  class="btn primary"
                  data-testid="prj-send-ok"
                  disabled={busy() || !message().trim()}
                  onClick={() => void sendEdit(s().docId, s().branch, message(), pics).then((ok) => ok && close())}
                >
                  {tt("edit.send")}
                </button>
                <button class="btn" onClick={close}>
                  {tt("edit.cancel")}
                </button>
              </div>
            </div>
          </div>
        );
      }}
    </Show>
  );
}

/** After joining from the Home tab: the « Propose a change » button is shown with a halo until it is used. */
const [spotlight, setSpotlight] = createSignal(false);
export const spotlightPropose = (on = true): void => void setSpotlight(on);
export const proposeSpotlighted = spotlight;

/** Banner at the top of an open document of the project: propose a change, or send the change of the copy. */
export function EditBanner() {
  const state = () => {
    const appId = editedDoc();
    const l = linkOf(appId);
    if (!l || l.snapshot) return null;
    const branch = l.branch ?? MAIN;
    if (branch === MAIN) {
      // Someone else's reservation has its own banner; managers publish the official version themselves (the banner
      // only says it and opens the wiki).
      if (bannerFor(appId)) return null;
      if (canPublishMain()) return { kind: "official" as const, l, copy: null, request: undefined };
      const copy = myCopy(l.doc.id);
      return { kind: copy?.status === "proposed" ? ("sent" as const) : ("main" as const), l, copy, request: copy ? requestOf(l.doc.id, copy.name) : undefined };
    }
    const b = myCopy(l.doc.id);
    if (!b || b.name !== branch) return null;
    return { kind: b.status === "proposed" ? ("sent" as const) : ("copy" as const), l, copy: b, request: requestOf(l.doc.id, b.name) };
  };
  return (
    <>
      <Show when={state()}>
        {(st) => (
          <div class="prj-banner prj-edit-banner" role="status" data-testid="prj-edit-banner" data-kind={st().kind}>
            <Show when={st().kind === "official"}>
              <span>{tt("edit.official").replace("{name}", st().l.doc.name)}</span>
            </Show>
            <Show when={st().kind === "main"}>
              <span>
                {tt("edit.banner").replace("{name}", st().l.doc.name)}
                <Show when={spotlight()}>
                  {" "}
                  <strong data-testid="prj-edit-spotlight">{tt("edit.spotlight")}</strong>
                </Show>
              </span>
              <button class="btn primary" classList={{ "home-halo": spotlight() }} data-testid="prj-edit-propose" disabled={busy()} onClick={() => (setSpotlight(false), void proposeEdit(editedDoc()))}>
                {st().copy ? tt("edit.resume") : tt("edit.propose")}
              </button>
            </Show>
            <Show when={st().kind === "copy"}>
              <span>{tt("edit.onCopy").replace("{name}", st().l.doc.name)}</span>
              <button class="btn primary" data-testid="prj-edit-send" disabled={busy()} onClick={() => openSend(st().l.doc.id, st().copy!.name, st().l.doc.name)}>
                {tt("edit.send")}
              </button>
            </Show>
            <Show when={st().kind === "sent"}>
              <span>
                {tt("edit.sent")
                  .replace("{name}", st().l.doc.name)
                  .replace("{up}", String(st().request ? (tallyOfRequest(st().request!)?.up.length ?? 0) : 0))
                  .replace("{down}", String(st().request ? (tallyOfRequest(st().request!)?.down.length ?? 0) : 0))}
              </span>
            </Show>
            <BadgeBar docId={st().l.doc.id} />
            <button class="btn prj-wiki-open" classList={{ empty: !hasWiki(st().l.doc.id) }} data-testid="prj-wiki-open" title={tt(hasWiki(st().l.doc.id) ? "wiki.openTitle" : "wiki.emptyTitle")} onClick={() => openWiki(st().l.doc.id)}>
              📖 {tt("wiki.button")}
            </button>
          </div>
        )}
      </Show>
      <SendDialog />
    </>
  );
}

const requestOf = (docId: string, branch: string): ChangeRequest | undefined => requests().find((r) => r.docId === docId && r.branch === branch);

/** Short list of voters with their word (requests view). */
export function Voters(p: { r: ChangeRequest }) {
  const list = () => Object.entries(p.r.votes).sort((a, b) => a[1].at.localeCompare(b[1].at));
  return (
    <Show when={list().length}>
      <ul class="prj-voters" data-testid="prj-voters">
        <For each={list()}>
          {([who, v]) => (
            <li>
              {v.vote === "up" ? "👍" : "👎"} <strong>{who}</strong>
              <Show when={v.comment}> — « {v.comment} »</Show>
              <Show when={(p.r.earlierVotes ?? []).includes(who)}>
                {" "}
                <span class="prj-hint" data-testid="prj-vote-earlier">
                  ({tt("vote.earlier")})
                </span>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
