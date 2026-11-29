import { createSignal, For, Show } from "solid-js";
import type { ConversionOutcome } from "../exchange/converter.ts";
import { converterKnown } from "../exchange/converter.ts";
import { reportItems } from "../exchange/report.ts";
import { t, type TKey } from "../i18n.ts";

/**
 * Details of a conversion by the external converter (cadmpeg): what was run, how it ended, its output and its
 * report, and for an assembly, what became of each component. Opened when a conversion fails or is incomplete,
 * and from File › Last cadmpeg conversion. "Copy" puts everything in the clipboard (to send with a bug report).
 */

/** One run of the converter, for one file. */
export interface ConversionStep {
  file: string;
  outcome: ConversionOutcome;
}

export interface ConversionReport {
  /** File imported (the assembly, for an assembly). */
  file: string;
  /** Application of the format ("SolidWorks"). */
  app: string;
  status: "ok" | "lossy" | "failed" | "partial";
  /** Runs of the converter, the file first, then the components of an assembly. */
  steps: ConversionStep[];
  /** Assembly: component files not given with it. */
  missing?: string[];
  /** Assembly: placed occurrences / occurrences. */
  placed?: { done: number; total: number };
  /** Assembly: occurrences that name no file (virtual components…). */
  unresolved?: string[];
  /** Writes the result anyway (`--allow-errors`), when the converter refused it after its check. */
  retry?: () => void;
}

const [report, setReport] = createSignal<ConversionReport | null>(null);
const [open, setOpen] = createSignal(false);

/** Keeps the report of the last conversion; `show` opens the window. */
export function recordConversion(r: ConversionReport, show: boolean): void {
  setReport(r);
  if (show) setOpen(true);
}

export const lastConversion = report;
export const openLastConversion = (): void => void (report() && setOpen(true));

/** Meaning of the exit code of cadmpeg (README: 0 done, 1 refused write after its check, 2 operational error). */
function codeText(o: ConversionOutcome): string {
  if (o.timed_out) return t("conv.code.timeout");
  if (o.code === 0) return `0 — ${t("conv.code.0")}`;
  if (o.code === 1) return `1 — ${t("conv.code.1")}`;
  if (o.code === 2) return `2 — ${t("conv.code.2")}`;
  return o.code === null ? t("conv.code.signal") : String(o.code);
}

const quote = (a: string) => (/^[\w.,:=/+-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);
const command = (o: ConversionOutcome) => `cadmpeg ${o.args.map(quote).join(" ")}`;

const pretty = (text: string | null): string => {
  if (!text) return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

/** Plain-text version of the report, for the clipboard. */
export function reportText(r: ConversionReport, version = converterKnown()?.version ?? ""): string {
  const lines = [`${t("conv.title")} — ${r.file} (${r.app})`, `cadmpeg : ${version || "?"}`, `${t("conv.status")} : ${t(`conv.status.${r.status}` as TKey)}`];
  if (r.placed) lines.push(`${t("conv.placed")} : ${r.placed.done} / ${r.placed.total}`);
  if (r.missing?.length) lines.push(`${t("conv.missing")} : ${r.missing.join(", ")}`);
  if (r.unresolved?.length) lines.push(`${t("conv.unresolved")} : ${r.unresolved.join(", ")}`);
  for (const s of r.steps) {
    lines.push("", `## ${s.file}`, `$ ${command(s.outcome)}`, `${t("conv.exit")} : ${codeText(s.outcome)} (${(s.outcome.ms / 1000).toFixed(1)} s)`);
    if (s.outcome.log) lines.push(s.outcome.log);
    if (s.outcome.report) lines.push("", "report.json :", pretty(s.outcome.report));
  }
  return lines.join("\n");
}

export function ConversionDialog() {
  const [copied, setCopied] = createSignal(false);
  const close = () => {
    setOpen(false);
    setCopied(false);
  };
  const copy = (r: ConversionReport) =>
    void navigator.clipboard
      ?.writeText(reportText(r))
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  return (
    <Show when={open() && report()}>
      {(r) => (
        <div class="dialog-backdrop" onClick={close}>
          <div
            class="dialog wide conversion-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <h2>
              {t("conv.title")} — {r().file}
            </h2>
            <p class={`conversion-status ${r().status}`}>{t(`conv.summary.${r().status}` as TKey).replace("{app}", r().app)}</p>
            <dl class="conversion-facts">
              <dt>cadmpeg</dt>
              <dd>{converterKnown()?.version || "?"}</dd>
              <Show when={converterKnown()?.path}>
                <dt>{t("conv.path")}</dt>
                <dd>
                  <code>{converterKnown()!.path}</code>
                </dd>
              </Show>
              <Show when={r().placed}>
                <dt>{t("conv.placed")}</dt>
                <dd>
                  {r().placed!.done} / {r().placed!.total}
                </dd>
              </Show>
            </dl>
            <Show when={r().missing?.length}>
              <p class="conversion-hint">{t("conv.missingHint")}</p>
              <ul class="conversion-missing">
                <For each={r().missing}>{(f) => <li>{f}</li>}</For>
              </ul>
            </Show>
            <Show when={r().unresolved?.length}>
              <p class="conversion-hint">
                {t("conv.unresolved")} : {r().unresolved!.join(", ")}
              </p>
            </Show>
            <For each={r().steps}>
              {(s) => {
                const items = reportItems(s.outcome.report);
                return (
                  <section class="conversion-step">
                    <h3>
                      {s.file} <span class={s.outcome.ok ? "ok" : "failed"}>{s.outcome.ok ? t("conv.stepOk") : t("conv.stepFailed")}</span>
                    </h3>
                    <p>
                      <code>{command(s.outcome)}</code>
                    </p>
                    <p>
                      {t("conv.exit")} : {codeText(s.outcome)} · {(s.outcome.ms / 1000).toFixed(1)} s
                    </p>
                    <Show when={items.length}>
                      <details open={!s.outcome.ok}>
                        <summary>
                          {t("conv.losses")} ({items.length})
                        </summary>
                        <ul class="conversion-losses">
                          <For each={items}>
                            {(i) => (
                              <li>
                                <Show when={i.severity}>
                                  <b>{i.severity}</b>{" "}
                                </Show>
                                <Show when={i.code}>
                                  <code>{i.code}</code>{" "}
                                </Show>
                                {i.message}
                              </li>
                            )}
                          </For>
                        </ul>
                      </details>
                    </Show>
                    <details open={!s.outcome.ok && !items.length}>
                      <summary>{t("conv.log")}</summary>
                      <pre class="conversion-log">{s.outcome.log || t("conv.noLog")}</pre>
                    </details>
                    <Show when={s.outcome.report}>
                      <details>
                        <summary>{t("conv.report")}</summary>
                        <pre class="conversion-log">{pretty(s.outcome.report)}</pre>
                      </details>
                    </Show>
                  </section>
                );
              }}
            </For>
            <div class="dialog-actions">
              <button class="btn" onClick={() => copy(r())}>
                {copied() ? t("conv.copied") : t("conv.copy")}
              </button>
              <Show when={r().retry}>
                <button
                  class="btn"
                  title={t("conv.retryHint")}
                  onClick={() => {
                    const go = r().retry!;
                    close();
                    go();
                  }}
                >
                  {t("conv.retry")}
                </button>
              </Show>
              <button class="btn primary" ref={(el) => queueMicrotask(() => el.focus())} onClick={close}>
                {t("conv.close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
