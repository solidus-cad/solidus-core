import { createSignal, Show } from "solid-js";
import { evaluate, type SkPattern } from "@solidus-cad/sdk";
import { t } from "../i18n.ts";
import { parameterScope } from "../store.ts";
import { decodeLen, encodeLen, unitLabel } from "../units.ts";
import { closePattern, createPattern, deleteCurrentPattern, explodeCurrentPattern, patternById, session, setSession, updatePattern } from "./session.ts";

/** Expression field committed on Enter or when leaving it, checked against the document parameters. */
function ExprField(p: { label: string; testid: string; value: () => string; unit?: string; length?: boolean; commit: (expr: string) => void }) {
  const [draft, setDraft] = createSignal<string | null>(null);
  const [error, setError] = createSignal(false);
  const shown = () => draft() ?? (p.length ? decodeLen(p.value()) : p.value());
  const commit = () => {
    const text = draft();
    if (text === null) return;
    const expr = p.length ? encodeLen(text) : text.trim();
    try {
      evaluate(expr, parameterScope());
    } catch {
      return void setError(true);
    }
    setError(false);
    setDraft(null);
    if (expr !== p.value()) p.commit(expr);
  };
  return (
    <label class="field">
      <span>{p.label}</span>
      <div class="input-unit">
        <input
          data-testid={p.testid}
          classList={{ invalid: error() }}
          value={shown()}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          onBlur={commit}
        />
        <Show when={p.unit}>
          <span class="unit">{p.unit}</span>
        </Show>
      </div>
    </label>
  );
}

/** Panel of the live pattern tool (linear or circular): elements, reference, count, spacing / angle. */
export function PatternPanel() {
  const st = () => session.pattern!;
  const pat = () => patternById(st().id);
  const linear = () => st().kind === "linear";
  const lin = () => pat() as Extract<SkPattern, { type: "linear" }>;
  const circ = () => pat() as Extract<SkPattern, { type: "circular" }>;
  return (
    <Show when={session.tool === "pattern" && session.pattern}>
      <div class="sk-offset sk-pattern" data-testid="sketch-pattern">
        <strong>{linear() ? t("sk.patternLinearTitle") : t("sk.patternCircularTitle")}</strong>
        <button class="sk-pick" classList={{ active: st().step === "items" }} onClick={() => setSession("pattern", "step", "items")}>
          <span>{t("sk.patternItems")}</span>
          <span class="sk-pick-value">
            {pat()?.items.length ?? session.selection.length} {t("sk.mirrorCount")}
          </span>
        </button>
        <Show when={pat()}>
          <button class="sk-pick" classList={{ active: st().step === "ref" }} onClick={() => setSession("pattern", "step", "ref")}>
            <span>{linear() ? t("sk.patternDirection") : t("sk.patternCenter")}</span>
            <span class="sk-pick-value">{linear() ? (lin().direction.startsWith("axis:") ? lin().direction.slice(5) : t("sk.mirrorAxisOk")) : circ().center === "O" ? "O" : t("sk.mirrorAxisOk")}</span>
          </button>
          <ExprField label={t("sk.patternCount")} testid="pattern-count" value={() => pat()!.count} commit={(count) => updatePattern({ count })} />
          <Show
            when={linear()}
            fallback={<ExprField label={t("sk.patternAngle")} testid="pattern-angle" unit="°" value={() => circ().angle} commit={(angle) => updatePattern({ angle })} />}
          >
            <ExprField label={t("sk.patternSpacing")} testid="pattern-spacing" unit={unitLabel()} length value={() => lin().spacing} commit={(spacing) => updatePattern({ spacing })} />
            <label class="field">
              <span>{t("sk.patternMode")}</span>
              <select data-testid="pattern-mode" value={lin().spacingMode ?? "pitch"} onChange={(e) => updatePattern({ spacingMode: e.currentTarget.value as "pitch" | "total" })}>
                <option value="pitch">{t("sk.patternPitch")}</option>
                <option value="total">{t("sk.patternTotal")}</option>
              </select>
            </label>
          </Show>
          <label class="check">
            <input type="checkbox" checked={!!pat()!.reverse} onChange={(e) => updatePattern({ reverse: e.currentTarget.checked })} />
            <span>{t("sk.patternReverse")}</span>
          </label>
        </Show>
        <div class="sk-hint">{st().step === "items" ? t("sk.mirrorHintItems") : linear() ? t("sk.patternHintDirection") : t("sk.patternHintCenter")}</div>
        <div class="panel-actions">
          <Show
            when={pat()}
            fallback={
              <button class="btn primary" disabled={session.selection.length === 0} onClick={createPattern}>
                {t("sk.patternCreate")}
              </button>
            }
          >
            <button class="btn primary" onClick={closePattern}>
              ✓ {t("sk.patternDone")}
            </button>
            <button class="btn" title={t("sk.patternExplodeTip")} onClick={explodeCurrentPattern}>
              {t("sk.patternExplode")}
            </button>
            <button class="btn" onClick={deleteCurrentPattern}>
              {t("tree.delete")}
            </button>
          </Show>
          <Show when={!pat()}>
            <button class="btn" onClick={closePattern}>
              {t("prop.cancel")}
            </button>
          </Show>
        </div>
      </div>
    </Show>
  );
}
