import { createEffect, onCleanup } from "solid-js";
import { effectiveParameters, evaluate, resolveParameters, threadSpec, type GeomRef, type PartDocument } from "@solidus-cad/sdk";
import { threadHelix, type Viewer } from "@solidus-cad/viewer";
import { state } from "./store.ts";
import { activeKind } from "./workspace.ts";

/** Cosmetic threads of the part (active "thread" features, before the rollback bar): face reference and helix. */
export function cosmeticThreads(doc: PartDocument): { ref: GeomRef; pitch: number; length?: number; reverse: boolean }[] {
  let scope: ReturnType<typeof resolveParameters>["scope"] | null = null;
  const out: { ref: GeomRef; pitch: number; length?: number; reverse: boolean }[] = [];
  for (const f of doc.features.slice(0, doc.rollback)) {
    if (f.type !== "thread" || f.suppressed || f.params.mode === "modeled") continue;
    const ref = f.refs?.find((r) => r.group === "face" || !r.group);
    if (!ref) continue;
    const num = (k: string) => {
      try {
        scope ??= resolveParameters(effectiveParameters(doc)).scope;
        return evaluate(String(f.params[k] ?? ""), scope);
      } catch {
        return Number.NaN;
      }
    };
    const th = threadSpec(f.params, num);
    if (!th) continue;
    out.push({ ref, pitch: th.pitch, length: f.params.lengthMode === "length" ? num("length") : undefined, reverse: f.params.reverse === "yes" });
  }
  return out;
}

/** Thin helices of the cosmetic threads on their faces, redrawn after each recompute (called by the Viewport). */
export function bindThreads(v: Viewer): void {
  createEffect(() => {
    void state.mass; // recomputed: the mesh changed
    void state.statuses;
    const threads = activeKind() === "part" ? cosmeticThreads(state.doc) : [];
    // The mesh of the recompute is shown right after the state update.
    const timer = setTimeout(() => {
      const m = v.meshShown();
      const lines: [number, number, number][][] = [];
      for (const t of m ? threads : []) {
        const hit = v.matchFace(t.ref);
        const helix = hit ? threadHelix(m!, hit.index, t.pitch, t.length, t.reverse) : null;
        if (helix) lines.push(helix);
      }
      v.setThreadMarks(lines);
    }, 0);
    onCleanup(() => clearTimeout(timer));
  });
}
