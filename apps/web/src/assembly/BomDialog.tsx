import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n.ts";
import { writeXlsx } from "../xlsx.ts";
import { saveBlob } from "../files.ts";
import { bom as bomOf, bomTable as tableOf, exportBomCsv, setBomConfiguration, setWs, ws } from "../workspace.ts";

/** Bill of materials of the active assembly, exportable as .csv and .xlsx. */
export function BomDialog() {
  // Configuration listed (« per configuration » BOM); null: the active one.
  const [cfg, setCfg] = createSignal<string | null>(null);
  const bom = () => bomOf(cfg());
  const bomTable = () => tableOf(cfg());
  const choose = (v: string) => {
    setCfg(v || null);
    setBomConfiguration(v || null);
  };
  const fmt = (v: number | null) => (v === null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: 3 }));
  const total = () => bom().reduce((n, r) => (r.mass === null ? n : n + r.mass * r.quantity), 0);

  return (
    <Show when={ws.bomOpen && ws.asm}>
      <div
        class="dialog-backdrop"
        onClick={() => {
          choose("");
          setWs("bomOpen", false);
        }}
      >
        <div class="dialog wide" role="dialog" aria-modal="true" aria-label={t("asm.bom")} onClick={(e) => e.stopPropagation()}>
          <h2>
            {t("asm.bom")} — {ws.asm!.name}
          </h2>
          <Show when={ws.asm!.configurations?.length}>
            <label class="field">
              <span>{t("asm.cfg.bomOf")}</span>
              <select class="bom-config" value={cfg() ?? ws.asm!.activeConfiguration ?? ""} onChange={(e) => choose(e.currentTarget.value === ws.asm!.activeConfiguration ? "" : e.currentTarget.value)}>
                <For each={ws.asm!.configurations}>{(c) => <option value={c.id}>{c.name}{c.id === ws.asm!.activeConfiguration ? ` (${t("asm.cfg.activeMark")})` : ""}</option>}</For>
              </select>
            </label>
          </Show>
          <table class="bom-table">
            <thead>
              <tr>
                <For each={bomTable()[0]}>{(h) => <th>{h}</th>}</For>
              </tr>
            </thead>
            <tbody>
              <For each={bom()}>
                {(r) => (
                  <tr>
                    <td>{r.item}</td>
                    <td>{r.reference}</td>
                    <td>{r.designation}</td>
                    <td>{r.material}</td>
                    <td class="num">{r.quantity}</td>
                    <td class="num">{fmt(r.mass)}</td>
                  </tr>
                )}
              </For>
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>{t("bom.total")}</td>
                <td class="num">{bom().reduce((n, r) => n + r.quantity, 0)}</td>
                <td class="num">{fmt(total())}</td>
              </tr>
            </tfoot>
          </table>
          <div class="panel-actions">
            <button class="btn" onClick={() => void exportBomCsv()}>
              ⇩ CSV
            </button>
            <button
              class="btn"
              onClick={() =>
                void saveBlob(writeXlsx(bomTable(), "Nomenclature"), `${ws.asm!.name}-nomenclature.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx").catch(() => {})
              }
            >
              ⇩ XLSX
            </button>
            <button
              class="btn primary"
              onClick={() => {
                choose("");
                setWs("bomOpen", false);
              }}
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
