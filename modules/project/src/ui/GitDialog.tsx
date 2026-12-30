import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { docFs } from "@app/docfiles/fs.ts";
import { shortId } from "../engine/index.ts";
import {
  abortPull,
  cloneRepo,
  commit,
  continueAfterConflicts,
  exportGitZip,
  gitSyncAvailable,
  gitView,
  gitWorking,
  initRepo,
  keepHeavy,
  loadGit,
  pullRepo,
  pushRepo,
  resolveConflict,
  setKeepHeavy,
  setRemote,
  unfoldInFolder,
  unsavedCount,
} from "./git-store.ts";
import { busy, isOnline, project } from "./store.ts";
import { ForgePanel } from "./ForgePanel.tsx";
import { loadSsh, SshKey } from "./SshKey.tsx";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Project git (dialog of the Project panel): documents unfolded into readable JSON for git, export as a zip, and on the
 * desktop the repository itself (commit with the member's name, remote, pull, push, conflicts per document and
 * feature, history with the published versions each commit carries).
 */

const [open, setOpen] = createSignal(false);

export function openGit(): void {
  setOpen(true);
  void loadGit();
  void loadSsh();
}

const PARTS = ["document", "features", "components", "mates", "parameters", "interfaces", "references", "manifest", "reservation", "project", "file"] as const;
const partLabel = (part: string): string => (part === "badges" ? tt("badge.title") : (PARTS as readonly string[]).includes(part) ? tt(`git.part.${part}` as ProjectKey) : part);

export function GitDialog() {
  const [message, setMessage] = createSignal("");
  const [url, setUrl] = createSignal("");
  const close = () => setOpen(false);
  const disabled = () => busy() || gitWorking();
  const v = gitView;
  return (
    <Show when={open() && project()}>
      <Portal>
        <div class="dialog-backdrop" onClick={close}>
          <div
            class="dialog prj-git-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={tt("git.title")}
            data-testid="prj-git"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <h2>
              {tt("git.title")} — {project()!.name}
            </h2>
            <p class="prj-hint">{tt("git.legend")}</p>

            <h4>{tt("git.format")}</h4>
            <label class="check">
              <input type="checkbox" checked={keepHeavy()} onChange={(e) => setKeepHeavy(e.currentTarget.checked)} />
              {tt("git.keepHeavy")}
            </label>
            <Show when={unsavedCount() > 0}>
              <p class="prj-hint warn">{tt("git.unsaved").replace("{n}", String(unsavedCount()))}</p>
            </Show>
            <div class="prj-actions">
              <Show when={docFs.kind !== "snapshot"}>
                <button class="btn" disabled={disabled()} onClick={() => void unfoldInFolder()}>
                  {tt("git.unfold")}
                </button>
              </Show>
              <button class="btn" disabled={disabled()} onClick={() => void exportGitZip()}>
                {tt("git.exportZip")}
              </button>
            </div>

            <h4>{tt("git.repo")}</h4>
            <Show when={gitSyncAvailable()} fallback={<p class="prj-hint" data-testid="prj-git-web">{tt("git.webOnly")}</p>}>
              <Show when={!isOnline()} fallback={<p class="prj-hint">{tt("git.onlineProject")}</p>}>
                <Show when={v().available} fallback={<p class="prj-hint warn">{tt("git.notFound")}</p>}>
                  <Show
                    when={v().repo}
                    fallback={
                      <div class="prj-actions">
                        <button class="btn primary" disabled={disabled()} onClick={() => void initRepo()}>
                          {tt("git.init")}
                        </button>
                      </div>
                    }
                  >
                    <p class="prj-hint">
                      {tt("git.branch")} <strong>{v().status?.branch}</strong>
                      <Show when={v().status?.upstream}>
                        {" "}
                        ↑{v().status!.ahead} ↓{v().status!.behind}
                      </Show>{" "}
                      · {tt("git.changes").replace("{n}", String(v().status?.files.length ?? 0))}
                    </p>

                    <Show when={v().conflicts.length}>
                      <div class="prj-git-conflicts" data-testid="prj-git-conflicts">
                        <p class="prj-hint warn">{tt("git.conflicts").replace("{n}", String(v().conflicts.length))}</p>
                        <ul>
                          <For each={v().conflicts}>
                            {(c) => (
                              <li>
                                <strong>{c.docName ?? c.path}</strong> — {partLabel(c.part)}
                                <Show when={c.itemId}> {c.itemId}</Show>
                                <Show when={c.part === "reservation"}>
                                  <div class="prj-hint">{tt("git.reservationTaken")}</div>
                                </Show>
                                <div class="prj-hint">{c.path}</div>
                                <div class="prj-actions">
                                  <button class="btn" disabled={disabled()} onClick={() => void resolveConflict(c.path, "mine")}>
                                    {tt("git.keepMine")}
                                  </button>
                                  <button class="btn" disabled={disabled()} onClick={() => void resolveConflict(c.path, "theirs")}>
                                    {tt("git.keepTheirs")}
                                  </button>
                                </div>
                              </li>
                            )}
                          </For>
                        </ul>
                      </div>
                    </Show>
                    <div class="prj-actions">
                      <button class="btn" disabled={disabled() || v().conflicts.length > 0} onClick={() => void continueAfterConflicts()} hidden={!v().status?.conflicts.length && !v().conflicts.length}>
                        {tt("git.continue")}
                      </button>
                      <button class="link-btn" disabled={disabled()} onClick={() => void abortPull()} hidden={!v().status?.conflicts.length && !v().conflicts.length}>
                        {tt("git.abort")}
                      </button>
                    </div>

                    <input type="text" aria-label={tt("git.message")} placeholder={tt("git.message")} value={message()} onInput={(e) => setMessage(e.currentTarget.value)} />
                    <div class="prj-actions">
                      <button
                        class="btn primary"
                        disabled={disabled() || v().conflicts.length > 0}
                        onClick={() => void commit(message().trim() || tt("git.defaultMessage")).then((ok) => ok && setMessage(""))}
                      >
                        {tt("git.commit")}
                      </button>
                    </div>

                    <label class="prj-field">
                      {tt("git.remote")}
                      <input type="text" placeholder="https://github.com/… · git@gitlab.com:…" value={url() || v().remote} onInput={(e) => setUrl(e.currentTarget.value)} />
                    </label>
                    <p class="prj-hint">{tt("git.credentials")}</p>
                    <div class="prj-actions">
                      <button class="btn" disabled={disabled() || !url().trim() || url().trim() === v().remote} onClick={() => void setRemote(url())}>
                        {tt("git.link")}
                      </button>
                      <button class="btn" disabled={disabled() || !v().remote || v().conflicts.length > 0} title={tt("git.pullTitle")} onClick={() => void pullRepo("ff-only")}>
                        {tt("git.pull")}
                      </button>
                      <button class="btn" disabled={disabled() || !v().remote || v().conflicts.length > 0} title={tt("git.rebaseTitle")} onClick={() => void pullRepo("rebase")}>
                        {tt("git.pullRebase")}
                      </button>
                      <button class="btn" disabled={disabled() || !v().remote || v().conflicts.length > 0} onClick={() => void pushRepo()}>
                        {tt("git.push")}
                      </button>
                    </div>
                    <SshKey remote={url().trim() || v().remote} />

                    <h4>{tt("git.history")}</h4>
                    <ul class="prj-git-log" data-testid="prj-git-log">
                      <For each={v().log} fallback={<li class="prj-hint">{tt("git.noCommit")}</li>}>
                        {(c) => (
                          <li title={c.hash}>
                            <code>{shortId(c.hash)}</code> {c.subject}
                            <span class="prj-hint">
                              {" "}
                              — {c.author}, {c.date.slice(0, 10)}
                            </span>
                            <Show when={c.versions.length}>
                              <span class="prj-chip" title={c.versions.map((x) => `${x.docId} ${shortId(x.version)}`).join("\n")}>
                                {tt("git.versions").replace("{n}", String(c.versions.length))}
                              </span>
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                </Show>
              </Show>
            </Show>
            <ForgePanel />
            <div class="prj-actions">
              <button class="btn" onClick={close}>
                {tt("git.close")}
              </button>
            </div>
          </div>
        </div>
      </Portal>
    </Show>
  );
}

/** "Open a git repository…" of the panel without a project (desktop): clone, then open as a project. */
export function CloneRepo() {
  const [url, setUrl] = createSignal("");
  const [show, setShow] = createSignal(false);
  return (
    <Show when={gitSyncAvailable()}>
      <div class="prj-online">
        <button class="link-btn" aria-expanded={show()} onClick={() => setShow(!show())}>
          {tt("git.openRepo")}
        </button>
        <Show when={show()}>
          <input type="text" aria-label={tt("git.cloneUrl")} placeholder="https://github.com/… · git@gitlab.com:…" value={url()} onInput={(e) => setUrl(e.currentTarget.value)} />
          <p class="prj-hint">{tt("git.cloneHint")}</p>
          <div class="prj-actions">
            <button class="btn primary" disabled={busy() || gitWorking() || !url().trim()} onClick={() => void cloneRepo(url())}>
              {tt("git.clone")}
            </button>
          </div>
        </Show>
      </div>
    </Show>
  );
}
