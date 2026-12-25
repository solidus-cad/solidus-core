import { For, Show, createMemo, onMount, type JSX } from "solid-js";
import { isDesktop } from "@app/desktop.ts";
import { dot, type Criterion, type LatticeKind, type V3 } from "../engine/index.ts";
import { pt, ptf, type PKey } from "../texts.ts";
import { COLORS, css } from "./display.ts";
import { export3mf, loadSlicers, openInSlicer, slicers } from "./export.ts";
import { analysis, clearLattice, generateLattice, lattice, print, setPrint, type PrintView } from "./session.ts";

/** Content of the measurement panel while the 3D printing tool is the current tool of the Tools workbench. */

const cm2 = (mm2: number) => (mm2 / 100).toFixed(1);
const cm3 = (mm3: number) => (mm3 / 1000).toFixed(1);
const mm = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "—");

const AXES: [V3, string][] = [
  [[0, 0, -1], "−Z"],
  [[0, 0, 1], "+Z"],
  [[1, 0, 0], "+X"],
  [[-1, 0, 0], "−X"],
  [[0, 1, 0], "+Y"],
  [[0, -1, 0], "−Y"],
];
const downLabel = (down: V3, face: number) => (face >= 0 ? `${pt("face")} ${face + 1}` : (AXES.find(([a]) => dot(a, down) > 0.9999)?.[1] ?? "?"));

function Num(props: { label: string; value: number; min?: number; max?: number; step?: number; unit?: string; onChange: (v: number) => void; name?: string }) {
  return (
    <label style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "8px" }}>
      <span>{props.label}</span>
      <span style={{ display: "flex", "align-items": "center", gap: "4px" }}>
        <input
          type="number"
          name={props.name}
          aria-label={props.label}
          style={{ width: "64px" }}
          value={props.value}
          min={props.min}
          max={props.max}
          step={props.step ?? "any"}
          onChange={(e) => {
            const v = Number(e.currentTarget.value);
            if (Number.isFinite(v) && (props.min === undefined || v >= props.min)) props.onChange(v);
            else e.currentTarget.value = String(props.value);
          }}
        />
        <Show when={props.unit}>
          <span class="muted">{props.unit}</span>
        </Show>
      </span>
    </label>
  );
}

const Row = (props: { label: string; value: string; testid?: string; bad?: boolean }) => (
  <div style={{ display: "flex", "justify-content": "space-between", gap: "8px", color: props.bad ? "var(--danger, #d6336c)" : undefined }}>
    <span>{props.label}</span>
    <strong data-testid={props.testid}>{props.value}</strong>
  </div>
);

const Section = (props: { title: PKey; children: JSX.Element }) => (
  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "border-top": "1px solid var(--border)", "padding-top": "6px" }}>
    <strong>{pt(props.title)}</strong>
    {props.children}
  </div>
);

const Swatch = (props: { color: [number, number, number]; label: PKey }) => (
  <span style={{ display: "inline-flex", "align-items": "center", gap: "4px", "margin-right": "8px" }}>
    <span style={{ width: "10px", height: "10px", "border-radius": "2px", background: css(props.color) }} />
    {pt(props.label)}
  </span>
);

export function PrintPanel() {
  onMount(loadSlicers);
  const current = createMemo(() => {
    const d = analysis.down();
    return d ? analysis.list().findIndex((c) => dot(c.down, d) > 0.99999) : -1;
  });
  return (
    <div class="print3d" style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
        <Show when={analysis.mesh()} fallback={<p class="muted">{pt("noPart")}</p>}>
          <label style={{ display: "flex", "justify-content": "space-between", "align-items": "center" }}>
            <span>{pt("show")}</span>
            <select aria-label={pt("show")} value={print.view} onChange={(e) => setPrint("view", e.currentTarget.value as PrintView)}>
              <option value="overhang">{pt("view.overhang")}</option>
              <option value="walls">{pt("view.walls")}</option>
              <Show when={lattice()}>
                <option value="lattice">{pt("view.lattice")}</option>
              </Show>
            </select>
          </label>

          <Section title="sec.orient">
            <label style={{ display: "flex", "justify-content": "space-between", "align-items": "center" }}>
              <span>{pt("criterion")}</span>
              <select aria-label={pt("criterion")} value={print.criterion} onChange={(e) => setPrint({ criterion: e.currentTarget.value as Criterion, down: null, turn: 0 })}>
                <option value="support">{pt("crit.support")}</option>
                <option value="height">{pt("crit.height")}</option>
                <option value="contact">{pt("crit.contact")}</option>
              </select>
            </label>
            <div style={{ "max-height": "150px", overflow: "auto" }}>
              <table class="print3d-candidates" style={{ width: "100%", "border-collapse": "collapse", "font-size": "11px" }}>
                <thead>
                  <tr>
                    <th style={{ "text-align": "left" }}>{pt("col.down")}</th>
                    <th>{pt("col.support")}</th>
                    <th>{pt("col.overhang")}</th>
                    <th>{pt("col.height")}</th>
                    <th>{pt("col.contact")}</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={analysis.list()}>
                    {(c, i) => (
                      <tr
                        data-down={c.down.map((x) => x.toFixed(3)).join(",")}
                        style={{ cursor: "pointer", background: current() === i() ? "var(--accent-soft, rgb(80 140 220 / 0.18))" : undefined, "text-align": "right" }}
                        onClick={() => setPrint({ down: c.down, turn: 0 })}
                      >
                        <td style={{ "text-align": "left" }}>{downLabel(c.down, c.face)}</td>
                        <td>{cm3(c.supportVolume)}</td>
                        <td>{cm2(c.overhangArea)}</td>
                        <td>{mm(c.height)}</td>
                        <td>{cm2(c.bedArea)}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
            <p class="muted">{pt("orientRule")}</p>
            <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
              <button classList={{ active: print.picking }} aria-pressed={print.picking} onClick={() => setPrint("picking", !print.picking)}>
                {pt("pickFace")}
              </button>
              <button onClick={() => setPrint({ down: [0, 0, -1], turn: 0 })}>{pt("original")}</button>
            </div>
            <Show when={print.picking}>
              <p class="muted">{pt("pickHint")}</p>
            </Show>
            <Num label={pt("rotZ")} value={print.turn} step={15} unit="°" onChange={(v) => setPrint("turn", v)} />
          </Section>

          <Section title="sec.overhang">
            <Num label={pt("angle")} name="angle" value={print.angle} min={0} max={89} unit="°" onChange={(v) => setPrint("angle", v)} />
            <Show when={analysis.overhang()}>
              {(o) => (
                <>
                  <Row label={pt("overhangArea")} value={`${cm2(o().overhangArea)} cm²`} testid="overhang-area" />
                  <Row label={pt("supportVolume")} value={`${cm3(o().supportVolume)} cm³`} testid="support-volume" />
                  <Row label={pt("height")} value={`${mm(o().height)} mm`} testid="print-height" />
                  <Row label={pt("bedArea")} value={`${cm2(o().bedArea)} cm²`} />
                </>
              )}
            </Show>
            <div class="muted">
              <Swatch color={COLORS.ok} label="legend.ok" />
              <Swatch color={COLORS.overhang} label="legend.overhang" />
              <Swatch color={COLORS.bed} label="legend.bed" />
            </div>
            <p class="muted">{pt("overhangRule")}</p>
          </Section>

          <Section title="sec.walls">
            <Num label={pt("minWall")} value={print.minWall} min={0.05} step={0.1} unit="mm" onChange={(v) => setPrint({ minWall: v, view: "walls" })} />
            <Num label={pt("minHole")} value={print.minHole} min={0.05} step={0.1} unit="mm" onChange={(v) => setPrint({ minHole: v, view: "walls" })} />
            <Show when={print.view === "walls"} fallback={<button onClick={() => setPrint("view", "walls")}>{pt("view.walls")}</button>}>
              <Show when={analysis.walls()}>
                {(w) => (
                  <>
                    <Row label={pt("thinnest")} value={`${mm(w().min)} mm`} testid="thinnest" bad={w().min < print.minWall} />
                    <Row label={pt("thinArea")} value={`${cm2(w().thinArea)} cm²`} bad={w().thinArea > 0} />
                  </>
                )}
              </Show>
              <Row
                label={pt("holes")}
                value={analysis.holes().length ? analysis.holes().map((h) => `Ø${h.diameter.toFixed(2)}`).join(", ") : pt("none")}
                bad={analysis.holes().length > 0}
              />
              <div class="muted">
                <Swatch color={COLORS.thin} label="legend.thin" />
              </div>
            </Show>
            <p class="muted">{pt("wallsRule")}</p>
          </Section>

          <Section title="sec.lattice">
            <label style={{ display: "flex", "justify-content": "space-between", "align-items": "center" }}>
              <span>{pt("kind")}</span>
              <select aria-label={pt("kind")} value={print.lattice.kind} onChange={(e) => setPrint("lattice", "kind", e.currentTarget.value as LatticeKind)}>
                <option value="cubic">{pt("k.cubic")}</option>
                <option value="octet">{pt("k.octet")}</option>
                <option value="gyroid">{pt("k.gyroid")}</option>
              </select>
            </label>
            <Num label={pt("pitch")} value={print.lattice.pitch} min={1} unit="mm" onChange={(v) => setPrint("lattice", "pitch", v)} />
            <Num label={pt("thickness")} value={print.lattice.thickness} min={0.2} step={0.1} unit="mm" onChange={(v) => setPrint("lattice", "thickness", v)} />
            <Num label={pt("shell")} value={print.lattice.shell} min={0} step={0.1} unit="mm" onChange={(v) => setPrint("lattice", "shell", v)} />
            <div style={{ display: "flex", gap: "6px" }}>
              <button disabled={print.busy} onClick={generateLattice}>
                {print.busy ? pt("computing") : pt("generate")}
              </button>
              <Show when={lattice()}>
                <button onClick={clearLattice}>{pt("clearLattice")}</button>
              </Show>
            </div>
            <Show when={lattice()}>
              {(l) => (
                <>
                  <span data-testid="lattice-info">
                    {ptf("latticeInfo", {
                      n: (l().mesh.indices.length / 3).toLocaleString(),
                      v: cm3(l().volume),
                      p: Math.round((100 * l().volume) / Math.max(1e-9, analysis.solidVolume())),
                    })}
                  </span>
                  <label>
                    <input type="checkbox" checked={print.useLattice} onChange={(e) => setPrint("useLattice", e.currentTarget.checked)} /> {pt("useLattice")}
                  </label>
                </>
              )}
            </Show>
            <p class="muted">{pt("latticeNote")}</p>
          </Section>

          <Section title="sec.plate">
            <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
              <span>{pt("plateSize")}</span>
              <span style={{ display: "flex", gap: "4px", "align-items": "center" }}>
                <input type="number" aria-label="X" style={{ width: "56px" }} value={print.plate.width} min={10} onChange={(e) => setPrint("plate", "width", Math.max(10, Number(e.currentTarget.value) || 10))} />×
                <input type="number" aria-label="Y" style={{ width: "56px" }} value={print.plate.depth} min={10} onChange={(e) => setPrint("plate", "depth", Math.max(10, Number(e.currentTarget.value) || 10))} />
              </span>
            </div>
            <Num label={pt("copies")} name="copies" value={print.plate.copies} min={1} max={100} step={1} onChange={(v) => setPrint("plate", "copies", Math.max(1, Math.round(v)))} />
            <Num label={pt("gap")} value={print.plate.gap} min={0} unit="mm" onChange={(v) => setPrint("plate", "gap", v)} />
            <Show when={analysis.plate()?.overflow}>
              <p style={{ color: "var(--danger, #d6336c)" }}>{pt("overflow")}</p>
            </Show>
            <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
              <button onClick={() => void export3mf()}>{pt("export3mf")}</button>
              <For each={slicers() ?? []}>{(s) => <button onClick={() => void openInSlicer(s)}>{ptf("openIn", { name: s.label })}</button>}</For>
            </div>
            <p class="muted">{isDesktop ? (slicers()?.length === 0 ? pt("noSlicer") : pt("exportNote")) : pt("webSlicer")}</p>
          </Section>
        </Show>
    </div>
  );
}
