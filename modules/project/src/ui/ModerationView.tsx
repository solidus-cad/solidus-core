import { createEffect, createSignal, For, on, onMount, Show } from "solid-js";
import { currentUser, online } from "./store.ts";
import {
  banMember,
  banTarget,
  bannedInfo,
  canModerate,
  canReport,
  closeBan,
  closeReport,
  isCommentHidden,
  loadModeration,
  modBusy,
  moderation,
  openBan,
  openReport,
  panel,
  reportTarget,
  resolveReport,
  sendReport,
  setContentHidden,
  unbanMember,
  userIdOf,
  type ReportTarget,
} from "./moderation.ts";
import { banDays, banText } from "./moderation-text.ts";
import { REPORT_REASONS, type ProjectReport, type ReportReason } from "./server-backend.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Reports and bans in the Project panel (lot 11): the « ⋯ » menu of a member, a comment, a page or a change request
 * (Report; for the managers Hide / Show and Ban its author), the report dialog, the ban confirmation, the message of a
 * banned account, and the lists « Reports », « Banned members » and the journal in the settings of the project.
 */

const date = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** « ⋯ » of an item: Report (not one's own), and for the managers what they may do on it. */
export function MoreMenu(p: { target: ReportTarget; hideKey?: { kind: "comment" | "page"; key: string; hidden: boolean } }) {
  const mine = () => !!p.target.author && p.target.author === currentUser();
  const banable = () => canModerate() && !!p.target.author && !mine();
  const show = () => online() && ((canReport() && !mine()) || canModerate());
  let box: HTMLDetailsElement | undefined;
  const done = () => box && (box.open = false);
  return (
    <Show when={show()}>
      <details class="prj-more" ref={box} data-testid="prj-more" data-kind={p.target.kind}>
        <summary title={tt("mod.more")} aria-label={tt("mod.more")}>
          ⋯
        </summary>
        <div class="prj-more-menu" role="menu">
          <Show when={canReport() && !mine()}>
            <button class="link-btn" role="menuitem" data-testid="prj-report-open" onClick={() => (done(), openReport(p.target))}>
              ⚑ {tt("mod.report")}
            </button>
          </Show>
          <Show when={canModerate() && p.hideKey}>
            {(h) => (
              <button class="link-btn" role="menuitem" data-testid="prj-hide-toggle" disabled={modBusy()} onClick={() => (done(), void setContentHidden(h().kind, h().key, !h().hidden))}>
                {h().hidden ? tt("mod.show") : tt("mod.hide")}
              </button>
            )}
          </Show>
          <Show when={banable()}>
            <button class="link-btn" role="menuitem" data-testid="prj-ban-open" onClick={() => (done(), openBan({ name: p.target.author!, userId: userIdOf(p.target.author!) }))}>
              ⛔ {tt("mod.banAuthor").replace("{name}", p.target.author!)}
            </button>
          </Show>
        </div>
      </details>
    </Show>
  );
}

/** Text of a comment as shown: hidden ones replaced (managers read it, marked). */
export function CommentText(p: { c: { id: string; author: string; text: string; hidden?: boolean; deleted?: boolean } }) {
  const hidden = () => !p.c.deleted && isCommentHidden(p.c);
  return (
    <>
      <span class="prj-comment-text" classList={{ deleted: !!p.c.deleted, "prj-hidden": hidden() }} data-hidden={hidden() ? "1" : undefined}>
        {p.c.deleted ? tt("comment.deleted") : hidden() && !canModerate() ? tt("mod.hiddenComment") : p.c.text}
      </span>
      <Show when={hidden() && canModerate()}>
        <span class="prj-chip warn">{tt("mod.hiddenChip")}</span>
      </Show>
    </>
  );
}

/** Report dialog: reason, optional words. */
export function ReportDialog() {
  const [reason, setReason] = createSignal<ReportReason>("spam");
  const [details, setDetails] = createSignal("");
  createEffect(on(reportTarget, () => (setReason("spam"), setDetails(""))));
  const send = async () => {
    const t = reportTarget();
    if (!t) return;
    const r = await sendReport(t, reason(), details());
    if (r.ok) closeReport();
  };
  const needsWords = () => reason() === "other" && details().trim().length < 5;
  return (
    <Show when={reportTarget()}>
      {(t) => (
        <div class="prj-modal" role="dialog" aria-modal="true" aria-label={tt("mod.reportTitle")} data-testid="prj-report-dialog" onKeyDown={(e) => e.key === "Escape" && closeReport()}>
          <div class="prj-modal-box">
            <strong>{tt("mod.reportTitle")}</strong>
            <p class="prj-hint">
              {tt(`mod.kind.${t().kind}` as ProjectKey)} : « {t().label} »
            </p>
            <For each={REPORT_REASONS}>
              {(r) => (
                <label class="check">
                  <input type="radio" name="prj-report-reason" data-testid={`prj-report-reason-${r}`} checked={reason() === r} onChange={() => setReason(r)} />
                  {tt(`mod.reason.${r}` as ProjectKey)}
                </label>
              )}
            </For>
            <textarea rows="3" maxLength={2000} data-testid="prj-report-details" aria-label={tt("mod.details")} placeholder={tt("mod.details")} value={details()} onInput={(e) => setDetails(e.currentTarget.value)} />
            <p class="prj-hint">{tt("mod.reportHint")}</p>
            <div class="prj-row">
              <button class="btn primary" data-testid="prj-report-send" disabled={modBusy() || needsWords()} onClick={() => void send()}>
                {tt("mod.send")}
              </button>
              <button class="link-btn" onClick={closeReport}>
                {tt("page.cancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

/** Confirmation before banning: reason, length, hide the comments. */
export function BanDialog() {
  const [reason, setReason] = createSignal("");
  const [days, setDays] = createSignal("");
  const [hide, setHide] = createSignal(false);
  createEffect(on(banTarget, () => (setReason(""), setDays(""), setHide(false))));
  const confirm = async () => {
    const t = banTarget();
    if (!t || !reason().trim()) return;
    const r = await banMember(t, reason().trim(), banDays(days()), hide());
    if (r.ok) closeBan();
  };
  return (
    <Show when={banTarget()}>
      {(t) => (
        <div class="prj-modal" role="dialog" aria-modal="true" aria-label={tt("mod.banTitle")} data-testid="prj-ban-dialog" onKeyDown={(e) => e.key === "Escape" && closeBan()}>
          <div class="prj-modal-box">
            <strong>{tt("mod.banTitle").replace("{name}", t().name)}</strong>
            <p class="prj-hint">{tt("mod.banExplain")}</p>
            <input type="text" maxLength={2000} data-testid="prj-ban-reason" aria-label={tt("mod.banReason")} placeholder={tt("mod.banReason")} value={reason()} onInput={(e) => setReason(e.currentTarget.value)} />
            <label>
              {tt("mod.banLength")}
              <select data-testid="prj-ban-days" value={days()} onChange={(e) => setDays(e.currentTarget.value)}>
                <option value="">{tt("mod.forGood")}</option>
                <For each={["1", "7", "30", "365"]}>{(d) => <option value={d}>{tt("mod.days").replace("{n}", d)}</option>}</For>
              </select>
            </label>
            <label class="check">
              <input type="checkbox" data-testid="prj-ban-hide" checked={hide()} onChange={(e) => setHide(e.currentTarget.checked)} />
              {tt("mod.hideContents")}
            </label>
            <div class="prj-row">
              <button class="btn danger" data-testid="prj-ban-confirm" disabled={modBusy() || !reason().trim()} onClick={() => void confirm()}>
                {tt("mod.ban")}
              </button>
              <button class="link-btn" onClick={closeBan}>
                {tt("page.cancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

/** Message of a banned (or suspended) account, under the title of the project. */
export function BannedBanner() {
  return (
    <Show when={bannedInfo()}>
      {(b) => (
        <p class="prj-hint warn prj-banned" data-testid="prj-banned" role="status">
          {banText(b())} {tt("mod.bannedRead")}
        </p>
      )}
    </Show>
  );
}

/** Number of open reports, for the managers (summary of the settings). */
export function ReportsBadge() {
  return (
    <Show when={canModerate() && (moderation()?.openReports ?? 0) > 0}>
      {" "}
      <span class="prj-badge prj-reports-badge" data-testid="prj-reports-badge" title={tt("mod.reportsWaiting").replace("{n}", String(moderation()!.openReports))}>
        ⚑ {moderation()!.openReports}
      </span>
    </Show>
  );
}

function ReportItem(p: { r: ProjectReport }) {
  const hideKind = () => (p.r.kind === "comment" || p.r.kind === "page" ? p.r.kind : null);
  const hidden = () => !!panel()?.hidden.some((h) => h.kind === p.r.kind && h.key === p.r.target);
  return (
    <li data-testid="prj-report" data-kind={p.r.kind}>
      <span class="prj-chip">{tt(`mod.kind.${p.r.kind}` as ProjectKey)}</span> <strong>{p.r.targetName || p.r.target}</strong> · {tt(`mod.reason.${p.r.reason}` as ProjectKey)}
      <Show when={p.r.openReportsOnTarget > 1}> · {tt("mod.times").replace("{n}", String(p.r.openReportsOnTarget))}</Show>
      <Show when={p.r.reporter}> · {tt("mod.by").replace("{name}", p.r.reporter!)}</Show>
      <span class="prj-hint"> · {date(p.r.createdAt)}</span>
      <Show when={p.r.details}>
        <p class="prj-hint">« {p.r.details} »</p>
      </Show>
      <Show when={p.r.excerpt}>
        <blockquote class="prj-excerpt">{p.r.excerpt}</blockquote>
      </Show>
      <Show when={p.r.status === "open"}>
        <div class="prj-actions">
          <Show when={hideKind()}>
            {(k) => (
              <button class="link-btn" data-testid="prj-report-hide" disabled={modBusy()} onClick={() => void setContentHidden(k(), p.r.target, !hidden())}>
                {hidden() ? tt("mod.show") : tt("mod.hide")}
              </button>
            )}
          </Show>
          <Show when={p.r.targetName && p.r.targetName !== currentUser() && p.r.kind !== "project"}>
            <button class="link-btn" data-testid="prj-report-ban" onClick={() => openBan({ name: p.r.targetName, userId: p.r.targetUserId, report: p.r.id })}>
              ⛔ {tt("mod.banAuthor").replace("{name}", p.r.targetName)}
            </button>
          </Show>
          <button class="link-btn" data-testid="prj-report-dismiss" disabled={modBusy()} onClick={() => void resolveReport(p.r.id, "dismissed")}>
            {tt("mod.dismiss")}
          </button>
          <button class="link-btn" data-testid="prj-report-done" disabled={modBusy()} onClick={() => void resolveReport(p.r.id, "actioned")}>
            {tt("mod.actioned")}
          </button>
        </div>
      </Show>
    </li>
  );
}

/** « Reports », « Banned members », hidden contents and journal: in the settings, for the managers. */
export function ModerationSettings() {
  onMount(() => canModerate() && void loadModeration());
  // A new report counted by the server: the list is read again.
  createEffect(on(() => moderation()?.openReports, (n, prev) => n !== undefined && prev !== undefined && n !== prev && void loadModeration(), { defer: true }));
  return (
    <Show when={canModerate()}>
      <div class="prj-moderation" data-testid="prj-moderation">
        <h4>
          {tt("mod.reports")} ({panel()?.reports.length ?? 0})
          <button class="link-btn" data-testid="prj-moderation-reload" disabled={modBusy()} onClick={() => void loadModeration()}>
            ↻
          </button>
        </h4>
        <ul class="prj-reports" data-testid="prj-reports">
          <For each={panel()?.reports ?? []} fallback={<li class="prj-hint">{tt("mod.noReport")}</li>}>
            {(r) => <ReportItem r={r} />}
          </For>
        </ul>
        <h4>{tt("mod.banned")}</h4>
        <ul class="prj-members" data-testid="prj-bans">
          <For each={(panel()?.bans ?? []).filter((b) => b.active)} fallback={<li class="prj-hint">{tt("mod.noBan")}</li>}>
            {(b) => (
              <li data-testid="prj-ban" data-name={b.name}>
                <strong>{b.name}</strong> · {b.until ? tt("mod.until").replace("{date}", b.until.slice(0, 10)) : tt("mod.forGood")} · {b.reason}
                <span class="prj-hint"> · {tt("mod.by").replace("{name}", b.by)}</span>
                <Show when={b.canLift}>
                  <button class="link-btn" data-testid="prj-unban" disabled={modBusy()} onClick={() => void unbanMember(b.userId, b.name)}>
                    {tt("mod.unban")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={panel()?.hidden.length}>
          <h4>{tt("mod.hiddenList")}</h4>
          <ul class="prj-members" data-testid="prj-hidden-list">
            <For each={panel()!.hidden}>
              {(h) => (
                <li>
                  {tt(`mod.kind.${h.kind}` as ProjectKey)} <code>{h.key}</code> · {tt(h.cause === "reports" ? "mod.cause.reports" : "mod.cause.manual")}
                  <Show when={h.canShow}>
                    <button class="link-btn" disabled={modBusy()} onClick={() => void setContentHidden(h.kind, h.key, false)}>
                      {tt("mod.show")}
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <details class="prj-moderation-log">
          <summary>{tt("mod.log")}</summary>
          <ul data-testid="prj-moderation-log">
            <For each={panel()?.log ?? []}>
              {(l) => (
                <li class="prj-hint">
                  {date(l.at)} · {l.actor || tt("mod.someone")} · {tt(`mod.action.${l.action}` as ProjectKey)} · {l.target}
                  <Show when={l.reason}> · {l.reason}</Show>
                </li>
              )}
            </For>
          </ul>
        </details>
      </div>
    </Show>
  );
}

/** Reports the whole project (cadycam moderation only reads these). */
export function ReportProjectLink() {
  return (
    <Show when={online() && canReport() && online()!.me?.role !== "owner"}>
      <button class="link-btn" data-testid="prj-report-project" onClick={() => openReport({ kind: "project", label: online()!.name })}>
        ⚑ {tt("mod.reportProject")}
      </button>
    </Show>
  );
}
