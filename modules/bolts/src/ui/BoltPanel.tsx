import { createSignal, For, Show } from "solid-js";
import { GRADES, SCREW_STANDARDS, SIZES, tightening, torqueTable, type Grade, type ScrewStandard } from "../engine/index.ts";
import { BOLT_ICON, designationOf } from "./feature.ts";
import { assemblyFasteners, bolting, closeBolting, insertBolts, plan, setOption, type HolePlan } from "./session.ts";
import { bt } from "./texts.ts";

/** Number in the interface language ("24,6" in French). */
export const fmt = (v: number, digits = 1): string => v.toLocaleString(document.documentElement.lang || "en", { maximumFractionDigits: digits });

/** Left panel of the bolting wizard (replaces the assembly tree while it is open). */
export function BoltPanel() {
  const o = () => bolting.options;
  const [table, setTable] = createSignal(false);
  const ok = () => {
    const p = plan();
    return p.status === "ok" ? p.holes : null;
  };
  const first = (): HolePlan | undefined => ok()?.[0];
  const torque = () => {
    const h = first();
    return h ? tightening({ d: h.joint.d, grade: o().grade, mu: o().mu, head: o().standard }) : null;
  };
  /** Items of the plan with their quantities (same length for all the holes when they are identical). */
  const items = () => {
    const holes = ok();
    if (!holes) return [];
    const n = new Map<string, number>();
    const inc = (k: string, by = 1) => n.set(k, (n.get(k) ?? 0) + by);
    for (const h of holes) {
      const d = h.joint.d;
      inc(designationOf({ kind: "screw", standard: o().standard, d, length: h.length.length, grade: o().grade }));
      const washers = (o().washerHead ? 1 : 0) + (h.joint.kind === "through" && o().washerNut ? 1 : 0);
      if (washers) inc(designationOf({ kind: "washer", standard: "ISO 7089", d, grade: o().grade }), washers);
      if (h.joint.kind === "through") inc(designationOf({ kind: "nut", standard: "ISO 4032", d, grade: o().grade }));
    }
    return [...n];
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") closeBolting();
  };
  const mm = (v: number) => `${fmt(v, 2)} mm`;

  return (
    <div class="property-panel bolt-panel" onKeyDown={keys}>
      <div class="panel-header">
        <span class="icon" innerHTML={BOLT_ICON} />
        <h2>{bt("title")}</h2>
      </div>
      <div class="panel-actions">
        <button class="btn primary" disabled={!ok()} onClick={() => insertBolts()}>
          {bt("insert")}
        </button>
        <button class="btn" onClick={closeBolting}>
          ✕ {bt("close")}
        </button>
      </div>
      <Show when={plan().status === "idle"}>
        <p class="field-hint bolt-pick">{bt("pick")}</p>
      </Show>
      <Show when={plan().status === "wait"}>
        <p class="field-hint">{bt("meshWait")}</p>
      </Show>
      <Show when={(() => { const p = plan(); return p.status === "error" ? p.message : null; })()}>
        {(m) => (
          <div class="panel-error" role="alert">
            {m()}
          </div>
        )}
      </Show>
      <Show when={first()}>
        {(h) => (
          <div class="bolt-joint">
            <p>
              <strong>{bt(h().joint.kind === "through" ? "through" : "tapped")}</strong> — M{h().joint.d}
            </p>
            <p>
              {bt("holes")} : {ok()!.length} · {bt("grip")} : {mm(h().joint.grip)}
              {h().joint.counterbore ? ` (${bt("counterbore")})` : ""}
              <Show when={h().joint.threadLength !== undefined}>
                {" "}· {bt("thread")} : {mm(h().joint.threadLength!)}
              </Show>
            </p>
          </div>
        )}
      </Show>

      <label class="field">
        <span>{bt("screw")}</span>
        <select value={o().standard} onChange={(e) => setOption("standard", e.currentTarget.value as ScrewStandard)}>
          <For each={SCREW_STANDARDS}>{(s) => <option value={s}>{bt(`std.${s}` as "std.ISO 4762")}</option>}</For>
        </select>
      </label>
      <label class="field">
        <span>{bt("grade")}</span>
        <select value={o().grade} onChange={(e) => setOption("grade", e.currentTarget.value as Grade)}>
          <For each={GRADES}>{(g) => <option value={g}>{g}</option>}</For>
        </select>
      </label>
      <label class="field">
        <span>{bt("size")}</span>
        <select value={String(o().size)} onChange={(e) => setOption("size", Number(e.currentTarget.value))}>
          <option value="0">{first() ? `M${first()!.joint.d} (auto)` : "auto"}</option>
          <For each={SIZES}>{(d) => <option value={String(d)}>M{d}</option>}</For>
        </select>
      </label>
      <label class="check">
        <input type="checkbox" checked={o().washerHead} onChange={(e) => setOption("washerHead", e.currentTarget.checked)} />
        {bt("washerHead")}
      </label>
      <Show when={first()?.joint.kind !== "tapped"}>
        <label class="check">
          <input type="checkbox" checked={o().washerNut} onChange={(e) => setOption("washerNut", e.currentTarget.checked)} />
          {bt("washerNut")}
        </label>
      </Show>
      <Show when={first()?.joint.kind === "tapped"}>
        <label class="field">
          <span>{bt("engagement")}</span>
          <input type="number" min="1" max="3" step="0.1" value={o().engagement} onChange={(e) => setOption("engagement", Number(e.currentTarget.value) || 1.5)} />
        </label>
      </Show>
      <label class="check">
        <input type="checkbox" checked={o().allSimilar} onChange={(e) => setOption("allSimilar", e.currentTarget.checked)} />
        {bt("allSimilar")}
      </label>
      <Show when={first()?.joint.kind === "through"}>
        <button class="link-btn" onClick={() => setOption("flip", !o().flip)}>
          ⇅ {bt("flip")}
        </button>
      </Show>
      <label class="field" title={bt("frictionHint")}>
        <span>{bt("friction")}</span>
        <input type="number" min="0.04" max="0.5" step="0.01" value={o().mu} onChange={(e) => setOption("mu", Math.min(0.5, Math.max(0.04, Number(e.currentTarget.value) || 0.12)))} />
        <small class="field-hint">{bt("frictionHint")}</small>
      </label>

      <Show when={first()}>
        {(h) => (
          <div class="bolt-result" aria-label={bt("title")}>
            <ul class="bolt-items">
              <For each={items()}>
                {([name, n]) => (
                  <li>
                    {n} × {name}
                  </li>
                )}
              </For>
            </ul>
            <p class="bolt-length">
              {bt("length")} : {h().length.length} mm ({bt("required")} {mm(h().length.required)}
              {h().length.protrusion !== undefined ? `, ${bt("protrusion")} ${mm(h().length.protrusion!)}` : ""}
              {h().length.engagement !== undefined ? `, ${bt("engaged")} ${mm(h().length.engagement!)}` : ""})
            </p>
            <For each={h().length.warnings}>{(w) => <p class="panel-error">{bt(`warn.${w}`)}</p>}</For>
            <Show when={torque()}>
              {(t) => (
                <p class="bolt-torque">
                  <strong>
                    {bt("torque")} : {fmt(t().torque)} N·m
                  </strong>{" "}
                  — {bt("preload")} {fmt(t().preload / 1000)} kN
                  <br />
                  <small class="field-hint">
                    {bt("vdi")} · μ {fmt(o().mu, 2)}
                  </small>
                </p>
              )}
            </Show>
          </div>
        )}
      </Show>

      <div class="bolt-assembly">
        <h3>{bt("inAssembly")}</h3>
        <Show when={assemblyFasteners().length} fallback={<p class="field-hint">{bt("none")}</p>}>
          <ul class="bolt-list">
            <For each={assemblyFasteners()}>
              {(f) => (
                <li>
                  {f.count} × {f.designation}
                  <Show when={f.data.kind !== "washer"}>
                    {" "}— {fmt(f.data.torque)} N·m (μ {fmt(f.data.mu, 2)})
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>

      <button class="link-btn" onClick={() => setTable(!table())} aria-expanded={table()}>
        {table() ? "▾" : "▸"} {bt("table")}
      </button>
      <Show when={table()}>
        <table class="bolt-table" style={{ "font-size": "11px", "border-collapse": "collapse", width: "100%" }}>
          <thead>
            <tr>
              <th />
              <For each={GRADES}>{(g) => <th>{g}</th>}</For>
            </tr>
          </thead>
          <tbody>
            <For each={torqueTable(o().mu, o().standard)}>
              {(row) => (
                <tr>
                  <th>M{row.d}</th>
                  <For each={row.cells}>{(c) => <td style={{ "text-align": "right" }}>{fmt(c.torque)}</td>}</For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <small class="field-hint">
          {bt("vdi")} · μ {fmt(o().mu, 2)}
        </small>
      </Show>
    </div>
  );
}
