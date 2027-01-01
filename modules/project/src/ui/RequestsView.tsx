import { createEffect, createResource, createSignal, For, on, onMount, Show } from "solid-js";
import { commentsOf, mergeThread, prBranch, requestNode, shortId, type ChangeRequest, type ForgeComment } from "../engine/index.ts";
import { BeforeAfter, ChangeList, Voters } from "./EditFlow.tsx";
import { acceptWithPull, canCleanUp, cleanUpRejected, commentRequest, forgeSettings, loadForge, pullComments, pullOf, rejectWithPull } from "./forge-store.ts";
import { branchLabel, busy, canDecide, canUpdateRequest, currentUser, openBranch, previewOf, project, requests, setMessage, tallyOfRequest, updateRequest, voteRequest } from "./store.ts";
import { team } from "./team-store.ts";
import { RequestPolls } from "./DiscussionView.tsx";
import { MoreMenu } from "./ModerationView.tsx";
import { tt, type ProjectKey } from "./texts.ts";

const date = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** Threads the user opened: the list of requests is rebuilt after a comment or a vote, the thread stays open. */
const openThreads = new Set<string>();

/** Thread of a change request: comments here and, when shared, those of its pull request (review comments with their file). */
function RequestThread(p: { r: ChangeRequest }) {
  const [text, setText] = createSignal("");
  const [remote, setRemote] = createSignal<ForgeComment[]>([]);
  const pull = () => pullOf(p.r);
  const load = () => {
    const n = pull()?.number;
    if (n && forgeSettings().comments) void pullComments(n).then(setRemote);
  };
  const items = () => mergeThread(commentsOf(team(), requestNode(p.r.docId, p.r.branch)), remote());
  const key = `${p.r.docId}\u0000${p.r.branch}`;
  const wasOpen = openThreads.has(key);
  const toggled = (open: boolean) => {
    if (open) openThreads.add(key);
    else openThreads.delete(key);
    if (open) load();
  };
  return (
    <details class="prj-cr-thread" data-testid="prj-cr-thread" open={wasOpen} onToggle={(e) => toggled(e.currentTarget.open)}>
      <summary>
        {tt("cr.thread")} ({items().length})
      </summary>
      <ul>
        <For each={items()}>
          {(c) => (
            <li data-forge={c.forge ? "1" : undefined}>
              <strong>{c.author}</strong> <span class="prj-hint">{date(c.at)}</span>
              <Show when={c.forge}>
                {" "}
                <a class="prj-hint" href={c.forge!.url} target="_blank" rel="noreferrer noopener">
                  {c.forge!.path ?? "GitHub"}
                </a>
              </Show>
              <div class="prj-cr-message">{c.text}</div>
            </li>
          )}
        </For>
      </ul>
      <div class="prj-row">
        <input type="text" aria-label={tt("cr.comment")} placeholder={tt("cr.comment")} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
        <button class="btn" disabled={busy() || !text().trim()} onClick={() => void commentRequest(p.r, text().trim()).then((ok) => ok && (setText(""), load()))}>
          {tt("cr.send")}
        </button>
      </div>
    </details>
  );
}

/** 👍 / 👎 of the user (pressed again: withdrawn), an optional word, the count against the rule of the project. */
function VoteBar(p: { r: ChangeRequest }) {
  const [word, setWord] = createSignal("");
  const mine = () => p.r.votes[currentUser()]?.vote ?? null;
  const own = () => p.r.author === currentUser();
  const t = () => tallyOfRequest(p.r);
  const cast = (v: "up" | "down") => void voteRequest(p.r, mine() === v ? null : v, word()).then((ok) => ok && setWord(""));
  return (
    <div class="prj-vote" data-testid="prj-vote">
      <div class="prj-row">
        <button class="btn prj-vote-btn" classList={{ on: mine() === "up" }} aria-pressed={mine() === "up"} data-testid="prj-vote-up" disabled={busy() || own()} title={own() ? tt("vote.own") : tt("vote.up")} onClick={() => cast("up")}>
          👍 {tt("vote.up")} <span class="prj-count">{t()?.up.length ?? 0}</span>
        </button>
        <button class="btn prj-vote-btn" classList={{ on: mine() === "down" }} aria-pressed={mine() === "down"} data-testid="prj-vote-down" disabled={busy() || own()} title={own() ? tt("vote.own") : tt("vote.down")} onClick={() => cast("down")}>
          👎 {tt("vote.down")} <span class="prj-count">{t()?.down.length ?? 0}</span>
        </button>
        <Show when={t() && t()!.rule !== "owner"}>
          <span class="prj-hint" data-testid="prj-vote-progress">
            {tt("vote.progress").replace("{up}", String(t()!.up.length)).replace("{needed}", String(t()!.needed))}
          </span>
        </Show>
      </div>
      <Show when={!own()}>
        <input type="text" aria-label={tt("vote.comment")} placeholder={tt("vote.comment")} value={word()} onInput={(e) => setWord(e.currentTarget.value)} />
      </Show>
    </div>
  );
}

/** « Merge and accept » (a manager): the proposal updated with the official version, then accepted (conflicts: the dialog first). */
async function mergeAndAccept(r: ChangeRequest): Promise<void> {
  const done = await updateRequest(r.docId, r.branch, { accept: true });
  if (done !== "updated") return;
  const now = requests().find((x) => x.docId === r.docId && x.branch === r.branch);
  if (now && !now.mainMoved) await acceptWithPull(now);
}

function RequestRow(p: { r: ChangeRequest }) {
  const [preview] = createResource(() => p.r.proposal?.preview ?? null, () => previewOf(p.r));
  const ready = () => {
    const t = tallyOfRequest(p.r);
    return p.r.state === "pending" && canDecide() && !!t && t.rule !== "owner" && t.ready ? t : null;
  };
  const [reason, setReason] = createSignal("");
  const [rejecting, setRejecting] = createSignal(false);
  // The vote that reaches the threshold makes Accept the next step: bring its row into the panel (it is below the thread).
  let decideRow: HTMLDivElement | undefined;
  createEffect(on(() => !!ready() && canDecide(), (now, before) => { if (now && before === false) decideRow?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }));
  return (
    <li class="prj-cr" data-state={p.r.state} data-testid="prj-cr">
      <div>
        <strong>{p.r.docName}</strong>{" "}
        <span class="prj-chip fork" title={p.r.branch}>
          {branchLabel(p.r.branch, p.r.docId)}
        </span> <span class="prj-chip">{tt(`cr.state.${p.r.state}` as ProjectKey)}</span>
        <Show when={pullOf(p.r) ?? p.r.proposal?.forge}>
          {(f) => (
            <>
              {" "}
              <a class="prj-chip" data-testid="prj-cr-pr" data-state={f().state} href={f().url} target="_blank" rel="noreferrer noopener">
                PR #{f().number} · {tt(`forge.pr.${f().state}` as ProjectKey)}
              </a>
            </>
          )}
        </Show>
      </div>
      <p class="prj-hint">
        {p.r.author} · {date(p.r.at)}
        <Show when={p.r.head}>
          {" "}
          · <code title={p.r.head!}>{shortId(p.r.head!)}</code>
        </Show>{" "}
        <MoreMenu target={{ kind: "request", key: `${p.r.docId}:${p.r.branch}`, label: `${p.r.docName} · ${p.r.message || branchLabel(p.r.branch, p.r.docId)}`, author: p.r.author }} />
      </p>
      <Show when={p.r.message}>
        <p class="prj-cr-message">« {p.r.message} »</p>
      </Show>
      <Show when={preview()}>{(pv) => <BeforeAfter before={pv().before} after={pv().after} afterLabel={p.r.author === currentUser() ? undefined : tt("edit.afterOf").replace("{user}", p.r.author)} />}</Show>
      <Show when={p.r.state === "pending" && p.r.head}>
        <ChangeList docId={p.r.docId} head={p.r.head} />
      </Show>
      <RequestPolls docId={p.r.docId} branch={p.r.branch} open={p.r.state === "pending"} />
      <Show when={p.r.state === "pending"}>
        <VoteBar r={p.r} />
      </Show>
      <Voters r={p.r} />
      <RequestThread r={p.r} />
      <Show when={p.r.state === "rejected" && p.r.proposal?.reason}>
        <p class="prj-hint">
          {tt("cr.reason")} : {p.r.proposal!.reason} ({p.r.proposal!.decidedBy})
        </p>
      </Show>
      <Show when={canCleanUp(p.r)}>
        <div class="prj-row" data-testid="prj-cr-cleanup">
          <span class="prj-hint">{tt("forge.cleanUpHint")}</span>
          <button
            class="btn"
            disabled={busy()}
            onClick={() => confirm(tt("forge.cleanUpConfirm").replace("{branch}", p.r.proposal?.forge?.branch ?? prBranch(p.r.docId, p.r.branch))) && void cleanUpRejected(p.r)}
          >
            {tt("forge.cleanUp")}
          </button>
        </div>
      </Show>
      <Show when={p.r.state === "accepted" && p.r.proposal?.decidedBy}>
        <p class="prj-hint">
          {tt("cr.acceptedBy").replace("{user}", p.r.proposal!.decidedBy!)}
          <Show when={p.r.proposal?.merge}> · <code>{shortId(p.r.proposal!.merge!)}</code></Show>
        </p>
      </Show>
      <Show when={ready()}>
        {(t) => (
          <p class="prj-hint prj-ready" data-testid="prj-cr-ready">
            {tt("vote.ready").replace("{up}", String(t().up.length)).replace("{needed}", String(t().needed))}
          </p>
        )}
      </Show>
      <Show when={p.r.state === "pending"}>
        <Show when={p.r.mainMoved}>
          <p class="prj-hint warn" data-testid="prj-cr-main-moved">{tt("cr.mainMoved")}</p>
        </Show>
        <div class="prj-row" ref={decideRow}>
          <button class="link-btn" disabled={busy()} onClick={() => void openBranch(p.r.docId, p.r.branch)}>
            {tt("cr.open")}
          </button>
          <Show when={canUpdateRequest(p.r)}>
            <button class="btn" classList={{ primary: !canDecide() }} data-testid="prj-cr-update" disabled={busy()} title={tt("cr.updateHint")} onClick={() => void updateRequest(p.r.docId, p.r.branch)}>
              {tt("cr.update")}
            </button>
          </Show>
          <Show when={canDecide()} fallback={<span class="prj-hint">{tt("cr.waiting")}</span>}>
            <Show
              when={p.r.mainMoved}
              fallback={
                <button class="btn primary" classList={{ glow: !!ready() }} data-testid="prj-cr-accept" disabled={busy()} onClick={() => void acceptWithPull(p.r)}>
                  {tt("cr.accept")}
                </button>
              }
            >
              <button class="btn primary" classList={{ glow: !!ready() }} data-testid="prj-cr-merge-accept" disabled={busy()} title={tt("cr.mergeAcceptHint")} onClick={() => void mergeAndAccept(p.r)}>
                {tt("cr.mergeAccept")}
              </button>
            </Show>
            <button class="btn" data-testid="prj-cr-reject" disabled={busy()} onClick={() => setRejecting(!rejecting())}>
              {tt("cr.reject")}
            </button>
          </Show>
        </div>
        <Show when={canDecide() && p.r.mainMoved}>
          <button
            class="link-btn warn"
            data-testid="prj-cr-accept-anyway"
            disabled={busy()}
            onClick={() => {
              // Last resort: the official version replaced by the copy; only when confirmed (cancel does nothing).
              if (!confirm(tt("cr.acceptAnyway"))) return;
              void acceptWithPull(p.r, true);
            }}
          >
            {tt("cr.acceptAnywayBtn")}
          </button>
        </Show>
        <Show when={rejecting()}>
          <div class="prj-row">
            <input type="text" aria-label={tt("cr.reason")} placeholder={tt("cr.reason")} value={reason()} onInput={(e) => setReason(e.currentTarget.value)} />
            <button class="btn" disabled={busy()} onClick={() => void rejectWithPull(p.r, reason()).then((ok) => ok && setRejecting(false))}>
              {tt("cr.confirmReject")}
            </button>
          </div>
        </Show>
      </Show>
    </li>
  );
}

/** « Demandes de changement » of the Projet panel: pending first, then accepted and rejected. */
export function RequestsView(p: { full?: boolean } = {}) {
  // Pull requests read back when the project opens (state changed on the forge, comments, issues).
  onMount(() => void loadForge());
  const pending = () => requests().filter((r) => r.state === "pending").length;
  // A request whose vote reached the threshold: the managers are told once (status bar), then the card shows Accept.
  const told = new Set<string>();
  createEffect(() => {
    if (!canDecide()) return;
    for (const r of requests()) {
      const t = r.state === "pending" ? tallyOfRequest(r) : null;
      const key = `${r.docId}/${r.branch}`;
      if (t && t.rule !== "owner" && t.ready && !told.has(key)) {
        told.add(key);
        setMessage(`${r.docName} — ${tt("vote.ready").replace("{up}", String(t.up.length)).replace("{needed}", String(t.needed))}`);
      }
    }
  });
  const rule = () => {
    const s = project()?.settings;
    if (!s) return "";
    return s.decision === "vote" ? tt("rule.vote") : s.decision === "review" ? tt("rule.review").replace("{n}", String(s.reviewers)) : tt("rule.owner");
  };
  return (
    <details class="prj-requests" classList={{ "prj-full": !!p.full }} open={!!p.full || pending() > 0} data-testid="prj-requests">
      <summary>
        {tt("cr.title")} ({pending()}/{requests().length})
      </summary>
      <p class="prj-hint" data-testid="prj-rule">
        {rule()}
      </p>
      <Show when={requests().length} fallback={<p class="prj-hint">{tt("cr.none")}</p>}>
        <ul class="prj-cr-list">
          <For each={requests()}>{(r) => <RequestRow r={r} />}</For>
        </ul>
      </Show>
    </details>
  );
}
