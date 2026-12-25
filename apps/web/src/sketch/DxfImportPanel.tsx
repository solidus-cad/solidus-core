import { createMemo, For, Show } from "solid-js";
import { t } from "../i18n.ts";
import { fmtLen, fromUnit, isInch, unitLabel } from "../units.ts";
import { applyDxf, closeDxf, dxf, dxfResult, setDxf, type DxfAnchor } from "./dxfImport.ts";

/** Units offered for the drawing (millimetres per unit). */
const UNITS: { mm: number; label: string }[] = [
  { mm: 1, label: "mm" },
  { mm: 10, label: "cm" },
  { mm: 1000, label: "m" },
  { mm: 25.4, label: "in" },
  { mm: 304.8, label: "ft" },
];

const num = (s: string) => Number(s.replace(",", "."));

/** Options of the DXF import (left panel of the sketch, while a drawing is loaded). */
export function DxfImportPanel() {
  const d = () => dxf.drawing!;
  const res = createMemo(() => (dxf.open ? dxfResult() : null));
  const rep = () => res()?.report;
  const toggleLayer = (name: string, on: boolean) => setDxf("layers", (ls) => (on ? [...ls, name] : ls.filter((l) => l !== name)));
  const tol = (key: "tinyLength" | "weldTolerance") => (
    <div class="input-unit">
      <input
        data-testid={`dxf-${key}`}
        value={String(+(isInch() ? dxf.cleanup[key] / 25.4 : dxf.cleanup[key]).toPrecision(6))}
        onChange={(e) => {
          const v = fromUnit(num(e.currentTarget.value));
          if (v > 0) setDxf("cleanup", key, v);
        }}
      />
      <span class="unit">{unitLabel()}</span>
    </div>
  );
  const check = (key: "duplicates" | "tiny" | "weld" | "collinear" | "horizontalVertical", label: string, extra?: () => unknown) => (
    <label class="field">
      <span>{label}</span>
      <input type="checkbox" data-testid={`dxf-${key}`} checked={dxf.cleanup[key]} onChange={(e) => setDxf("cleanup", key, e.currentTarget.checked)} />
      {extra?.() as never}
    </label>
  );
  return (
    <Show when={dxf.open && dxf.drawing}>
      <div class="sk-offset sk-dxf" data-testid="sketch-dxf">
        <strong>
          {t("dxf.title")} — {dxf.name}
        </strong>
        <Show when={d().layers.length > 1}>
          <div class="field-group">
            <span>{t("dxf.layers")}</span>
            <For each={d().layers}>
              {(l) => (
                <label class="field">
                  <span>
                    {l.name} ({l.count})
                  </span>
                  <input type="checkbox" checked={dxf.layers.includes(l.name)} onChange={(e) => toggleLayer(l.name, e.currentTarget.checked)} />
                </label>
              )}
            </For>
          </div>
        </Show>
        <label class="field">
          <span>{t("dxf.unit")}</span>
          <select data-testid="dxf-unit" value={String(dxf.unit)} onChange={(e) => setDxf("unit", Number(e.currentTarget.value))}>
            <For each={UNITS}>
              {(u) => (
                <option value={String(u.mm)}>
                  {u.label}
                  {d().unitScale === u.mm ? ` (${t("dxf.detected")})` : ""}
                </option>
              )}
            </For>
          </select>
        </label>
        <Show when={d().unitScale === null}>
          <div class="sk-hint">{t("dxf.noUnit")}</div>
        </Show>
        <label class="field">
          <span>{t("dxf.scale")}</span>
          <input data-testid="dxf-scale" value={String(dxf.scale)} onChange={(e) => num(e.currentTarget.value) > 0 && setDxf("scale", num(e.currentTarget.value))} />
        </label>
        <label class="field">
          <span>{t("dxf.anchor")}</span>
          <select data-testid="dxf-anchor" value={dxf.anchor} onChange={(e) => setDxf("anchor", e.currentTarget.value as DxfAnchor)}>
            <option value="origin">{t("dxf.anchorOrigin")}</option>
            <option value="center">{t("dxf.anchorCenter")}</option>
            <option value="corner">{t("dxf.anchorCorner")}</option>
          </select>
        </label>
        <div class="field">
          <span>{t("dxf.at")}</span>
          <span data-testid="dxf-at">
            {dxf.at.x === 0 && dxf.at.y === 0 ? t("dxf.atOrigin") : `${fmtLen(dxf.at.x)} ; ${fmtLen(dxf.at.y)}`}
          </span>
          <Show when={dxf.at.x !== 0 || dxf.at.y !== 0}>
            <button class="btn" onClick={() => setDxf("at", { x: 0, y: 0 })}>
              {t("dxf.atReset")}
            </button>
          </Show>
        </div>
        <div class="sk-hint">{t("dxf.clickHint")}</div>
        <strong>{t("dxf.cleanup")}</strong>
        {check("duplicates", t("dxf.duplicates"))}
        {check("tiny", t("dxf.tiny"), () => tol("tinyLength"))}
        {check("weld", t("dxf.weld"), () => tol("weldTolerance"))}
        {check("collinear", t("dxf.collinear"))}
        {check("horizontalVertical", t("dxf.hv"))}
        <Show when={rep()}>
          {(r) => (
            <div class="sk-hint" data-testid="dxf-report">
              <div>
                {t("dxf.repCurves")
                  .replace("{lines}", String(r().lines))
                  .replace("{arcs}", String(r().arcs))
                  .replace("{circles}", String(r().circles))
                  .replace("{splines}", String(r().splines))}
              </div>
              <div>
                {t("dxf.repCleanup")
                  .replace("{dup}", String(r().duplicates))
                  .replace("{over}", String(r().overlaps))
                  .replace("{tiny}", String(r().tiny))
                  .replace("{weld}", String(r().welded))
                  .replace("{col}", String(r().collinear))}
              </div>
              <div>
                {t("dxf.repJoints")
                  .replace("{junctions}", String(r().junctions))
                  .replace("{hv}", String(r().hv))
                  .replace("{open}", String(r().openEnds))}
              </div>
              <Show when={Object.keys(d().skipped).length}>
                <div>
                  {t("dxf.skipped")}{" "}
                  {Object.entries(d().skipped)
                    .map(([k, v]) => `${k} ×${v}`)
                    .join(", ")}
                </div>
              </Show>
            </div>
          )}
        </Show>
        <div class="panel-actions">
          <button class="btn primary" disabled={!res() || res()!.geometry.length === 0} onClick={applyDxf}>
            {t("dxf.apply")}
          </button>
          <button class="btn" onClick={closeDxf}>
            {t("prop.cancel")}
          </button>
        </div>
      </div>
    </Show>
  );
}
