/**
 * Table parameters (ParamSpec `kind: "table"`): rows of cells, each cell an expression like any other parameter
 * ("12.5", "d/2", "ecart*3"). Stored in `Feature.params` as JSON (`[["0","0","0"],["30","0","0","45"]]`), evaluated
 * by the client before the kernel (`prepared.tables.<key>`: rows of numbers).
 */

/** Rows of a table parameter; an invalid or empty value gives no row. */
export function parseTableParam(raw: string | undefined): string[][] {
  if (!raw || !raw.trim().startsWith("[")) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(Array.isArray).map((row: unknown[]) => row.map((c) => (c === null || c === undefined ? "" : String(c))));
  } catch {
    return [];
  }
}

/** Stored value of a table: trailing empty cells and entirely empty rows are dropped. */
export function formatTableParam(rows: readonly (readonly string[])[]): string {
  const clean = rows
    .map((r) => {
      const out = r.map((c) => c.trim());
      while (out.length && out[out.length - 1] === "") out.pop();
      return out;
    })
    .filter((r) => r.length > 0);
  return JSON.stringify(clean);
}

/**
 * Cells pasted from a spreadsheet or a CSV file: rows by line, cells separated by tabs (spreadsheets), semicolons
 * (French CSV, decimal comma accepted) or commas. A first row without any number (column titles) is dropped.
 */
export function parseClipboardTable(text: string): string[][] {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim() !== "");
  if (!lines.length) return [];
  const sep = lines.some((l) => l.includes("\t")) ? "\t" : lines.some((l) => l.includes(";")) ? ";" : ",";
  const rows = lines.map((l) =>
    l.split(sep).map((c) => {
      const t = c.trim().replace(/^"(.*)"$/, "$1");
      // Decimal comma ("12,5") when the comma does not separate the cells.
      return sep !== "," && /^[-+]?\d+,\d+$/.test(t) ? t.replace(",", ".") : t;
    }),
  );
  if (rows.length && !rows[0]!.some((c) => /\d/.test(c))) rows.shift();
  return rows;
}

/**
 * Evaluates the cells of a table (empty cells: missing, NaN for the kernel). The first error is reported with its
 * row (1-based), in French like the other messages of the preparation.
 */
export function evaluateTable(raw: string | undefined, evaluate: (expr: string) => number): { rows: number[][]; error?: string } {
  const rows: number[][] = [];
  const cells = parseTableParam(raw);
  for (let i = 0; i < cells.length; i++) {
    const row: number[] = [];
    for (const c of cells[i]!) {
      if (c.trim() === "") {
        row.push(Number.NaN);
        continue;
      }
      try {
        row.push(evaluate(c));
      } catch (e) {
        return { rows, error: `Tableau, ligne ${i + 1} : ${(e as Error).message}` };
      }
    }
    rows.push(row);
  }
  return { rows };
}
