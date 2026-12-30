import { createEffect, createSignal, For, Show } from "solid-js";
import type { DocComment } from "@solidus-cad/sdk";
import { t, uiLang } from "../i18n.ts";
import { setMessage } from "../store.ts";
import { ws } from "../workspace.ts";
import { comments, pinNumbers } from "../components/CommentsPanel.tsx";
import { commentsRequest, locateComment, pendingAnchor, pinReachable, setCommentsRequest, setPendingAnchor, setPinning } from "../comments3d.ts";
import { addViewerComment, commentSinkOf, makeViewerComment, readAuthor, resendViewerComment, sendStateOf, writeAuthor } from "./comments.ts";
import { openViewerTab } from "./tabs.ts";

/**
 * Comments of the viewer mode: the comments of the document with their pin number (tap: the pin is located), and a
 * new comment — text, author name (kept on this device), optional pin placed by a tap on the model.
 */

const at = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(uiLang(), { dateStyle: "short", timeStyle: "short" });
};

/** Text being written, kept while the sheet closes to place the pin. */
const [draft, setDraft] = createSignal("");
const [composing, setComposing] = createSignal(false);
/** Author name: kept while the sheet closes, and on the device once a comment is written. */
const [author, setAuthor] = createSignal(readAuthor());

export function ViewerComments() {
  const [busy, setBusy] = createSignal(false);
  const numbers = () => pinNumbers();
  const sink = () => commentSinkOf(ws.activeId);
  let input: HTMLTextAreaElement | undefined;

  // Back from the model with a pin placed (or a tap on the + pin): the form opens.
  createEffect(() => {
    const r = commentsRequest();
    if (!r) return;
    if (r.compose) {
      setComposing(true);
      queueMicrotask(() => input?.focus());
    }
    setCommentsRequest(null);
  });

  const placePin = () => {
    setComposing(true);
    setPinning("new");
    // The sheet closes so that the model can be tapped; it comes back with the pin (comments3d.ts → openComments).
    openViewerTab(null);
  };

  const send = async () => {
    const c = makeViewerComment({ text: draft(), author: author(), anchor: pendingAnchor() });
    if (!c) return;
    writeAuthor(author());
    setBusy(true);
    const state = await addViewerComment(c);
    setBusy(false);
    setDraft("");
    setPendingAnchor(null);
    setComposing(false);
    setMessage(t(state === "sent" ? "vw.cmtSent" : state === "failed" ? "vw.cmtFailed" : "vw.cmtLocal"));
  };

  const badge = (c: DocComment) => {
    const s = sendStateOf(c.id);
    return s === "sent" ? t("vw.sent") : s === "sending" ? t("vw.sending") : s === "failed" ? t("vw.failed") : s === "local" ? t("vw.localOnly") : null;
  };

  return (
    <div class="vw-comments">
      <Show
        when={composing()}
        fallback={
          <div class="vw-actions">
            <button class="btn primary vw-big" onClick={() => setComposing(true)}>
              + {t("vw.newComment")}
            </button>
          </div>
        }
      >
        <div class="vw-compose">
          <textarea ref={input} rows={3} placeholder={t("vw.cmtPlaceholder")} value={draft()} maxLength={4000} onInput={(e) => setDraft(e.currentTarget.value)} />
          <input type="text" placeholder={t("vw.author")} aria-label={t("vw.author")} value={author()} maxLength={80} autocomplete="name" onInput={(e) => setAuthor(e.currentTarget.value)} />
          <div class="vw-actions">
            <button class="btn" classList={{ pressed: !!pendingAnchor() }} onClick={placePin}>
              {pendingAnchor() ? `📍 ${t("vw.pinPlaced")}` : `📍 ${t("vw.placePin")}`}
            </button>
            <button
              class="btn"
              onClick={() => {
                setComposing(false);
                setPendingAnchor(null);
              }}
            >
              {t("vw.cancel")}
            </button>
            <button class="btn primary" disabled={busy() || !draft().trim()} onClick={() => void send()}>
              {sink() ? t("vw.send") : t("vw.add")}
            </button>
          </div>
          <Show when={!sink()}>
            <p class="vw-hint">{t("vw.cmtNoSink")}</p>
          </Show>
        </div>
      </Show>
      <Show when={comments().length > 0} fallback={<p class="vw-hint">{t("vw.noComments")}</p>}>
        <ul class="vw-list vw-cmt-list">
          <For each={comments()}>
            {(c) => (
              <li class="vw-cmt" classList={{ done: !!c.done }}>
                <button
                  class="vw-cmt-body"
                  disabled={!c.anchor}
                  onClick={() => {
                    if (!c.anchor || !pinReachable(c)) return;
                    openViewerTab(null);
                    locateComment(c);
                  }}
                >
                  <span class="vw-cmt-head">
                    <Show when={numbers().get(c.id)}>{(n) => <span class="vw-pin-no">{n()}</span>}</Show>
                    <span class="vw-cmt-author">{c.author || t("vw.anonymous")}</span>
                    <span class="vw-cmt-date">{at(c.at)}</span>
                  </span>
                  <span class="vw-cmt-text">{c.text}</span>
                </button>
                <Show when={badge(c)}>
                  {(b) => (
                    <span class="vw-badge" classList={{ failed: sendStateOf(c.id) === "failed" }}>
                      {b()}
                      <Show when={sendStateOf(c.id) === "failed"}>
                        {" "}
                        <button class="link-btn" onClick={() => void resendViewerComment(c)}>
                          {t("vw.retry")}
                        </button>
                      </Show>
                    </span>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
