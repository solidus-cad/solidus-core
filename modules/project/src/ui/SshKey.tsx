import { createSignal, Show } from "solid-js";
import { invokeDesktop, isDesktop, openExternal } from "@app/desktop.ts";
import { setMessage } from "@app/store.ts";
import { currentUser, errorText } from "./store.ts";
import { keySettingsUrl, sshConfigBlock, sshRemote, sshVerdict, type SshVerdict } from "./git-setup.ts";
import { tt } from "./texts.ts";

/**
 * « SSH key » of the git dialog (desktop): the key the system ssh would use, a new one made by `ssh-keygen` when there
 * is none (`~/.ssh/id_ed25519_cadycam`, never over an existing file), its public key to paste on the forge or the NAS,
 * a connection test, and — only on a click, the lines shown first — a `Host` block of `~/.ssh/config` for that key.
 * The commands are in apps/desktop/src-tauri/src/ssh.rs; the private key never leaves `~/.ssh`.
 */

interface SshStatus {
  ssh: boolean;
  keygen: boolean;
  cadycamKey: boolean;
  defaultKey: boolean;
  keyFile: string | null;
  publicKey: string | null;
}

const [status, setStatus] = createSignal<SshStatus | null>(null);
const [test, setTest] = createSignal<{ host: string; verdict: SshVerdict; output: string } | null>(null);
const [working, setWorking] = createSignal(false);

/** Reads which key ssh would use (dialog opened). */
export async function loadSsh(): Promise<void> {
  if (!isDesktop) return;
  setStatus(await invokeDesktop<SshStatus>("ssh_status").catch(() => null));
}

const keyComment = (): string => `${currentUser().normalize("NFD").replace(/[^A-Za-z0-9._+-]+/g, "-").replace(/^[-.]+|-+$/g, "").slice(0, 80) || "member"}@cadycam`;

async function busyRun(fn: () => Promise<void>): Promise<void> {
  if (working()) return;
  setWorking(true);
  try {
    await fn();
  } catch (e) {
    setMessage(errorText(e));
  } finally {
    setWorking(false);
  }
}

/** Shown when the remote is an ssh address, or when this computer has no key yet. */
export function SshKey(p: { remote: string }) {
  const [confirm, setConfirm] = createSignal(false);
  const remote = () => sshRemote(p.remote);
  const s = status;
  const shown = () => isDesktop && !!s() && (!!remote() || (!s()!.cadycamKey && !s()!.defaultKey));
  const create = () =>
    busyRun(async () => {
      await invokeDesktop<string>("ssh_create_key", { comment: keyComment() });
      setMessage(tt("ssh.created"));
      await loadSsh();
    });
  const copy = () =>
    void navigator.clipboard
      .writeText(s()?.publicKey ?? "")
      .then(() => setMessage(tt("ssh.copied")))
      .catch((e) => setMessage(errorText(e)));
  const runTest = () =>
    busyRun(async () => {
      const r = remote();
      if (!r) return;
      const out = await invokeDesktop<{ code: number; output: string }>("ssh_test", { user: r.user, host: r.host, port: r.port });
      setTest({ host: r.host, verdict: sshVerdict(out.code, out.output), output: out.output });
    });
  const useKey = () =>
    busyRun(async () => {
      const r = remote();
      if (!r) return;
      const added = await invokeDesktop<boolean>("ssh_use_key", { host: r.host });
      setConfirm(false);
      setMessage(tt(added ? "ssh.useKeyDone" : "ssh.useKeyExists").replace("{host}", r.host));
    });
  const verdictText = (t: { host: string; verdict: SshVerdict }) =>
    tt(t.verdict === "ok" ? "ssh.ok" : t.verdict === "denied" ? "ssh.denied" : t.verdict === "host-key" ? "ssh.hostKey" : t.verdict === "unreachable" ? "ssh.unreachable" : "ssh.unknown").replace("{host}", t.host);
  return (
    <Show when={shown()}>
      <div class="prj-ssh" data-testid="prj-git-ssh">
        <h4>{tt("ssh.title")}</h4>
        <Show when={s()!.ssh && s()!.keygen} fallback={<p class="prj-hint warn">{tt("ssh.missing")}</p>}>
          <Show
            when={s()!.publicKey}
            fallback={
              <>
                <p class="prj-hint">{tt("ssh.none")}</p>
                <div class="prj-actions">
                  <button class="btn primary" disabled={working()} onClick={() => void create()}>
                    {tt("ssh.create")}
                  </button>
                </div>
              </>
            }
          >
            <p class="prj-hint">{tt("ssh.using").replace("{file}", s()!.keyFile ?? "")}</p>
            <label class="prj-field">
              {tt("ssh.public")}
              <textarea readOnly rows={3} value={s()!.publicKey!} onFocus={(e) => e.currentTarget.select()} />
            </label>
            <div class="prj-actions">
              <button class="btn" onClick={copy}>
                {tt("ssh.copy")}
              </button>
              <Show when={remote() && keySettingsUrl(remote()!.host)}>
                {(url) => (
                  <button class="link-btn" onClick={() => openExternal(url())}>
                    {tt("ssh.openSettings").replace("{host}", remote()!.host)}
                  </button>
                )}
              </Show>
            </div>
            <p class="prj-hint">{tt("ssh.where")}</p>
          </Show>
          <Show when={remote()}>
            {(r) => (
              <>
                <div class="prj-actions">
                  <button class="btn" disabled={working()} onClick={() => void runTest()}>
                    {tt("ssh.test")}
                  </button>
                  <Show when={s()!.cadycamKey}>
                    <button class="link-btn" disabled={working()} onClick={() => setConfirm(!confirm())}>
                      {tt("ssh.useKey").replace("{host}", r().host)}
                    </button>
                  </Show>
                </div>
                <Show when={confirm()}>
                  <p class="prj-hint">{tt("ssh.useKeyHint")}</p>
                  <pre class="prj-ssh-config">{sshConfigBlock(r().host)}</pre>
                  <div class="prj-actions">
                    <button class="btn primary" disabled={working()} onClick={() => void useKey()}>
                      {tt("ssh.useKeyConfirm")}
                    </button>
                    <button class="link-btn" onClick={() => setConfirm(false)}>
                      {tt("ssh.cancel")}
                    </button>
                  </div>
                </Show>
                <Show when={test()?.host === r().host ? test() : null}>
                  {(t) => (
                    <div data-testid="prj-git-ssh-test">
                      <p class={t().verdict === "ok" ? "prj-hint" : "prj-hint warn"}>{verdictText(t())}</p>
                      <Show when={t().verdict !== "ok" && t().output}>
                        <pre class="prj-ssh-config">{t().output}</pre>
                      </Show>
                    </div>
                  )}
                </Show>
              </>
            )}
          </Show>
        </Show>
      </div>
    </Show>
  );
}
