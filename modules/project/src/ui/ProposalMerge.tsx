import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { DocIssue, MergeConflict, MergeSide } from "../engine/index.ts";
import { acceptWithPull } from "./forge-store.ts";
import { busy, proposalMerge, requests, setProposalMerge, updateRequest, type ProposalMerge } from "./store.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * « Mettre à jour la proposition »: the conflicts of the merge of the official version into a proposal (merge.ts), one
 * choice each (keep the official version / keep the proposal), and the problems of the merged document; nothing is
 * published before « Apply », « Cancel » leaves everything as it was.
 */

const issueText = (i: DocIssue): string =>
  tt(`merge.code.${i.code}` as ProjectKey)
    .replace("{item}", i.itemId ?? "")
    .replace("{target}", i.target ?? "")
    .replace("{field}", i.field ?? "")
    .replace("{file}", i.file ?? "");

const conflictText = (c: MergeConflict): string => `${tt(`upd.kind.${c.kind}` as ProjectKey)} « ${c.label} » — ${tt(`upd.reason.${c.reason}` as ProjectKey)}`;

function Body(p: { m: ProposalMerge }) {
  const [choices, setChoices] = createSignal<Record<string, MergeSide>>({ ...p.m.choices });
  const missing = () => p.m.conflicts.filter((c) => !choices()[c.key]).length;
  const close = () => setProposalMerge(null);
  const apply = async () => {
    const m = p.m;
    close();
    const done = await updateRequest(m.docId, m.branch, { choices: choices(), confirmed: m.issues, accept: m.accept });
    if (done !== "updated" || !m.accept) return;
    const r = requests().find((x) => x.docId === m.docId && x.branch === m.branch);
    if (r && !r.mainMoved) await acceptWithPull(r);
  };
  return (
    <div class="dialog-backdrop" onClick={close}>
      <div
        class="dialog prj-merge-report prj-update-merge"
        role="dialog"
        aria-modal="true"
        aria-label={tt("upd.title")}
        data-testid="prj-update-dialog"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") close();
        }}
      >
        <h2>
          {tt("upd.title")} — {p.m.docName}
        </h2>
        <Show when={p.m.conflicts.length}>
          <p class="prj-hint">{tt("upd.legend")}</p>
          <ul class="prj-merge-docs">
            <For each={p.m.conflicts}>
              {(c) => (
                <li data-testid="prj-update-conflict" data-key={c.key}>
                  <div>{conflictText(c)}</div>
                  <label class="check">
                    <input type="radio" name={c.key} checked={choices()[c.key] === "ours"} onChange={() => setChoices({ ...choices(), [c.key]: "ours" })} data-testid="prj-update-ours" />
                    {tt("upd.keepOurs")}
                  </label>{" "}
                  <label class="check">
                    <input type="radio" name={c.key} checked={choices()[c.key] === "theirs"} onChange={() => setChoices({ ...choices(), [c.key]: "theirs" })} data-testid="prj-update-theirs" />
                    {tt("upd.keepTheirs")}
                  </label>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={p.m.issues.length}>
          <p class="prj-hint warn">{tt("upd.issues")}</p>
          <ul data-testid="prj-update-issues">
            <For each={p.m.issues}>{(i) => <li class={i.blocking ? "warn" : ""}>{issueText(i)}</li>}</For>
          </ul>
        </Show>
        <div class="prj-actions">
          <button class="btn primary" data-testid="prj-update-apply" disabled={busy() || missing() > 0} title={missing() ? tt("upd.missing").replace("{n}", String(missing())) : ""} onClick={() => void apply()}>
            {p.m.accept ? tt("upd.applyAccept") : tt("upd.apply")}
          </button>
          <button class="btn" data-testid="prj-update-cancel" onClick={close}>
            {tt("upd.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ProposalMergeDialog() {
  return (
    <Show when={proposalMerge()} keyed>
      {(m) => (
        <Portal>
          <Body m={m} />
        </Portal>
      )}
    </Show>
  );
}
