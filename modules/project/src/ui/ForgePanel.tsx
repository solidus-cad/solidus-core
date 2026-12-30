import { createSignal, For, onMount, Show } from "solid-js";
import { isDesktop } from "@app/desktop.ts";
import { forgeName, type ForgeKind } from "../engine/index.ts";
import {
  canSetForge,
  decideRemote,
  forgeBusy,
  forgeError,
  forgeLfs,
  forgeLogin,
  forgeRemote,
  forgeRemoteOnly,
  forgeRepo,
  forgeSettings,
  forgeTokenWhere,
  forgetForgeToken,
  loadForge,
  setForgeSettings,
  setForgeToken,
  syncForge,
} from "./forge-store.ts";
import { project } from "./store.ts";
import { tt } from "./texts.ts";

/**
 * Forge section (GitHub, Gitea, Forgejo, Codeberg) of the « Projet git » dialog (level 2): forge of the remote, the user's token, what the forge is used
 * for (owner and admins), LFS, open pull requests not pulled yet. Shown on the web too: the API needs no git.
 */
export function ForgePanel() {
  const [token, setToken] = createSignal("");
  const [host, setHost] = createSignal(project()?.settings.forge?.host ?? "");
  const [kind, setKind] = createSignal<ForgeKind>(project()?.settings.forge?.kind ?? "github");
  const kindSelect = (value: ForgeKind, onPick: (k: ForgeKind) => void) => (
    <select data-testid="prj-forge-kind" aria-label={tt("forge.kind")} value={value} disabled={!canSetForge() || forgeBusy()} onChange={(e) => onPick(e.currentTarget.value as ForgeKind)}>
      <option value="github">{tt("forge.kindGithub")}</option>
      <option value="gitea">{tt("forge.kindGitea")}</option>
    </select>
  );
  /** Self-hosted forge named in the settings (its type can be changed); github.com and codeberg.org are known. */
  const customHost = () => !!forgeRepo() && forgeSettings().host === forgeRepo()!.host;
  onMount(() => void loadForge());
  const s = forgeSettings;
  const toggle = (key: "pullRequests" | "comments" | "issues", label: string) => (
    <label class="check">
      <input type="checkbox" data-testid={`prj-forge-${key}`} checked={s()[key]} disabled={!canSetForge() || forgeBusy()} onChange={(e) => void setForgeSettings({ [key]: e.currentTarget.checked })} />
      {label}
    </label>
  );
  return (
    <section class="prj-forge" data-testid="prj-forge">
      <h4>{tt("forge.title")}</h4>
      <Show when={forgeRemote()} fallback={<p class="prj-hint">{tt("forge.noRemote")}</p>}>
        <Show
          when={forgeRepo()}
          fallback={
            <>
              <p class="prj-hint">{tt("forge.unknown")}</p>
              <Show when={canSetForge()}>
                <div class="prj-row">
                  <input type="text" data-testid="prj-forge-host" aria-label={tt("forge.host")} placeholder={tt("forge.host")} value={host()} onInput={(e) => setHost(e.currentTarget.value)} />
                  {kindSelect(kind(), setKind)}
                  <button class="btn" data-testid="prj-forge-set-host" disabled={forgeBusy() || !host().trim()} onClick={() => void setForgeSettings({ host: host().trim(), kind: kind() }).then(() => loadForge())}>
                    {tt("forge.setHost")}
                  </button>
                </div>
              </Show>
            </>
          }
        >
          <p class="prj-hint">
            <a href={forgeRepo()!.web} target="_blank" rel="noreferrer noopener">
              {forgeRepo()!.owner}/{forgeRepo()!.repo}
            </a>{" "}
            · {forgeName(forgeRepo())}
            <Show when={forgeLogin()}> · {tt("forge.as").replace("{login}", forgeLogin()!)}</Show>
          </p>
          <Show when={customHost() && canSetForge()}>
            <div class="prj-row">
              {tt("forge.kind")} {kindSelect(forgeRepo()!.kind, (k) => void setForgeSettings({ kind: k }).then(() => forgetForgeToken()).then(() => loadForge()))}
            </div>
          </Show>
          <Show
            when={forgeTokenWhere()}
            fallback={
              <>
                <p class="prj-hint">{tt(forgeRepo()!.kind === "gitea" ? "forge.tokenHelpGitea" : "forge.tokenHelp")}</p>
                <div class="prj-row">
                  <input type="password" autocomplete="off" data-testid="prj-forge-token" aria-label={tt("forge.token")} placeholder={tt("forge.token")} value={token()} onInput={(e) => setToken(e.currentTarget.value)} />
                  <button class="btn primary" data-testid="prj-forge-connect" disabled={forgeBusy() || !token().trim()} onClick={() => void setForgeToken(token()).then((ok) => ok && setToken(""))}>
                    {tt("forge.connect")}
                  </button>
                </div>
              </>
            }
          >
            <p class="prj-hint">{tt(forgeTokenWhere() === "keyring" ? "forge.inKeyring" : "forge.inSession")}</p>
            <div class="prj-row">
              <button class="btn" data-testid="prj-forge-sync" disabled={forgeBusy()} onClick={() => void syncForge()}>
                {tt("forge.sync")}
              </button>
              <button class="link-btn" disabled={forgeBusy()} onClick={() => void forgetForgeToken()}>
                {tt("forge.forget")}
              </button>
            </div>
          </Show>
          {toggle("pullRequests", tt("forge.optPulls"))}
          {toggle("comments", tt("forge.optComments"))}
          {toggle("issues", tt("forge.optIssues"))}
          <Show when={s().issues && canSetForge()}>
            <details data-testid="prj-forge-logins">
              <summary>{tt("forge.logins")}</summary>
              <For each={project()?.members ?? []}>
                {(m) => (
                  <label class="prj-row">
                    {m.name}
                    <input
                      type="text"
                      aria-label={`${tt("forge.login")} ${m.name}`}
                      placeholder={tt("forge.login")}
                      value={s().logins?.[m.name] ?? ""}
                      onChange={(e) => {
                        const logins = { ...(s().logins ?? {}) };
                        const v = e.currentTarget.value.trim();
                        if (v) logins[m.name] = v;
                        else delete logins[m.name];
                        void setForgeSettings({ logins });
                      }}
                    />
                  </label>
                )}
              </For>
            </details>
          </Show>
          <Show when={!isDesktop}>
            <p class="prj-hint">{tt("forge.webNote")}</p>
          </Show>
          <Show when={forgeLfs().length}>
            <p class="prj-hint" data-testid="prj-forge-lfs">
              {tt("forge.lfs").replace("{list}", forgeLfs().join(", "))}
            </p>
          </Show>
          <Show when={forgeRemoteOnly().length}>
            <h5>{tt("forge.remoteOnly")}</h5>
            <ul class="prj-cr-list">
              <For each={forgeRemoteOnly()}>
                {(u) => (
                  <li class="prj-cr" data-testid="prj-forge-remote-pr">
                    <a href={u.pull.url} target="_blank" rel="noreferrer noopener">
                      #{u.pull.number} {u.pull.title}
                    </a>{" "}
                    <span class="prj-hint">{u.pull.author}</span>
                    <Show when={canSetForge()}>
                      <div class="prj-row">
                        <button class="btn primary" disabled={forgeBusy()} onClick={() => void decideRemote(u, true)}>
                          {tt("forge.merge")}
                        </button>
                        <button class="btn" disabled={forgeBusy()} onClick={() => void decideRemote(u, false)}>
                          {tt("forge.close")}
                        </button>
                      </div>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={forgeError()}>
            <p class="prj-hint warn" data-testid="prj-forge-error">
              {forgeError()}
            </p>
          </Show>
        </Show>
      </Show>
    </section>
  );
}
