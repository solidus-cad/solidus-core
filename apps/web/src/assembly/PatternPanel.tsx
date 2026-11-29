import { For, Show, type JSX } from "solid-js";
import { evaluate, type ComponentPattern, type DatumRef } from "@solidus-cad/sdk";
import { t, type TKey } from "../i18n.ts";
import { refLabel } from "../components/DatumPanel.tsx";
import { LengthInput } from "../components/LengthInput.tsx";
import { Stepper } from "../components/Stepper.tsx";
import { unitLabel } from "../units.ts";
import { occurrenceLabel, patternSketchChoices, ws } from "../workspace.ts";
import { asmPattern, cancelPattern, confirmPattern, setAsmPattern, setPatternSlot, updatePattern, useSelectionAsSeeds, type PatternSlot } from "./patternEdit.ts";
import { PATTERN_ICONS } from "./patternIcons.ts";

const evalExpr = (e: string): { value?: number; error?: string } => {
  try {
    return { value: evaluate(e, new Map()) };
  } catch (err) {
    return { error: (err as Error).message };
  }
};

/** Base axes and planes offered for a role. */
const BASES = { axis: ["X", "Y", "Z"], plane: ["XY", "XZ", "YZ"] } as const;

/** Editing panel of a component pattern (left panel of the assembly). */
export function PatternPanel(props: { pattern: ComponentPattern }) {
  const p = () => props.pattern;
  const set = (mutate: (q: ComponentPattern) => void) => updatePattern(mutate);
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      (e.currentTarget as HTMLElement).blur();
      confirmPattern();
    } else if (e.key === "Escape") cancelPattern();
  };
  const datumName = (id: string) => ws.asm?.planes?.find((x) => x.id === id)?.name;
  const error = () => ws.patternErrors[p().id];

  const Field = (q: { label: TKey; children: JSX.Element }) => (
    <label class="field">
      <span>{t(q.label)}</span>
      {q.children}
    </label>
  );

  /** Expression (count, angle): text with arrows. */
  const Num = (q: { label: TKey; value: string | undefined; fallback: string; unit?: string; set(v: string): void }) => (
    <Field label={q.label}>
      <div class="input-unit" classList={{ invalid: !!evalExpr(q.value ?? q.fallback).error }}>
        <input value={q.value ?? q.fallback} onInput={(e) => q.set(e.currentTarget.value)} onKeyDown={keys} spellcheck={false} />
        <Stepper get={() => q.value ?? q.fallback} set={q.set} evalExpr={evalExpr} />
        <Show when={q.unit}>
          <span class="unit">{q.unit}</span>
        </Show>
      </div>
    </Field>
  );

  const Len = (q: { label: TKey; value: string | undefined; fallback: string; set(v: string): void }) => (
    <Field label={q.label}>
      <div class="input-unit">
        <LengthInput value={q.value ?? q.fallback} onValue={q.set} onKeyDown={keys} evalExpr={evalExpr} />
        <span class="unit">{unitLabel()}</span>
      </div>
    </Field>
  );

  /** Direction, axis or plane: picked in the view, or a base axis / plane, or an assembly plane. */
  const Ref = (q: { label: TKey; slot: "ref" | "ref2"; optional?: boolean }) => {
    const ref = () => (p()[q.slot] ?? null) as DatumRef | null;
    const active = () => asmPattern.slot === q.slot;
    const role = () => (p().kind === "mirror" ? "plane" : "axis") as "axis" | "plane";
    const choose = (v: string) => {
      if (!v) return;
      const [kind, id] = v.split(":") as [string, string];
      const r: DatumRef = kind === "base" ? { kind: "base", name: id as "XY" } : { kind: "datum", id };
      set((x) => void (x[q.slot] = r));
      if (active()) setPatternSlot(null);
    };
    return (
      <div class="field datum-slot">
        <span>{t(q.label)}</span>
        <div class="refs-box" classList={{ idle: !active() }} onClick={() => setPatternSlot(q.slot)} title={t(role() === "plane" ? "asm.pattern.pickPlane" : "asm.pattern.pickAxis")}>
          <span class="datum-ref" classList={{ empty: !ref() }}>
            {ref() ? refLabel(ref()!, datumName, occurrenceLabel) : active() ? t("asm.pattern.pickInView") : "—"}
          </span>
          <Show when={ref() && q.optional}>
            <button
              class="link-btn"
              title={t("prop.clear")}
              onClick={(e) => {
                e.stopPropagation();
                set((x) => void (x[q.slot] = null));
              }}
            >
              ×
            </button>
          </Show>
        </div>
        <Show when={active()}>
          <small class="field-hint">{t(role() === "plane" ? "asm.pattern.pickPlane" : "asm.pattern.pickAxis")}</small>
        </Show>
        <select class="datum-preset" value="" onChange={(e) => choose(e.currentTarget.value)} aria-label={t(q.label)}>
          <option value="">{t("asm.pattern.orChoose")}</option>
          <For each={BASES[role()]}>{(b) => <option value={`base:${b}`}>{refLabel({ kind: "base", name: b }, datumName)}</option>}</For>
          <Show when={role() === "plane"}>
            <For each={ws.asm?.planes ?? []}>{(d) => <option value={`datum:${d.id}`}>{d.name}</option>}</For>
          </Show>
        </select>
      </div>
    );
  };

  /** Element picked in the view (path edges, start point): click to pick, × to clear. */
  const Pick = (q: { label: TKey; slot: PatternSlot; text: string | null; hint: TKey; empty?: TKey; clear(): void }) => {
    const active = () => asmPattern.slot === q.slot;
    return (
      <div class="field datum-slot">
        <span>{t(q.label)}</span>
        <div class="refs-box" classList={{ idle: !active() }} onClick={() => setPatternSlot(q.slot)} title={t(q.hint)}>
          <span class="datum-ref" classList={{ empty: !q.text }}>
            {q.text ?? (active() ? t("asm.pattern.pickInView") : q.empty ? t(q.empty) : "—")}
          </span>
          <Show when={q.text}>
            <button
              class="link-btn"
              title={t("prop.clear")}
              onClick={(e) => {
                e.stopPropagation();
                q.clear();
              }}
            >
              ×
            </button>
          </Show>
        </div>
        <Show when={active()}>
          <small class="field-hint">{t(q.hint)}</small>
        </Show>
      </div>
    );
  };

  const Check = (q: { label: TKey; value: boolean | undefined; set(v: boolean): void }) => (
    <label class="check">
      <input type="checkbox" checked={!!q.value} onChange={(e) => q.set(e.currentTarget.checked)} />
      {t(q.label)}
    </label>
  );

  const Choice = <V extends string>(q: { label: TKey; value: V; options: [V, TKey][]; set(v: V): void }) => (
    <Field label={q.label}>
      <select value={q.value} onChange={(e) => q.set(e.currentTarget.value as V)} onKeyDown={keys}>
        <For each={q.options}>{([v, l]) => <option value={v}>{t(l)}</option>}</For>
      </select>
    </Field>
  );

  /** Skeleton sketch (points or curve). */
  const SketchChoice = (q: { label: TKey; want: "points" | "curves" }) => {
    const list = () => patternSketchChoices().filter((c) => (q.want === "points" ? c.sketch.points > 0 : c.sketch.curves));
    const key = (s: { component: string; sketch: string } | null | undefined) => (s ? `${s.component}|${s.sketch}` : "");
    return (
      <Show when={list().length > 0} fallback={<p class="empty">{t("asm.pattern.noSketch")}</p>}>
        <Field label={q.label}>
          <select
            value={key(p().sketch)}
            onChange={(e) => {
              const [component, sketch] = e.currentTarget.value.split("|") as [string, string];
              set((x) => void (x.sketch = component && sketch ? { component, sketch } : null));
            }}
          >
            <option value="">—</option>
            <For each={list()}>
              {(c) => (
                <option value={key({ component: c.component, sketch: c.sketch.sketch })}>
                  {c.componentName} — {c.sketch.label}
                  {q.want === "points" ? ` (${c.sketch.points})` : ""}
                </option>
              )}
            </For>
          </select>
        </Field>
      </Show>
    );
  };

  return (
    <div class="property-panel datum-panel pattern-panel">
      <div class="panel-header">
        <span class="icon" innerHTML={PATTERN_ICONS[p().kind]} />
        <h2>{t(`asm.pattern.${p().kind}` as TKey)}</h2>
      </div>
      <div class="panel-actions">
        <button class="btn primary" onClick={() => confirmPattern()}>
          ✓ {t("prop.ok")}
        </button>
        <button class="btn" onClick={() => cancelPattern()}>
          ✕ {t("prop.cancel")}
        </button>
      </div>
      <Show when={error()}>
        <div class="panel-error" role="alert">
          {t(`asm.pattern.err.${error()}` as TKey)}
        </div>
      </Show>
      <label class="field">
        <span>{t("prop.name")}</span>
        <input value={p().name} onChange={(e) => set((x) => void (x.name = e.currentTarget.value.trim() || x.name))} onKeyDown={keys} />
      </label>
      <div class="field">
        <span>{t("asm.pattern.seeds")}</span>
        <div class="refs-box idle">
          <span class="datum-ref" classList={{ empty: !p().seeds.length }}>
            {p().seeds.length ? p().seeds.map((id) => occurrenceLabel(id)).join(", ") : t("asm.pattern.selectSeeds")}
          </span>
        </div>
        <button class="link-btn" onClick={useSelectionAsSeeds}>
          {t("asm.pattern.useSelection")}
        </button>
      </div>

      <Show when={p().kind === "linear"}>
        <Ref label="asm.pattern.direction" slot="ref" />
        <Check label="asm.pattern.reverse" value={p().reverse} set={(v) => set((x) => void (x.reverse = v || undefined))} />
        <Num label="asm.pattern.count" value={p().count} fallback="3" set={(v) => set((x) => void (x.count = v))} />
        <Len label="asm.pattern.spacing" value={p().spacing} fallback="50" set={(v) => set((x) => void (x.spacing = v))} />
        <Ref label="asm.pattern.direction2" slot="ref2" optional />
        <Show when={p().ref2}>
          <Check label="asm.pattern.reverse" value={p().reverse2} set={(v) => set((x) => void (x.reverse2 = v || undefined))} />
          <Num label="asm.pattern.count" value={p().count2} fallback="2" set={(v) => set((x) => void (x.count2 = v))} />
          <Len label="asm.pattern.spacing" value={p().spacing2} fallback="50" set={(v) => set((x) => void (x.spacing2 = v))} />
        </Show>
      </Show>

      <Show when={p().kind === "circular"}>
        <Ref label="asm.pattern.axis" slot="ref" />
        <Check label="asm.pattern.reverse" value={p().reverse} set={(v) => set((x) => void (x.reverse = v || undefined))} />
        <Num label="asm.pattern.count" value={p().count} fallback="6" set={(v) => set((x) => void (x.count = v))} />
        <Num label="asm.pattern.angle" value={p().angle} fallback="360" unit="°" set={(v) => set((x) => void (x.angle = v))} />
      </Show>

      <Show when={p().kind === "points"}>
        <SketchChoice label="asm.pattern.sketch" want="points" />
        <Choice
          label="asm.pattern.reference"
          value={p().reference ?? "seed"}
          options={[
            ["seed", "asm.pattern.ref.seed"],
            ["first", "asm.pattern.ref.first"],
            ["origin", "asm.pattern.ref.origin"],
          ]}
          set={(v) => set((x) => void (x.reference = v))}
        />
      </Show>

      <Show when={p().kind === "curve"}>
        <Choice
          label="asm.pattern.pathSource"
          value={p().path ?? "sketch"}
          options={[
            ["sketch", "asm.pattern.pathSource.sketch"],
            ["edges", "asm.pattern.pathSource.edges"],
          ]}
          set={(v) => {
            set((x) => {
              if (v === "edges") x.path = "edges";
              else delete x.path;
              x.start = null;
            });
            setAsmPattern("slot", v === "edges" && !p().edges ? "path" : null);
          }}
        />
        <Show when={p().path === "edges"} fallback={<SketchChoice label="asm.pattern.path" want="curves" />}>
          <Pick
            label="asm.pattern.edges"
            slot="path"
            text={p().edges ? `${t("asm.pattern.edgeCount").replace("{n}", String(p().edges!.edges.length))} — ${occurrenceLabel(p().edges!.component)}` : null}
            hint="asm.pattern.pickEdges"
            clear={() => set((x) => void ((x.edges = null), (x.start = null)))}
          />
        </Show>
        <Pick
          label="asm.pattern.start"
          slot="start"
          text={p().start ? `${t("asm.pattern.startPicked")} — ${occurrenceLabel(p().start!.component)}` : null}
          empty="asm.pattern.startDefault"
          hint="asm.pattern.pickStart"
          clear={() => set((x) => void (x.start = null))}
        />
        <Check label="asm.pattern.reverse" value={p().reverse} set={(v) => set((x) => void (x.reverse = v || undefined))} />
        <Num label="asm.pattern.count" value={p().count} fallback="4" set={(v) => set((x) => void (x.count = v))} />
        <Choice
          label="asm.pattern.spacingMode"
          value={p().spacingMode ?? "equal"}
          options={[
            ["equal", "asm.pattern.equal"],
            ["pitch", "asm.pattern.pitch"],
          ]}
          set={(v) => set((x) => void (x.spacingMode = v))}
        />
        <Show when={p().spacingMode === "pitch"}>
          <Len label="asm.pattern.spacing" value={p().spacing} fallback="50" set={(v) => set((x) => void (x.spacing = v))} />
        </Show>
        <Choice
          label="asm.pattern.orientation"
          value={p().orientation ?? "translate"}
          options={[
            ["translate", "asm.pattern.translate"],
            ["tangent", "asm.pattern.tangent"],
          ]}
          set={(v) => set((x) => void (x.orientation = v))}
        />
      </Show>

      <Show when={p().kind === "mirror"}>
        <Ref label="asm.pattern.plane" slot="ref" />
        <Len label="asm.pattern.offset" value={p().offset} fallback="0" set={(v) => set((x) => void (x.offset = v))} />
        <Choice
          label="asm.pattern.hand"
          value={p().hand ?? "same"}
          options={[
            ["same", "asm.pattern.hand.same"],
            ["opposite", "asm.pattern.hand.opposite"],
          ]}
          set={(v) => set((x) => void (x.hand = v))}
        />
        <Show when={p().hand === "opposite"}>
          <small class="field-hint">{t("asm.pattern.hand.hint")}</small>
        </Show>
      </Show>
    </div>
  );
}
