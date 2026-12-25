import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n.ts";
import { lightweightOpen, setLightweightOpen } from "../assembly/lightState.ts";
import { ASSEMBLY_FILTER, fileReferences, openFile } from "./documents.ts";
import { docFs } from "./fs.ts";
import { basename } from "./path.ts";
import type { DocReference } from "./missing.ts";

/**
 * File › Open with options: an assembly is opened in lightweight mode or not (assembly/lightState.ts), and without
 * the components left unchecked (partial loading, unloaded.ts: their box is drawn in their place, Load in the tree).
 */
const [pending, setPending] = createSignal<{ path: string; refs: DocReference[] } | null>(null);
const [skip, setSkip] = createSignal<ReadonlySet<string>>(new Set());

export async function openWithOptions(): Promise<void> {
  const path = await docFs.pickOpen([ASSEMBLY_FILTER]);
  if (!path) return;
  let refs: DocReference[] = [];
  try {
    refs = await fileReferences(path);
  } catch {
    /* unreadable: openFile reports it */
  }
  setSkip(new Set<string>());
  setPending({ path, refs });
}

const close = () => setPending(null);

async function confirm(): Promise<void> {
  const p = pending();
  if (!p) return;
  close();
  await openFile(p.path, { skip: skip() });
}

function toggle(id: string): void {
  const s = new Set(skip());
  if (s.has(id)) s.delete(id);
  else s.add(id);
  setSkip(s);
}

export function OpenOptionsDialog() {
  return (
    <Show when={pending()}>
      {(p) => (
        <div class="dialog-backdrop" onClick={close}>
          <div
            class="dialog open-options"
            role="dialog"
            aria-modal="true"
            aria-label={t("open.options")}
            data-testid="open-options"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <h2>{basename(p().path)}</h2>
            <label class="open-options-row" style={{ display: "flex", gap: "6px", "align-items": "center", margin: "4px 0" }}>
              <input type="checkbox" checked={lightweightOpen()} onChange={(e) => setLightweightOpen(e.currentTarget.checked)} />
              {t("open.lightweight")}
            </label>
            <Show when={p().refs.length}>
              <h3>{t("open.loadRefs")}</h3>
              <div class="open-options-refs" style={{ "max-height": "50vh", overflow: "auto" }}>
                <For each={p().refs}>
                  {(r) => (
                    <label class="open-options-row" style={{ display: "flex", gap: "6px", "align-items": "center", margin: "4px 0" }}>
                      <input type="checkbox" checked={!skip().has(r.id)} onChange={() => toggle(r.id)} />
                      {r.kind === "assembly" ? "⧉ " : ""}
                      {r.name}
                    </label>
                  )}
                </For>
              </div>
            </Show>
            <div class="dialog-actions">
              <button onClick={close}>{t("ws.cancel")}</button>
              <button class="primary" onClick={() => void confirm()}>
                {t("open.open")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
