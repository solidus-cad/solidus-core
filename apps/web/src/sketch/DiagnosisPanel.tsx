import { For, Show } from "solid-js";
import { unwrap } from "solid-js/store";
import { sketchEntityNames } from "@solidus-cad/sketch";
import { t } from "../i18n.ts";
import { describeItem, diag, setDiag } from "./diagnosis.ts";
import { session, setSession, sketch, sketchOp } from "./session.ts";
import "./diagnosis.css";

/** Why the sketch is over-constrained: minimal sets of constraints, the one in excess with its actions. */
export function DiagnosisPanel() {
  const sk = () => sketch();
  const groups = () => diag.result?.groups ?? [];
  const unsat = () => diag.result?.unsatisfiable ?? [];
  const names = () => (sk() ? sketchEntityNames(unwrap(sk()!)) : new Map<string, string>());
  const label = (id: string) => describeItem(unwrap(sk()!), id, names());
  const isDim = (id: string) => !!sk()?.dimensions.some((d) => d.id === id);
  const remove = (id: string) => {
    setDiag("hover", null);
    sketchOp((s) => {
      s.constraints = s.constraints.filter((c) => c.id !== id);
      s.dimensions = s.dimensions.filter((d) => d.id !== id);
    });
  };
  const reference = (id: string) => {
    setDiag("hover", null);
    sketchOp((s) => {
      const d = s.dimensions.find((x) => x.id === id);
      if (d) d.driving = false;
    });
  };
  const item = (id: string, extra: boolean) => (
    <li
      class="sk-dg-item"
      classList={{ extra, hover: diag.hover === id, selected: session.selection.includes(id) }}
      data-item={id}
      onMouseEnter={() => setDiag("hover", id)}
      onMouseLeave={() => setDiag("hover", null)}
      onClick={() => setSession("selection", [id])}
    >
      <span class="sk-dg-label">{label(id)}</span>
      <Show when={extra}>
        <span class="sk-dg-extra">{t("sk.dg.extra")}</span>
      </Show>
      <span class="sk-dg-actions">
        <Show when={isDim(id)}>
          <button class="btn" data-action="reference" title={t("sk.dg.referenceTitle")} onClick={(e) => (e.stopPropagation(), reference(id))}>
            {t("sk.dg.reference")}
          </button>
        </Show>
        <button class="btn" data-action="delete" onClick={(e) => (e.stopPropagation(), remove(id))}>
          {t("sk.dg.delete")}
        </button>
      </span>
    </li>
  );
  return (
    <Show when={sk() && (groups().length > 0 || unsat().length > 0)}>
      <div class="sk-dg" data-testid="sketch-diagnosis" role="alert">
        <strong class="sk-dg-title">{t("sk.dg.title")}</strong>
        <For each={groups()}>
          {(g) => (
            <div class="sk-dg-group" classList={{ conflicting: g.kind === "conflicting", redundant: g.kind === "redundant" }} data-kind={g.kind}>
              <div class="sk-dg-head">{(g.kind === "conflicting" ? t("sk.dg.conflicting") : t("sk.dg.redundant")).replace("{n}", String(g.items.length))}</div>
              <ul>
                {/* The one in excess first: it carries the suggested actions. */}
                <For each={[g.extra, ...g.items.filter((i) => i !== g.extra)]}>{(id) => item(id, id === g.extra)}</For>
              </ul>
            </div>
          )}
        </For>
        <Show when={unsat().length > 0}>
          <div class="sk-dg-group conflicting" data-kind="unsatisfiable">
            <div class="sk-dg-head">{t("sk.dg.unsatisfiable")}</div>
            <ul>
              <For each={unsat()}>{(id) => item(id, true)}</For>
            </ul>
          </div>
        </Show>
      </div>
    </Show>
  );
}
