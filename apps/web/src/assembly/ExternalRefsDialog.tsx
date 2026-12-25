import { createSignal, For, Show } from "solid-js";
import type { PartDocument } from "@solidus-cad/sdk";
import { t, type TKey } from "../i18n.ts";
import { commit, state } from "../store.ts";
import { activeKind, partDoc, updatePartDoc } from "../workspace.ts";
import { breakLink, partLinks, suspendLinks, syncExternalRefs, type LinkEntry } from "./external.ts";

/**
 * External references of a part designed in context: each sketch plane or edge taken on another part of an assembly,
 * its source occurrence and its state, with « Figer » (no longer updated, reversible) and « Rompre le lien » (the
 * geometry stays where it is, for good). Opened from the link icon of the feature tree or of the assembly tree.
 */

const [partId, setPartId] = createSignal<string | null>(null);

export const openExternalRefs = (id: string): void => void setPartId(id);

/** Change of the part, undoable: the active part through its history, an open part through its session. */
function editPart(id: string, mutate: (d: PartDocument) => void): void {
  if (activeKind() === "part" && state.doc.id === id) commit(mutate);
  else updatePartDoc(id, mutate);
  // Links resumed: realigned at once to the current state of the neighbours.
  syncExternalRefs(id);
}

const STATE_LABEL: Record<LinkEntry["state"], TKey> = { ok: "link.state.ok", broken: "link.state.broken", suspended: "link.state.suspended" };

export function ExternalRefsDialog() {
  const doc = () => {
    const id = partId();
    if (!id) return undefined;
    return activeKind() === "part" && state.doc.id === id ? state.doc : partDoc(id);
  };
  const entries = () => (doc() ? partLinks(doc()!) : []);
  const close = () => setPartId(null);
  const id = () => partId()!;
  return (
    <Show when={doc()}>
      {(d) => (
        <div class="dialog-backdrop" onClick={close}>
          <div class="dialog wide" role="dialog" aria-modal="true" aria-label={t("link.list")} data-testid="external-refs" onClick={(e) => e.stopPropagation()}>
            <h2>
              {t("link.list")} — {d().name}
            </h2>
            <p class="field-hint">{t("link.listHint")}</p>
            <Show when={entries().length} fallback={<p class="empty">{t("link.none")}</p>}>
              <table class="bom-table">
                <thead>
                  <tr>
                    <th>{t("link.col.feature")}</th>
                    <th>{t("link.col.element")}</th>
                    <th>{t("link.col.source")}</th>
                    <th>{t("link.col.state")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  <For each={entries()}>
                    {(e) => (
                      <tr data-testid="external-ref" data-state={e.state}>
                        <td>{e.featureName}</td>
                        <td>{t(e.kind === "plane" ? "link.kind.plane" : "link.kind.edge")}</td>
                        <td>{e.sourceName}</td>
                        <td classList={{ "link-state-broken": e.state === "broken" }}>{t(STATE_LABEL[e.state])}</td>
                        <td>
                          <button class="link-btn" onClick={() => editPart(id(), (x) => suspendLinks(x, e.state !== "suspended", e.featureId, e.geoId ?? "plane"))}>
                            {t(e.state === "suspended" ? "link.resume" : "link.suspend")}
                          </button>{" "}
                          <button class="link-btn danger" onClick={() => editPart(id(), (x) => breakLink(x, e.featureId, e.geoId ?? "plane"))}>
                            {t("link.breakOne")}
                          </button>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
            <div class="panel-actions">
              <Show when={entries().length}>
                <button class="btn" onClick={() => editPart(id(), (x) => suspendLinks(x, true))}>
                  {t("link.suspendAll")}
                </button>
                <button class="btn" onClick={() => editPart(id(), (x) => suspendLinks(x, false))}>
                  {t("link.resumeAll")}
                </button>
                <button class="btn danger" onClick={() => editPart(id(), (x) => x.features.forEach((f) => f.sketch && breakLink(x, f.id)))}>
                  {t("link.breakAll")}
                </button>
              </Show>
              <button class="btn primary" onClick={close}>
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
