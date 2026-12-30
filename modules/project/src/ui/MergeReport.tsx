import { For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { openFile } from "@app/docfiles/documents.ts";
import type { DocIssue } from "../engine/index.ts";
import { mergeReport, setMergeReport } from "./merge-check.ts";
import { fullPath } from "./store.ts";
import { tt, type ProjectKey } from "./texts.ts";

/** « Documents en erreur après fusion »: what the check after a merge found (merge-check.ts), per document. */

const issueText = (i: DocIssue): string =>
  tt(`merge.code.${i.code}` as ProjectKey)
    .replace("{item}", i.itemId ?? "")
    .replace("{target}", i.target ?? "")
    .replace("{field}", i.field ?? "")
    .replace("{file}", i.file ?? "");

export function MergeReport() {
  const close = () => setMergeReport(null);
  return (
    <Show when={mergeReport()}>
      {(list) => (
        <Portal>
          <div class="dialog-backdrop" onClick={close}>
            <div
              class="dialog prj-merge-report"
              role="dialog"
              aria-modal="true"
              aria-label={tt("merge.title")}
              data-testid="prj-merge-report"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") close();
              }}
            >
              <h2>{tt("merge.title")}</h2>
              <p class="prj-hint">{tt("merge.legend")}</p>
              <ul class="prj-merge-docs">
                <For each={list()}>
                  {(d) => (
                    <li data-testid="prj-merge-doc">
                      <strong>{d.name}</strong> <span class="prj-hint">{d.path}</span>
                      <Show when={d.issues.some((i) => i.blocking)}>
                        <div class="prj-hint warn">{tt("merge.notRebuilt")}</div>
                      </Show>
                      <ul>
                        <For each={d.issues}>{(i) => <li class={i.blocking ? "warn" : ""}>{issueText(i)}</li>}</For>
                        <For each={d.failures}>
                          {(f) => (
                            <li>
                              {tt("merge.feature").replace("{name}", f.name)} — {f.error}
                            </li>
                          )}
                        </For>
                      </ul>
                      <Show when={!d.issues.some((i) => i.blocking)}>
                        <div class="prj-actions">
                          <button class="btn" onClick={() => void openFile(fullPath(d.path))}>
                            {tt("merge.open")}
                          </button>
                        </div>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
              <div class="prj-actions">
                <button class="btn primary" onClick={close}>
                  {tt("merge.close")}
                </button>
              </div>
            </div>
          </div>
        </Portal>
      )}
    </Show>
  );
}
