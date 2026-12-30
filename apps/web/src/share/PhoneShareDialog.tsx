import { createMemo, createSignal, For, Show } from "solid-js";
import { t, uiLang } from "../i18n.ts";
import { closePhoneDialog, deleteShare, importPhoneComments, phoneDialog, recentShares, validShare } from "./phone.ts";
import { shareLink, type RecentShare } from "./format.ts";
import { encodeQr, qrSvgPath } from "./qr.ts";

/**
 * Dialog of File › Send to phone…: QR code of the link (key in the fragment), expiry, copy, deletion, comments received;
 * below, the other shares still alive sent from this computer.
 */
export function PhoneShareDialog() {
  return (
    <Show when={phoneDialog()}>
      {(d) => <Body selected={d().id} />}
    </Show>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(uiLang(), { dateStyle: "medium", timeStyle: "short" });

function Body(props: { selected: string | null }) {
  const [current, setCurrent] = createSignal<string | null>(props.selected);
  const [busy, setBusy] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const list = () => recentShares().filter(validShare);
  const share = () => list().find((s) => s.id === current()) ?? null;
  const link = createMemo(() => (share() ? shareLink(share()!.id, share()!.key) : ""));
  const qr = createMemo(() => {
    if (!link()) return null;
    const mods = encodeQr(link(), "M");
    return { size: mods.length + 8, path: qrSvgPath(mods, 4) };
  });
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard refused: the link stays selectable in the field.
    }
  };
  const remove = (s: RecentShare) =>
    run(async () => {
      if (!confirm(t("phone.confirmDelete").replace("{name}", s.name))) return;
      await deleteShare(s);
      if (current() === s.id) setCurrent(null);
    });

  return (
    <div class="dialog-backdrop" onClick={() => !busy() && closePhoneDialog()}>
      <div
        class="dialog phone-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("phone.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") closePhoneDialog();
        }}
      >
        <h2>{t("phone.title")}</h2>
        <Show when={share()} fallback={<p class="phone-note">{list().length ? t("phone.pick") : t("phone.none")}</p>}>
          {(s) => (
            <div class="phone-main">
              <Show when={qr()}>
                {(q) => (
                  <svg class="phone-qr" viewBox={`0 0 ${q().size} ${q().size}`} role="img" aria-label={t("phone.qrAlt")} shape-rendering="crispEdges">
                    <rect width={q().size} height={q().size} fill="#fff" />
                    <path d={q().path} fill="#000" />
                  </svg>
                )}
              </Show>
              <div class="phone-info">
                <strong>{s().name}</strong>
                <p class="phone-note">{t("phone.scan")}</p>
                <p class="phone-note">{t("phone.expires").replace("{date}", when(s().expiresAt))}</p>
                <div class="phone-link">
                  <input type="text" readOnly value={link()} onFocus={(e) => e.currentTarget.select()} aria-label={t("phone.link")} />
                  <button class="btn" onClick={() => void copy()}>
                    {copied() ? t("phone.copied") : t("phone.copy")}
                  </button>
                </div>
                <p class="phone-note small">{t("phone.e2e")}</p>
                <div class="phone-actions">
                  <button class="btn" disabled={busy()} onClick={() => void run(() => importPhoneComments(s()))}>
                    {t("phone.comments")}
                  </button>
                  <button class="btn danger" disabled={busy()} onClick={() => void remove(s())}>
                    {t("phone.deleteNow")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </Show>
        <Show when={list().some((s) => s.id !== current())}>
          <h3>{t("phone.recent")}</h3>
          <ul class="phone-recent">
            <For each={list().filter((s) => s.id !== current())}>
              {(s) => (
                <li>
                  <button class="link-btn" onClick={() => setCurrent(s.id)}>
                    {s.name}
                  </button>
                  <span class="phone-note small">{t("phone.expires").replace("{date}", when(s.expiresAt))}</span>
                  <button class="btn small" disabled={busy()} onClick={() => void run(() => importPhoneComments(s))}>
                    {t("phone.comments")}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <div class="dialog-actions">
          <button class="btn" disabled={busy()} onClick={closePhoneDialog}>
            {t("ws.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
