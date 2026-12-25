import { createEffect, createSignal, For, Show } from "solid-js";
import { formatTableParam, parseClipboardTable, parseTableParam, type TableColumn } from "@solidus-cad/sdk";
import { t, tx } from "../i18n.ts";
import { preview } from "./FeatureTree.tsx";

const UNIT: Record<TableColumn["kind"], string> = { length: "mm", angle: "°", number: "", percent: "%" };

/**
 * Table parameter (ParamSpec `kind: "table"`): one row per element, one expression per cell. Rows are added and
 * removed with the buttons; cells copied from a spreadsheet or a CSV file are pasted from the button (clipboard) or
 * straight into a cell (they overwrite from that cell on, like a spreadsheet).
 */
export function TableField(p: { label: string; columns: TableColumn[]; value: string; onValue: (v: string) => void; onKeyDown?: (e: KeyboardEvent) => void }) {
  // Local rows: an empty row being typed stays visible even though the stored value drops it.
  const [rows, setRows] = createSignal<string[][]>(parseTableParam(p.value));
  createEffect(() => {
    if (formatTableParam(rows()) !== formatTableParam(parseTableParam(p.value))) setRows(parseTableParam(p.value));
  });
  const [note, setNote] = createSignal("");
  const width = () => p.columns.length;
  const commit = (next: string[][]) => {
    setRows(next);
    p.onValue(formatTableParam(next));
  };
  const setCell = (r: number, c: number, v: string) => {
    const next = rows().map((row) => [...row]);
    while (next.length <= r) next.push([]);
    while (next[r]!.length <= c) next[r]!.push("");
    next[r]![c] = v;
    commit(next);
  };
  /** Pasted block written from (r, c) on, rows added as needed. */
  const paste = (block: string[][], r: number, c: number) => {
    if (!block.length) {
      setNote(t("table.pasteEmpty"));
      return;
    }
    const next = rows().map((row) => [...row]);
    block.forEach((cells, i) => {
      while (next.length <= r + i) next.push([]);
      const row = next[r + i]!;
      cells.slice(0, width() - c).forEach((v, j) => {
        while (row.length <= c + j) row.push("");
        row[c + j] = v;
      });
    });
    commit(next);
    setNote(t("table.pasted").replace("{n}", String(block.length)));
  };
  const fromClipboard = async () => {
    try {
      paste(parseClipboardTable(await navigator.clipboard.readText()), rows().length, 0);
    } catch {
      setNote(t("table.clipboardDenied"));
    }
  };
  const onCellPaste = (e: ClipboardEvent, r: number, c: number) => {
    const text = e.clipboardData?.getData("text/plain") ?? "";
    // A single value is pasted by the input itself.
    if (!/[\t\n;]/.test(text.trim())) return;
    e.preventDefault();
    paste(parseClipboardTable(text), r, c);
  };

  return (
    <div class="field table-field">
      <span>{p.label}</span>
      <table style={{ "border-collapse": "collapse", width: "100%" }}>
        <thead>
          <tr>
            <th style={{ width: "1.5em" }} />
            <For each={p.columns}>
              {(col) => (
                <th style={{ "font-weight": "normal", "text-align": "left", "font-size": "0.85em" }}>
                  {tx(col.label)}
                  <Show when={UNIT[col.kind]}> ({UNIT[col.kind]})</Show>
                </th>
              )}
            </For>
            <th />
          </tr>
        </thead>
        <tbody>
          <For each={rows()}>
            {(row, r) => (
              <tr class="table-row">
                <td style={{ "font-size": "0.8em", opacity: "0.7" }}>{r() + 1}</td>
                <For each={p.columns}>
                  {(col, c) => {
                    const v = () => row[c()] ?? "";
                    const invalid = () => (v().trim() === "" ? !col.optional : !!preview(v()).error);
                    return (
                      <td>
                        <input
                          class="table-cell"
                          classList={{ invalid: invalid() }}
                          style={{ width: "100%", "min-width": "3em", "box-sizing": "border-box", ...(invalid() ? { outline: "1px solid var(--danger, #d33)" } : {}) }}
                          aria-label={`${tx(col.label)} ${r() + 1}`}
                          value={v()}
                          spellcheck={false}
                          onChange={(e) => setCell(r(), c(), e.currentTarget.value)}
                          onPaste={(e) => onCellPaste(e, r(), c())}
                          onKeyDown={p.onKeyDown}
                        />
                      </td>
                    );
                  }}
                </For>
                <td>
                  <button class="link-btn" title={t("table.removeRow")} aria-label={`${t("table.removeRow")} ${r() + 1}`} onClick={() => commit(rows().filter((_, i) => i !== r()))}>
                    ✕
                  </button>
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <div style={{ display: "flex", gap: "0.5em", "margin-top": "0.3em" }}>
        <button class="btn" onClick={() => setRows([...rows(), []])}>
          + {t("table.addRow")}
        </button>
        <button class="btn" onClick={() => void fromClipboard()}>
          {t("table.paste")}
        </button>
      </div>
      <small class="field-hint">{note() || t("table.hint")}</small>
    </div>
  );
}
