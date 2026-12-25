import { createSignal, For, Index, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { MATERIALS, type Inertia } from "@solidus-cad/sdk";
import type { Viewer } from "@solidus-cad/viewer";
import { t, type TKey } from "../i18n.ts";
import { pmiMode, setPmiMode, type PmiMode } from "../measure.ts";
import { editPmi, pmiHover, pmiHV, pmiNotes, pmiPending, pmiShown, pmiView, setPmiHover, setPmiHV, togglePmiShown } from "../pmi.ts";
import type { PmiNote } from "@solidus-cad/sdk";
import { angleResult, assignMaterial, AXIS_COLORS, axisLegs, type MassReport, clearPoints, closeMeasure, currentModuleTool, distance, hasMeasure, massReport, measure, modulePicking, pointOwner, radiusEnd, setMeasure, setTool, type MeasureTool } from "../measure.ts";
import { activeKind, ws } from "../workspace.ts";
import { getViewer } from "../store.ts";
import { previewUrl } from "./HoverPreview.tsx";
import { LiaisonResults } from "./LiaisonGraph.tsx";
import { featureNote, hasFeature, requireFeature } from "../license.ts";
import { comingSoonGroupLabel, comingSoonTools, toolGroups, type ToolButton } from "../plugins/tools.ts";
import { openSoonBubble } from "../soon/SoonBubble.tsx";
import { cycleInertiaUnit, cycleMassUnit, fmtMass, fmtVol, inertiaDigits, inertiaUnit, inertiaValue, isInch, massDigits, massUnit, massValue, toUnit, unitLabel } from "../units.ts";
import { UnitButton } from "./UnitButton.tsx";

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

const n = (v: number, digits = 2) => v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: Math.min(digits, 2) });

const PMI_ICON = svg('<path d="M3 17h18M3 14v6M21 14v6"/><path d="M6 17l-2.5-1.5M6 17l-2.5 1.5M18 17l2.5-1.5M18 17l2.5 1.5"/><rect x="7" y="4" width="10" height="7" rx="1.5"/><path d="M10 7.5h4"/>');
const PMI_SHOW_ICON = svg('<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 21h6M4 19.5v3M10 19.5v3"/>');

const TOOLS: { tool: MeasureTool; label: TKey; icon: string }[] = [
  { tool: "distance", label: "meas.distance", icon: svg('<circle cx="5" cy="17" r="2"/><circle cx="19" cy="7" r="2"/><path d="M6.7 15.8 17.3 8.2" stroke-dasharray="2 1.6"/>') },
  { tool: "angle", label: "meas.angle", icon: svg('<path d="M4 19h16M4 19 15 5"/><path d="M11 19a7 7 0 0 0-2.2-5.1"/>') },
  { tool: "circle", label: "meas.circle", icon: svg('<circle cx="12" cy="12" r="8"/><path d="M6.3 17.7 17.7 6.3"/><circle cx="12" cy="12" r="1" fill="currentColor"/>') },
  { tool: "mass", label: "meas.mass", icon: svg('<path d="M7 9h10l3 11H4z"/><circle cx="12" cy="6" r="2.5"/>') },
];

/** Two bubbles joined by a joint. */
const LIAISON_ICON = svg('<rect x="2.5" y="4" width="7" height="5" rx="2.5"/><rect x="14.5" y="15" width="7" height="5" rx="2.5"/><path d="M8 9l8 6"/><circle cx="12" cy="12" r="2"/>');

/** Button of a tool contributed by a module (plugins/tools.ts): license checked by the core, lock without it. */
function ToolButtonView(props: { tool: ToolButton }) {
  const available = () => !props.tool.docKinds || props.tool.docKinds.includes(activeKind());
  const locked = () => !!props.tool.needs && !hasFeature(props.tool.needs);
  // Video preview (HoverPreview, key "tool.<id>"): it replaces the tooltip, its label carries the title.
  const preview = previewUrl(`tool.${props.tool.id}`);
  // Granted for a limited time (account features during the first days without an account): small "i" with its tooltip.
  const note = () => (props.tool.needs ? featureNote(props.tool.needs) : undefined);
  const title = () => {
    const base = props.tool.title?.() ?? (locked() ? t("tools.premium") : undefined);
    const n = note();
    return n ? (base ? `${base}\n\n${n}` : n) : base;
  };
  return (
    <button
      class="ribbon-btn"
      classList={{ pressed: !!props.tool.pressed?.(), locked: locked() }}
      disabled={!available()}
      title={preview ? undefined : title()}
      data-preview={preview}
      data-preview-label={preview ? (title() ?? props.tool.label()) : undefined}
      onClick={() => (props.tool.needs ? requireFeature(props.tool.needs, props.tool.run) : props.tool.run())}
    >
      <span class="icon" innerHTML={props.tool.icon} />
      <span>
        {props.tool.label()}
        <Show when={locked()}> 🔒</Show>
        <Show when={note()}>
          {(n) => (
            <span class="feature-note" title={n()} aria-label={n()}>
              i
            </span>
          )}
        </Show>
      </span>
      <Show when={props.tool.tag}>
        {(tag) => (
          <small class="soon-tag" style={{ "font-size": "8px", "font-weight": "600", "text-transform": "uppercase", "letter-spacing": "0" }}>
            {tag()()}
          </small>
        )}
      </Show>
    </button>
  );
}

/** Utility absent from this build: greyed out, "Coming soon"; a click opens its bubble ("I'm interested"). */
function SoonButton(props: { id: string; icon: string; label: string }) {
  return (
    <button class="ribbon-btn soon" data-soon aria-haspopup="dialog" title={t("plg.soon")} onClick={(e) => openSoonBubble(props.id, props.label, e.currentTarget)}>
      <span class="icon" innerHTML={props.icon} />
      <span>{props.label}</span>
      <small class="soon-tag">{t("plg.soon")}</small>
    </button>
  );
}

type ToolGroup = ReturnType<typeof toolGroups>[number];

/** Buttons of a module group of the Tools ribbon (liaison graph, tools, announced tools). */
const groupSize = (g: ToolGroup) => (g.group === "assembly" ? 1 : 0) + g.tools.length + comingSoonTools(g.group).length;

const groupLabel = (g: ToolGroup) =>
  g.group === "assembly" ? t("meas.g.assembly") : g.group === "calc" ? t("meas.g.calc") : (g.label?.() ?? (comingSoonGroupLabel(g.group) ? t(comingSoonGroupLabel(g.group)!) : g.group));

/**
 * Module groups of the Tools ribbon, as blocks: a group of several buttons is a block of its own; consecutive groups of a
 * single button (3D printing, film, rendering…) share one stacked block (up to 3 buttons, one per row), labels joined.
 */
function toolBlocks(): { groups: ToolGroup[]; size: number }[] {
  const out: { groups: ToolGroup[]; size: number; single: boolean }[] = [];
  for (const g of toolGroups()) {
    const n = groupSize(g);
    if (n === 0) continue;
    const last = out[out.length - 1];
    if (n === 1 && !g.stacked && last?.single && last.size < 3) {
      last.groups.push(g);
      last.size++;
    } else out.push({ groups: [g], size: n, single: n === 1 && !g.stacked });
  }
  return out;
}

/** Banner of the Tools workbench (measurements, liaison graph, module tools). */
export function MeasureRibbon() {
  return (
    <div class="ribbon-body">
      <div class="ribbon-group">
        <div class="ribbon-buttons stacked wide">
          <For each={TOOLS}>
            {(b) => (
              <button
                class="ribbon-btn"
                classList={{ pressed: measure.tool === b.tool }}
                data-preview={previewUrl(`measure.${b.tool}`)}
                data-preview-label={t(b.label)}
                onClick={() => setTool(b.tool)}
              >
                <span class="icon" innerHTML={b.icon} />
                <span>{t(b.label)}</span>
              </button>
            )}
          </For>
        </div>
        <div class="ribbon-group-label">{t("meas.g.tools")}</div>
      </div>
      <div class="ribbon-group">
        <div class="ribbon-buttons stacked wide">
          <button class="ribbon-btn" classList={{ pressed: measure.tool === "pmi" }} title={t("pmi.dimTip")} onClick={() => setTool("pmi")}>
            <span class="icon" innerHTML={PMI_ICON} />
            <span>{t("pmi.dim")}</span>
          </button>
          <button class="ribbon-btn" classList={{ pressed: pmiShown() }} aria-pressed={pmiShown()} title={t("pmi.showTip")} onClick={togglePmiShown}>
            <span class="icon" innerHTML={PMI_SHOW_ICON} />
            <span>{t("pmi.show")}</span>
          </button>
        </div>
        <div class="ribbon-group-label">{t("pmi.group")}</div>
      </div>
      <For each={toolBlocks()}>
        {(blk) => (
          <div class="ribbon-group">
            {/* Stacked like the other workbenches as soon as the block has two buttons; a lone tool stays large. */}
            <div class="ribbon-buttons" classList={{ stacked: blk.size > 1 || blk.groups.some((g) => g.stacked), wide: blk.size > 1 || blk.groups.some((g) => g.stacked) }}>
              <For each={blk.groups}>
                {(g) => (
                  <>
                    <Show when={g.group === "assembly"}>
                      <button
                        class="ribbon-btn"
                        classList={{ pressed: measure.tool === "liaisons" }}
                        disabled={activeKind() !== "assembly"}
                        title={activeKind() !== "assembly" ? t("lia.noAsm") : undefined}
                        onClick={() => setTool("liaisons")}
                      >
                        <span class="icon" innerHTML={LIAISON_ICON} />
                        <span>{t("lia.graph")}</span>
                      </button>
                    </Show>
                    <For each={g.tools}>{(tool) => <ToolButtonView tool={tool} />}</For>
                    <For each={comingSoonTools(g.group)}>{(s) => <SoonButton id={s.id} icon={s.icon} label={t(s.label)} />}</For>
                  </>
                )}
              </For>
            </div>
            <div class="ribbon-group-label">{blk.groups.map(groupLabel).join(" · ")}</div>
          </div>
        )}
      </For>
      <div class="ribbon-group">
        <div class="ribbon-buttons">
          <button class="ribbon-btn" disabled={!hasMeasure()} title={t("meas.clear")} onClick={clearPoints}>
            <span class="icon" innerHTML={svg('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>')} />
            <span>{t("meas.clear")}</span>
          </button>
        </div>
        <div class="ribbon-group-label">{t("meas.g.view")}</div>
      </div>
    </div>
  );
}

// Values rounded to zero without sign (no "-0.00").
const fmtDir = (p: number[]) => `(${p.map((c) => n(Math.abs(c) < 0.005 ? 0 : c, 2)).join(" ; ")})`;
/** Point (mm) in the display unit. */
const fmtPoint = (p: number[]) => fmtDir(p.map(toUnit).map((c) => (isInch() ? Math.round(c * 1000) / 1000 : c)));
/** Length (mm) in the display unit, with its unit (3 decimals in mm, 4 in inches). */
const len = (mm: number, digits = 3) => `${n(toUnit(mm), isInch() ? digits + 1 : digits)} ${unitLabel()}`;

function DistanceResults() {
  return (
    <>
      <For each={measure.points}>
        {(p, i) => (
          <div class="meas-point">
            <span class="meas-dot">{i() + 1}</span>
            <span>
              {fmtPoint(p.point)}
              <span class="muted">
                {" "}
                · {t(`meas.snap.${p.kind}` as TKey)} · {pointOwner(p)}
              </span>
            </span>
          </div>
        )}
      </For>
      <Show
        when={distance()}
        fallback={<div class="muted">{measure.points.length === 0 ? t("meas.hintFirst") : t("meas.hintSecond")}</div>}
      >
        {(r) => (
          <>
            <div class="meas-big">
              {t("meas.dist")} <strong>{len(r().d)}</strong>
            </div>
            <dl class="meas-grid">
              <For each={["X", "Y", "Z"] as const}>
                {(axis, i) => (
                  <>
                    <dt class="meas-axis" style={{ color: AXIS_COLORS[axis] }}>Δ{axis}</dt>
                    <dd class="meas-axis" style={{ color: AXIS_COLORS[axis] }}>{len(r().delta[i()]!)}</dd>
                  </>
                )}
              </For>
            </dl>
            <div class="muted">{t("meas.hintAgain")}</div>
          </>
        )}
      </Show>
    </>
  );
}

const INERTIA_KEYS: [keyof Inertia, string][] = [
  ["xx", "Ixx"],
  ["yy", "Iyy"],
  ["zz", "Izz"],
  ["xy", "Ixy"],
  ["xz", "Ixz"],
  ["yz", "Iyz"],
];

function InertiaResults(props: { report: MassReport }) {
  const values = () => props.report.inertia?.[measure.inertiaAt] ?? null;
  // Products that are zero up to rounding errors: shown as 0 (not "-0").
  const clean = (x: number) => {
    const v = values();
    const eps = v ? Math.max(Math.abs(v.xx), Math.abs(v.yy), Math.abs(v.zz)) * 1e-9 : 0;
    return Math.abs(x) <= eps ? 0 : x;
  };
  const copy = () => {
    const v = values();
    if (!v) return;
    const text = INERTIA_KEYS.map(([k, label]) => `${label}\t${inertiaValue(v[k])}`).join("\n");
    void navigator.clipboard?.writeText(`${t("meas.inertia")} (${inertiaUnit()})\n${text}`);
  };
  return (
    <Show when={values()} fallback={<Show when={props.report.volume > 0}><div class="muted">{t("meas.inertiaNeedsMaterial")}</div></Show>}>
      {(v) => (
        <div class="meas-inertia">
          <div class="meas-subhead">
            <span>
              <span title={t("meas.inertiaHint")}>{t("meas.inertia")}</span>{" "}
              <UnitButton unit={inertiaUnit()} onClick={cycleInertiaUnit} />
            </span>
            <button class="icon-btn" title={t("meas.copy")} aria-label={t("meas.copy")} onClick={copy}>
              ⧉
            </button>
          </div>
          <div class="seg">
            <button classList={{ active: measure.inertiaAt === "cog" }} onClick={() => setMeasure("inertiaAt", "cog")}>
              {t("meas.atCog")}
            </button>
            <button classList={{ active: measure.inertiaAt === "origin" }} onClick={() => setMeasure("inertiaAt", "origin")}>
              {t("meas.atOrigin")}
            </button>
          </div>
          <dl class="meas-inertia-grid">
            <For each={INERTIA_KEYS}>
              {([k, label]) => (
                <div>
                  <dt>{label}</dt>
                  <dd>{n(inertiaValue(clean(v()[k])), inertiaDigits(inertiaValue(Math.max(Math.abs(v().xx), Math.abs(v().yy), Math.abs(v().zz)))))}</dd>
                </div>
              )}
            </For>
          </dl>
          <Show when={props.report.inertiaPartial}>
            <div class="muted meas-warn">{t("meas.inertiaPartial")}</div>
          </Show>
        </div>
      )}
    </Show>
  );
}

function MassResults() {
  const report = () => massReport();
  const asm = () => activeKind() === "assembly";
  return (
    <>
      <Show when={asm()}>
        <div class="seg">
          <button classList={{ active: measure.scope === "selection" }} onClick={() => setMeasure("scope", "selection")}>
            {t("meas.scope.selection")}
          </button>
          <button classList={{ active: measure.scope === "all" }} onClick={() => setMeasure("scope", "all")}>
            {t("meas.scope.all")}
          </button>
        </div>
        <Show when={measure.scope === "selection" && ws.selection.length === 0}>
          <div class="muted">{t("meas.noSelection")}</div>
        </Show>
      </Show>
      <dl class="meas-grid">
        <dt>{t("meas.volume")}</dt>
        <dd>{fmtVol(report().volume, 3, 2)}</dd>
        <dt>{t("meas.massTotal")}</dt>
        <dd classList={{ "meas-warn": report().missing > 0 }}>
          <Show when={report().mass > 0 || report().missing === 0} fallback="—">
            {n(massValue(report().mass), massDigits())}{" "}
            <UnitButton unit={massUnit()} onClick={cycleMassUnit} />
          </Show>
          <Show when={report().missing > 0 && report().mass > 0}>
            <span class="muted"> ({t("meas.partial")})</span>
          </Show>
        </dd>
        <Show when={report().cog}>
          {(c) => (
            <>
              <dt>
                <span class="meas-sym cog" aria-hidden="true" /> {t("meas.cog")}
              </dt>
              <dd>{fmtPoint(c())}</dd>
            </>
          )}
        </Show>
        {/* Single homogeneous part: the volume centre is the centroid; shown only without material. */}
        <Show when={(asm() || !report().cog) && report().cov}>
          {(c) => (
            <>
              <dt>
                <span class="meas-sym cov" aria-hidden="true" /> {t("meas.cov")}
              </dt>
              <dd>{fmtPoint(c())}</dd>
            </>
          )}
        </Show>
      </dl>
      <label class="check">
        <input type="checkbox" checked={measure.showCentres} onChange={(e) => setMeasure("showCentres", e.currentTarget.checked)} />
        {t("meas.showCentres")}
      </label>
      <InertiaResults report={report()} />
      <Show when={report().pending > 0}>
        <div class="muted">{t("meas.pending")}</div>
      </Show>
      <Show when={report().missing > 0}>
        <div class="meas-alert" role="alert">
          {asm() ? `${report().missing} ${t("meas.parts")} ${t("meas.missing")}` : t("meas.missingPart")}
        </div>
      </Show>
      <div class="meas-table-wrap">
        <table class="meas-table">
          <thead>
            <tr>
              <th>{t("meas.part")}</th>
              <Show when={asm()}>
                <th class="num">{t("bom.qty")}</th>
              </Show>
              <th>{t("doc.material")}</th>
              <th class="num">{t("meas.unitMass")}</th>
            </tr>
          </thead>
          <tbody>
            <Index each={report().lines}>
              {(l) => (
                <tr classList={{ missing: !l().material }}>
                  <td>{l().name}</td>
                  <Show when={asm()}>
                    <td class="num">{l().quantity}</td>
                  </Show>
                  <td>
                    <Show when={l().material} fallback={
                      <select
                        class="meas-assign"
                        aria-label={`${t("meas.assign")} ${l().name}`}
                        value=""
                        onChange={(e) => {
                          const m = MATERIALS.find((x) => x.name === e.currentTarget.value);
                          if (m) assignMaterial(l().partId, m);
                        }}
                      >
                        <option value="">{t("meas.assign")}</option>
                        <For each={MATERIALS}>{(m) => <option value={m.name}>{m.name}</option>}</For>
                      </select>
                    }>
                      {l().material}
                    </Show>
                  </td>
                  <td class="num">{l().mass === null ? "—" : fmtMass(l().mass!, massDigits(), 2)}</td>
                </tr>
              )}
            </Index>
          </tbody>
        </table>
      </div>
    </>
  );
}

const deg = (rad: number) => (rad * 180) / Math.PI;

function CircleResults() {
  return (
    <Show when={measure.circle} fallback={<div class="muted">{t("meas.hintCircle")}</div>}>
      {(c) => (
        <>
          <div class="muted">
            {c().kind === "face" ? t("meas.kind.cylinder") : c().closed ? t("meas.kind.circle") : t("meas.kind.arc")} · {pointOwner(c())}
          </div>
          <div class="meas-big">
            {t("meas.diameter")} <strong>Ø {len(c().radius * 2)}</strong>
          </div>
          <div class="meas-big">
            {t("meas.radius")} <strong>R {len(c().radius)}</strong>
          </div>
          <dl class="meas-grid">
            <Show when={!c().closed}>
              <dt>{t("meas.arcAngle")}</dt>
              <dd>{n(deg(c().angle), 2)}°</dd>
              <dt>{t("meas.arcLength")}</dt>
              <dd>{len(c().angle * c().radius)}</dd>
            </Show>
            <dt>{t("meas.center")}</dt>
            <dd>{fmtPoint(c().center)}</dd>
            <dt>{t("meas.axis")}</dt>
            <dd>{fmtDir(c().normal)}</dd>
          </dl>
          <div class="muted">{t("meas.hintAgainCircle")}</div>
        </>
      )}
    </Show>
  );
}

const ANGLE_KIND: Record<"edge" | "face" | "axis", TKey> = { edge: "meas.ang.edge", face: "meas.ang.face", axis: "meas.ang.axis" };

function AngleResults() {
  return (
    <>
      <For each={measure.lines}>
        {(d, i) => (
          <div class="meas-point">
            <span class="meas-dot">{i() + 1}</span>
            <span>
              {t(ANGLE_KIND[d.kind])}
              <span class="muted"> · {d.kind === "face" ? t("meas.ang.normal") : t("meas.ang.dir")} {fmtDir(d.dir)} · {pointOwner(d)}</span>
            </span>
          </div>
        )}
      </For>
      <Show when={angleResult()} fallback={<div class="muted">{measure.lines.length === 0 ? t("meas.ang.hintFirst") : t("meas.ang.hintSecond")}</div>}>
        {(r) => (
          <>
            <div class="meas-big">
              {t("meas.angle")} <strong>{n(r().angle, 2)}°</strong>
            </div>
            <Show when={r().parallel || r().perpendicular}>
              <div class="muted">{r().parallel ? t("meas.ang.parallel") : t("meas.ang.perpendicular")}</div>
            </Show>
            <dl class="meas-grid">
              <dt>{t("meas.ang.supplement")}</dt>
              <dd>{n(r().supplement, 2)}°</dd>
              <Show when={r().normals !== undefined}>
                <dt>{t("meas.ang.betweenNormals")}</dt>
                <dd>{n(r().normals!, 2)}°</dd>
              </Show>
              <Show when={r().parallelDistance !== undefined}>
                <dt>{t("meas.dist")}</dt>
                <dd>{len(r().parallelDistance!)}</dd>
              </Show>
            </dl>
            <div class="muted">{t("meas.hintAgain")}</div>
          </>
        )}
      </Show>
    </>
  );
}

const TITLES: Partial<Record<MeasureTool, TKey>> = { distance: "meas.distance", angle: "meas.angle", circle: "meas.circle", mass: "meas.mass", liaisons: "lia.graph", pmi: "pmi.dim" };

const PMI_MODES: { mode: PmiMode; label: TKey; hint: TKey }[] = [
  { mode: "distance", label: "meas.distance", hint: "pmi.hint.distance" },
  { mode: "circle", label: "meas.circle", hint: "pmi.hint.circle" },
  { mode: "angle", label: "meas.angle", hint: "pmi.hint.angle" },
];
const PMI_KIND: Record<PmiNote["kind"], TKey> = { distance: "meas.distance", diameter: "pmi.diameter", radius: "pmi.radius", angle: "meas.angle" };

/** PMI tool: kind of dimension to create, then the list of the annotations of the document (tolerance, deletion). */
function PmiResults(props: { viewer: Viewer | null }) {
  const [tick, setTick] = createSignal(0);
  if (props.viewer) onCleanup(props.viewer.onViewChange(() => setTick((x) => x + 1)));
  const views = () => {
    void tick();
    const v = props.viewer;
    return new Map(pmiNotes().flatMap((n) => {
      const pv = v ? pmiView(v, n) : null;
      return pv ? [[n.id, pv] as const] : [];
    }));
  };
  return (
    <>
      <div class="seg" role="radiogroup" aria-label={t("pmi.kind")}>
        <For each={PMI_MODES}>
          {(m) => (
            <button role="radio" aria-checked={pmiMode() === m.mode} classList={{ active: pmiMode() === m.mode }} onClick={() => setPmiMode(m.mode)}>
              {t(m.label)}
            </button>
          )}
        </For>
      </div>
      <Show when={pmiMode() === "distance"}>
        <label class="check" title={t("pmi.hvTip")}>
          <input type="checkbox" checked={pmiHV()} onChange={(e) => setPmiHV(e.currentTarget.checked)} />
          {t("pmi.hv")}
        </label>
      </Show>
      <div class="muted">{t(pmiPending() ? "pmi.hint.place" : pmiMode() === "distance" && !pmiHV() ? "pmi.hint.aligned" : PMI_MODES.find((m) => m.mode === pmiMode())!.hint)}</div>
      <Show when={pmiNotes().length} fallback={<div class="muted">{t("pmi.none")}</div>}>
        <ul class="pmi-list" aria-label={t("pmi.list")}>
          <For each={pmiNotes()}>
            {(note, i) => (
              <li classList={{ hover: pmiHover() === note.id, lost: !!views().get(note.id)?.lost }} onMouseEnter={() => setPmiHover(note.id)} onMouseLeave={() => setPmiHover(null)}>
                <span class="pmi-num">{i() + 1}</span>
                <span class="pmi-value" title={t(PMI_KIND[note.kind])}>
                  {views().get(note.id)?.text ?? "—"}
                </span>
                <input
                  class="pmi-tol"
                  value={note.tol ?? ""}
                  placeholder={t("pmi.tol")}
                  aria-label={`${t("pmi.tol")} ${i() + 1}`}
                  onChange={(e) => {
                    const tol = e.currentTarget.value.trim();
                    editPmi((l) => {
                      const x = l.find((y) => y.id === note.id);
                      if (!x) return;
                      if (tol) x.tol = tol;
                      else delete x.tol;
                    });
                  }}
                />
                <button class="icon-btn" title={t("pmi.delete")} aria-label={`${t("pmi.delete")} ${i() + 1}`} onClick={() => editPmi((l) => l.splice(l.findIndex((y) => y.id === note.id), 1))}>
                  ×
                </button>
              </li>
            )}
          </For>
        </ul>
        <Show when={[...views().values()].some((x) => x.lost)}>
          <div class="muted meas-warn">{t("pmi.lost")}</div>
        </Show>
      </Show>
    </>
  );
}

/** Labels of the PMI annotations (value and tolerance), which follow the view. */
export function PmiLabels(props: { viewer: Viewer }) {
  const [tick, setTick] = createSignal(0);
  onCleanup(props.viewer.onViewChange(() => setTick((x) => x + 1)));
  const labels = () => {
    void tick();
    if (activeKind() === "drawing") return [];
    const pending = pmiPending();
    return [...(pmiShown() ? pmiNotes() : []), ...(pending ? [pending] : [])].flatMap((n) => {
      const pv = pmiView(props.viewer, n);
      if (!pv) return [];
      return [{ id: pv.id, text: pv.text, lost: pv.lost, ...props.viewer.worldToScreen({ x: pv.label[0], y: pv.label[1], z: pv.label[2] }) }];
    });
  };
  return (
    <For each={labels()}>
      {(l) => (
        <div class="pmi-label" classList={{ lost: l.lost, hover: pmiHover() === l.id || pmiPending()?.id === l.id }} style={{ left: `${l.x}px`, top: `${l.y}px` }} data-pmi={l.id}>
          {l.text}
        </div>
      )}
    </For>
  );
}
const toolTitle = (): string => { const k = TITLES[measure.tool]; return k ? t(k) : (currentModuleTool()?.title() ?? ""); };

/** Floating panel of the measurement results. */
export function MeasurePanel() {
  return (
    <Show when={measure.on && activeKind() !== "drawing" && !modulePicking()}>
      <div class="section-panel measure-panel" classList={{ "liaison-panel": measure.tool === "liaisons", [currentModuleTool()?.panelClass ?? "module-tool-panel"]: !!currentModuleTool()?.panelClass }} role="dialog" aria-label={t("bench.measure")}>
        <div class="section-head">
          <span>{toolTitle()}</span>
          <button class="icon-btn" title={t("meas.close")} aria-label={t("meas.close")} onClick={closeMeasure}>
            ×
          </button>
        </div>
        <Show when={measure.tool === "distance"}>
          <DistanceResults />
        </Show>
        <Show when={measure.tool === "angle"}>
          <AngleResults />
        </Show>
        <Show when={measure.tool === "circle"}>
          <CircleResults />
        </Show>
        <Show when={measure.tool === "mass"}>
          <MassResults />
        </Show>
        <Show when={measure.tool === "liaisons"}>
          <LiaisonResults />
        </Show>
        <Show when={measure.tool === "pmi"}>
          <PmiResults viewer={getViewer()} />
        </Show>
        <Show when={currentModuleTool()}>{(m) => <Dynamic component={m().panel} />}</Show>
      </div>
    </Show>
  );
}

/** Measurement label (distance at the segment midpoint, diameter at the radius midpoint), which follows the view. */
export function MeasureLabel(props: { viewer: Viewer }) {
  const [tick, setTick] = createSignal(0);
  onCleanup(props.viewer.onViewChange(() => setTick((x) => x + 1)));
  const pos = () => {
    void tick();
    let a: number[];
    let b: number[];
    const c = measure.circle;
    if (measure.tool === "circle" && c) {
      a = c.center;
      b = radiusEnd(c);
    } else if (measure.tool === "distance" && measure.points.length === 2) {
      a = measure.points[0]!.point;
      b = measure.points[1]!.point;
    } else return null;
    return props.viewer.worldToScreen({ x: (a[0]! + b[0]!) / 2, y: (a[1]! + b[1]!) / 2, z: (a[2]! + b[2]!) / 2 });
  };
  const text = () => {
    const c = measure.circle;
    if (measure.tool === "circle" && c) return c.closed ? `Ø ${len(c.radius * 2)}` : `R ${len(c.radius)}`;
    const d = distance();
    return d ? len(d.d) : "";
  };
  // Offsets along the axes, at the midpoint of each branch of the path X → Y → Z (only if there are several).
  const legs = () => {
    if (!measure.on || measure.tool !== "distance") return [];
    void tick();
    const l = axisLegs();
    if (l.length < 2) return [];
    return l.map((s) => ({
      text: `Δ${s.axis} ${n(toUnit(Math.abs(s.d)), isInch() ? 4 : 3)}`,
      color: AXIS_COLORS[s.axis],
      ...props.viewer.worldToScreen({ x: (s.a[0] + s.b[0]) / 2, y: (s.a[1] + s.b[1]) / 2, z: (s.a[2] + s.b[2]) / 2 }),
    }));
  };
  return (
    <>
      <For each={legs()}>
        {(l) => (
          <div class="measure-label axis" style={{ left: `${l.x}px`, top: `${l.y}px`, background: l.color }}>
            {l.text}
          </div>
        )}
      </For>
      <Show when={measure.on && pos()}>
        {(p) => (
          <div class="measure-label" style={{ left: `${p().x}px`, top: `${p().y}px` }}>
            {text()}
          </div>
        )}
      </Show>
    </>
  );
}

/** "CdG" and "CdV" markers next to the symbols shown in the view. */
export function CentreLabels(props: { viewer: Viewer }) {
  const [tick, setTick] = createSignal(0);
  onCleanup(props.viewer.onViewChange(() => setTick((x) => x + 1)));
  const labels = () => {
    if (!measure.on || measure.tool !== "mass" || !measure.showCentres || activeKind() === "drawing") return [];
    void tick();
    const r = massReport();
    const out: { key: string; text: string; x: number; y: number }[] = [];
    const at = (p: number[]) => props.viewer.worldToScreen({ x: p[0]!, y: p[1]!, z: p[2]! });
    if (r.cog) out.push({ key: "cog", text: t("meas.cogShort"), ...at(r.cog) });
    if (r.cov && (activeKind() === "assembly" || !r.cog)) out.push({ key: "cov", text: t("meas.covShort"), ...at(r.cov) });
    return out;
  };
  return (
    <For each={labels()}>
      {(l) => (
        <div class={`centre-label ${l.key}`} style={{ left: `${l.x}px`, top: `${l.y}px` }}>
          {l.text}
        </div>
      )}
    </For>
  );
}
