import { createSignal } from "solid-js";
import { backend, currentUser, errorText, online, pull, setMessage } from "./store.ts";
import {
  banOnline,
  getModeration,
  OnlineError,
  reportOnline,
  resolveReportOnline,
  ServerProjectBackend,
  setHiddenOnline,
  unbanOnline,
  type ModerationPanel,
  type OnlineModeration,
  type ReportKind,
  type ReportReason,
} from "./server-backend.ts";
import { commentIsHidden, pageIsHidden } from "./moderation-text.ts";
import { tt } from "./texts.ts";

/**
 * Reports and bans in the online projects (lot 11), for the panel and the AI tools: report a member, a comment, a page,
 * a change request or the project; for the managers (owner and maintainers; official project: its owner and the
 * designated moderators; the cadycam moderation), the list of the reports, ban / unban, hide / show. The server decides
 * and refuses (403 `banned`, `forbidden`…); every action answers `{ ok, code, message }` so the AI tools say why.
 */

export type ModResult<T = true> = { ok: true; value: T } | { ok: false; code: string; message: string };

/** What a report points to, with words for the dialog. */
export interface ReportTarget {
  kind: ReportKind;
  /** Member name, comment id, page id, `<docId>:<branch>`; absent for the project. */
  key?: string;
  /** What the dialog shows (name, first words, title). */
  label: string;
  /** Name of its author in the project. */
  author?: string;
}

export const moderation = (): OnlineModeration | undefined => online()?.moderation;
export const canModerate = (): boolean => !!moderation()?.canModerate;
export const bannedInfo = () => moderation()?.banned ?? null;
export const isCommentHidden = (c: { id: string; author: string; hidden?: boolean }): boolean => commentIsHidden(moderation(), c);
export const isPageHidden = (p: { id: string; author: string; doc?: string }): boolean => pageIsHidden(moderation(), p);
/** Reports can be sent: an online project, an account, not banned. */
export const canReport = (): boolean => backend() instanceof ServerProjectBackend && !bannedInfo();

const [modBusy, setModBusy] = createSignal(false);
export { modBusy };

async function attempt<T>(fn: (b: ServerProjectBackend) => Promise<T>): Promise<ModResult<T>> {
  const b = backend();
  if (!(b instanceof ServerProjectBackend)) return { ok: false, code: "not-online", message: tt("mod.notOnline") };
  setModBusy(true);
  try {
    return { ok: true, value: await fn(b) };
  } catch (e) {
    const message = errorText(e);
    setMessage(message);
    return { ok: false, code: e instanceof OnlineError ? e.code : ((e as { code?: string })?.code ?? "error"), message };
  } finally {
    setModBusy(false);
  }
}

// --- Report dialog ------------------------------------------------------------------------------------------------------------------

const [reportTarget, setReportTarget] = createSignal<ReportTarget | null>(null);
export { reportTarget };
export const openReport = (t: ReportTarget): void => {
  setReportTarget(t);
};
export const closeReport = (): void => {
  setReportTarget(null);
};

/** Sends a report; the status bar says so (already reported: said too). */
export async function sendReport(t: ReportTarget, reason: ReportReason, details = ""): Promise<ModResult<{ alreadyReported: boolean; hidden: boolean }>> {
  const r = await attempt((b) => reportOnline(b.api, b.id, { kind: t.kind, ...(t.key !== undefined ? { target: t.key } : {}), reason, details: details.trim() }));
  if (!r.ok) return r;
  setMessage(tt(r.value.alreadyReported ? "mod.alreadyReported" : "mod.reported"));
  if (r.value.hidden) void pull();
  return { ok: true, value: { alreadyReported: r.value.alreadyReported, hidden: r.value.hidden } };
}

// --- Managers -----------------------------------------------------------------------------------------------------------------------

const [panel, setPanel] = createSignal<ModerationPanel | null>(null);
export { panel };

/** Reads the reports, bans, hidden contents and journal of the project (managers). */
export async function loadModeration(): Promise<ModResult<ModerationPanel>> {
  const r = await attempt((b) => getModeration(b.api, b.id));
  if (r.ok) setPanel(r.value);
  return r;
}

/** After a decision: the panel and the project (hidden contents, members) read again. */
async function after(): Promise<void> {
  await pull();
  if (canModerate()) await loadModeration();
}

export async function resolveReport(reportId: string, status: "dismissed" | "actioned"): Promise<ModResult> {
  const r = await attempt((b) => resolveReportOnline(b.api, b.id, reportId, status));
  if (!r.ok) return r;
  await after();
  return { ok: true, value: true };
}

/** Account to ban: its id, or its name in the project. */
export interface BanTarget {
  userId?: string;
  name: string;
  /** Report this ban answers (closed as acted upon). */
  report?: string;
}

export async function banMember(t: BanTarget, reason: string, days: number | null, hideContent: boolean): Promise<ModResult> {
  const r = await attempt((b) =>
    banOnline(b.api, b.id, { ...(t.userId ? { userId: t.userId } : { name: t.name }), reason, ...(days ? { days } : {}), hideContent, ...(t.report ? { report: t.report } : {}) }),
  );
  if (!r.ok) return r;
  setMessage(tt("mod.bannedMsg").replace("{name}", t.name));
  await after();
  return { ok: true, value: true };
}

export async function unbanMember(userId: string, name: string): Promise<ModResult> {
  const r = await attempt((b) => unbanOnline(b.api, b.id, userId));
  if (!r.ok) return r;
  setMessage(tt("mod.unbannedMsg").replace("{name}", name));
  await after();
  return { ok: true, value: true };
}

export async function setContentHidden(kind: "comment" | "page", key: string, hidden: boolean): Promise<ModResult> {
  const r = await attempt((b) => setHiddenOnline(b.api, b.id, kind, key, hidden));
  if (!r.ok) return r;
  setMessage(tt(hidden ? "mod.hiddenMsg" : "mod.shownMsg"));
  await after();
  return { ok: true, value: true };
}

// --- Ban dialog (confirmation) ------------------------------------------------------------------------------------------------------

const [banTarget, setBanTarget] = createSignal<BanTarget | null>(null);
export { banTarget };
/** Asks for the reason, the length and « hide contents » before banning (never oneself). */
export const openBan = (t: BanTarget): void => {
  if (t.name === currentUser()) return;
  setBanTarget(t);
};
export const closeBan = (): void => {
  setBanTarget(null);
};

/** User id of a member of the online project, by name (managers see the ids). */
export const userIdOf = (name: string): string | undefined => online()?.members.find((m) => m.name === name)?.userId;
