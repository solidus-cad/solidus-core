import { createMemo, createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { FeatureStatus } from "@solidus-cad/sdk";
import { t, tx, type TKey } from "../i18n.ts";
import { kernelMessage } from "../kernelMessages.ts";
import { buildRecalcReport, readableRefName, type ReportEntry, type ReportFix } from "../recalcReport.ts";
import {
  definitionOf,
  deleteFeature,
  dropEditedRef,
  editFeature,
  onPartRecomputed,
  setMessage,
  setParamValue,
  setRollback,
  setState,
  state,
  toggleSuppress,
} from "../store.ts";
import "./RecalcReport.css";

/**
 * « Recompute report » panel: the features in error of the active part, their cause in plain words, the lost reference
 * and the corrections that can be applied in one click. Opened from the status bar (error count) or from the error badge
 * of a tree row.
 */

const [open, setOpen] = createSignal(false);
const [focus, setFocus] = createSignal<string | null>(null);
// Statuses with their codes (state.statuses only keeps the message).
const [statuses, setStatuses] = createSignal<readonly FeatureStatus[]>([]);
onPartRecomputed((r) => setStatuses(r.statuses));

export const recalcReportOpen = open;

/** Opens the report, scrolled to the feature `featureId` if given. */
export function openRecalcReport(featureId?: string): void {
  setFocus(featureId ?? null);
  setOpen(true);
  if (featureId) queueMicrotask(() => document.querySelector(`.rr-entry[data-feature="${CSS.escape(featureId)}"]`)?.scrollIntoView({ block: "nearest" }));
}

export function closeRecalcReport(): void {
  setOpen(false);
}

/** Codes explained in plain words (the others: the generic text; the kernel message follows). */
const CODES = new Set([
  "referenceLost",
  "sketchNotClosed",
  "sketchMissing",
  "planeMissing",
  "featureMissing",
  "booleanFailed",
  "filletFailed",
  "chamferFailed",
  "shellFailed",
  "upToFaceNotFound",
  "upToVertexNotFound",
  "zeroThickness",
  "zeroLength",
  "nonPositiveValue",
  "parameterInvalid",
  "parameterMissing",
  "bodyMissing",
  "wrongBodyKind",
  "unknownFeature",
  "kernelFailed",
]);
const codeText = (code: string): string => t((CODES.has(code) ? `rr.code.${code}` : "rr.code.failed") as TKey);

/** Fix put forward: the first one that corrects the feature itself. */
const MAIN = new Set<ReportFix["kind"]>(["reselect", "reduce", "editSketch", "edit"]);

function fixLabel(fix: ReportFix): string {
  switch (fix.kind) {
    case "reselect":
      return t(`rr.fix.reselect.${fix.refKind}` as TKey);
    case "reduce":
      return t(fix.param === "distance" ? "rr.fix.reduceDistance" : "rr.fix.reduceRadius").replace("{value}", fix.value);
    case "editSketch":
      return t("rr.fix.editSketch");
    case "goTo":
      return t("rr.fix.goTo").replace("{name}", state.doc.features.find((f) => f.id === fix.featureId)?.name ?? fix.featureId);
    case "edit":
      return t("rr.fix.edit");
    case "suppress":
      return t("rr.fix.suppress");
    case "delete":
      return t("rr.fix.delete");
    case "rollback":
      return t("rr.fix.rollback");
  }
}

function runFix(fix: ReportFix): void {
  switch (fix.kind) {
    case "reselect":
      editFeature(fix.featureId);
      if (state.editing?.featureId !== fix.featureId) return;
      dropEditedRef(fix.index, fix.group);
      setMessage(t(`rr.pick.${fix.refKind}` as TKey));
      setOpen(false);
      return;
    case "reduce":
      setParamValue(fix.featureId, fix.param, fix.value);
      return;
    case "editSketch":
      editFeature(fix.sketchId);
      setOpen(false);
      return;
    case "goTo":
      setState("activeFeatureId", fix.featureId);
      openRecalcReport(fix.featureId);
      return;
    case "edit":
      editFeature(fix.featureId);
      setOpen(false);
      return;
    case "suppress":
      toggleSuppress(fix.featureId);
      return;
    case "delete":
      deleteFeature(fix.featureId);
      return;
    case "rollback":
      setRollback(fix.index);
      return;
  }
}

function Entry(props: { entry: ReportEntry }) {
  const e = () => props.entry;
  const def = () => definitionOf(e().type);
  const lost = () => (e().code === "referenceLost" ? e().details : null);
  const groupLabel = () => {
    const g = lost()?.group;
    const spec = g ? def()?.refGroups?.find((x) => x.key === g) : undefined;
    return spec ? tx(spec.label) : null;
  };
  const cause = () => (e().causeId ? (state.doc.features.find((f) => f.id === e().causeId)?.name ?? e().causeId!) : null);
  return (
    <section class="rr-entry" data-feature={e().featureId} classList={{ focus: focus() === e().featureId }}>
      <div class="rr-head">
        <span class="rr-icon" aria-hidden="true">
          !
        </span>
        <button class="rr-name" title={t("rr.select")} onClick={() => setState("activeFeatureId", e().featureId)}>
          {e().name}
        </button>
        <Show when={def()}>{(d) => <span class="rr-type">{tx(d().label)}</span>}</Show>
      </div>
      <div class="rr-cause">{codeText(e().code)}</div>
      <div class="rr-msg">{kernelMessage(e().error)}</div>
      <Show when={cause()}>{(name) => <div class="rr-chain">{t("rr.consequence").replace("{name}", name())}</div>}</Show>
      <Show when={lost()}>
        {(d) => (
          <div class="rr-lost">
            <span class="rr-lost-kind">{t(`rr.lost.${d().kind ?? "edge"}` as TKey)}</span>
            <Show when={d().index !== undefined}>
              <span>
                {" "}
                n° {d().index! + 1}
              </span>
            </Show>
            <Show when={groupLabel()}>{(g) => <span> · {g()}</span>}</Show>
            <Show when={d().name}>{(n) => <code class="rr-ref" title={n()}>{readableRefName(n(), state.doc)}</code>}</Show>
            <Show when={d().p}>
              {(p) => (
                <span class="rr-point">
                  {t("rr.lastSeen")} ({p().map((c) => Math.round(c * 100) / 100).join(" ; ")})
                </span>
              )}
            </Show>
          </div>
        )}
      </Show>
      <div class="rr-fixes">
        <For each={e().fixes}>
          {(fix) => (
            <button classList={{ primary: fix === e().fixes.find((f) => MAIN.has(f.kind)), danger: fix.kind === "delete" }} onClick={() => runFix(fix)}>
              {fixLabel(fix)}
            </button>
          )}
        </For>
      </div>
    </section>
  );
}

export function RecalcReportPanel() {
  const report = createMemo(() => buildRecalcReport(state.doc, statuses(), state.parameterErrors));
  return (
    <Show when={open()}>
      <Portal>
        <div class="recalc-report" role="dialog" aria-label={t("rr.title")}>
          <header>
            <strong>{t("rr.title")}</strong>
            <span class="rr-count">
              {report().entries.length} {t("status.errors")}
            </span>
            <button class="icon-btn" title={t("rr.close")} aria-label={t("rr.close")} onClick={() => setOpen(false)}>
              ×
            </button>
          </header>
          <div class="rr-body">
            <Show when={report().entries.length === 0}>
              <p class="rr-empty">{t("rr.none")}</p>
            </Show>
            <For each={report().entries}>{(entry) => <Entry entry={entry} />}</For>
            <Show when={report().warnings.length > 0}>
              <h4>{t("rr.warnings")}</h4>
              <ul class="rr-warnings">
                <For each={report().warnings}>
                  {(w) => (
                    <li>
                      {w.kind === "parameter"
                        ? t("rr.warn.parameter").replace("{name}", w.name).replace("{message}", kernelMessage(w.message))
                        : w.kind === "rollback"
                          ? t("rr.warn.rollback").replace("{n}", String(w.count))
                          : t("rr.warn.suppressed").replace("{n}", String(w.count))}
                      <Show when={w.kind === "rollback"}>
                        {" "}
                        <button class="link" onClick={() => setRollback(state.doc.features.length)}>
                          {t("rr.fix.rollbackEnd")}
                        </button>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </div>
      </Portal>
    </Show>
  );
}
