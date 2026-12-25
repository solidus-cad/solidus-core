import { createEffect, createRoot, on } from "solid-js";
import { measure } from "../measure.ts";
import { activeKind, asmLeaves, resolveParts, ws } from "../workspace.ts";
import { lightParts } from "./lightState.ts";

/**
 * Automatic resolution of the lightweight parts (lightState.ts): a part shown from its file mesh is recomputed by the
 * kernel as soon as it is measured (points, edges, circles picked on it in the Tools tab) or targeted by a constraint
 * being created or edited. Editing it (its tab, edit in place) recomputes it anyway (workspace.ts notePartMesh).
 */

/** Parts of the occurrences (leaf keys or their prefixes) that are lightweight. */
function lightPartsOf(keys: readonly (string | null | undefined)[]): string[] {
  const light = lightParts();
  if (!light.size) return [];
  const wanted = keys.filter((k): k is string => !!k);
  if (!wanted.length) return [];
  return asmLeaves()
    .filter((l) => light.has(l.partId) && wanted.some((k) => l.key === k || l.key.startsWith(`${k}/`) || k.startsWith(`${l.key}/`)))
    .map((l) => l.partId);
}

function resolveKeys(keys: readonly (string | null | undefined)[]): void {
  if (activeKind() !== "assembly") return;
  const ids = lightPartsOf(keys);
  if (ids.length) resolveParts(ids);
}

let started = false;

/** Starts the automatic resolution (once, from the assembly tree). */
export function watchLightweight(): void {
  if (started) return;
  started = true;
  createRoot(() => {
    // Measured.
    createEffect(() => {
      if (!measure.on) return;
      resolveKeys([...measure.points.map((p) => p.key), ...measure.lines.map((d) => d.key), measure.circle?.key]);
    });
    // Constraint being created: its first element; constraint edited: both.
    createEffect(() => resolveKeys([ws.mateDraft?.a?.component]));
    createEffect(() => {
      const m = ws.mateEdit ? ws.asm?.mates.find((x) => x.id === ws.mateEdit) : undefined;
      resolveKeys([m?.a.component, m?.b.component]);
    });
    // Constraint just added (second element picked): its two elements.
    let known: { asm: string; ids: Set<string> } | null = null;
    createEffect(
      on(
        () => [ws.activeId, ws.asm?.mates.map((m) => m.id).join(",")] as const,
        ([asm]) => {
          const mates = ws.asm?.mates ?? [];
          const ids = new Set(mates.map((m) => m.id));
          if (known?.asm === asm) resolveKeys(mates.filter((m) => !known!.ids.has(m.id)).flatMap((m) => [m.a.component, m.b.component]));
          known = { asm, ids };
        },
      ),
    );
  });
}
