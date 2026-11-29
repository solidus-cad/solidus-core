/** Reading the machine-readable report of a cadmpeg conversion (`--report`, JSON), for ConversionDialog. */

/** Losses and findings of a cadmpeg report (any depth): severity, code, message. */
export function reportItems(text: string | null): { severity: string; code: string; message: string }[] {
  if (!text) return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const out: { severity: string; code: string; message: string }[] = [];
  const visit = (v: unknown, depth: number): void => {
    if (out.length >= 200 || depth > 12 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) return void v.forEach((x) => visit(x, depth + 1));
    const o = v as Record<string, unknown>;
    if (typeof o.message === "string" && (typeof o.code === "string" || typeof o.severity === "string")) {
      out.push({ severity: String(o.severity ?? ""), code: String(o.code ?? ""), message: o.message });
      return;
    }
    Object.values(o).forEach((x) => visit(x, depth + 1));
  };
  visit(json, 0);
  return out;
}
