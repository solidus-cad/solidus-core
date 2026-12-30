import { createSignal, For, Show } from "solid-js";
import type { AssemblyComponent, SkeletonDisplay } from "@solidus-cad/sdk";
import { openContextMenu } from "../components/ContextMenu.tsx";
import { t } from "../i18n.ts";
import { bodyName, setMessage, state } from "../store.ts";
import { locateComponent, pickComponent } from "../workspace.ts";
import { declareEnvelope, detailEnvelope, envelopeOfBody, removeEnvelope, selectedBody, setEnvelopeDisplay, skeletonEnvelopes, type EnvelopeRow } from "./envelopes.ts";
import "./collab.css";

/**
 * Reserved envelopes: the "Place of…" dialog of a body of the part, and the rows "to detail" under a skeleton occurrence
 * of the assembly tree.
 */

// --- Declaration dialog (part) ----------------------------------------------------------------------------------

const [body, setBody] = createSignal<string | null>(null);
const [name, setName] = createSignal("");
const [owner, setOwner] = createSignal("");
const [note, setNote] = createSignal("");

/** Opens the "Place of…" dialog for a body (default: the selected one); message if no body can be told. */
export function openEnvelopeDialog(id: string | null = selectedBody()): void {
  if (!id) return setMessage(t("env.selectBody"));
  const current = envelopeOfBody(id);
  setBody(id);
  setName(current?.envelope?.name ?? "");
  setOwner(current?.envelope?.owner ?? "");
  setNote(current?.note ?? "");
}

const close = () => setBody(null);

export function EnvelopeDialog() {
  const apply = () => {
    const b = body();
    if (!b) return;
    const r = declareEnvelope(b, { name: name(), owner: owner(), note: note() });
    if (typeof r === "string") return setMessage(r);
    close();
    setMessage(t("env.declared").replace("{name}", r.name));
  };
  return (
    <Show when={body()}>
      {(b) => (
        <div class="dialog-backdrop" onClick={close}>
          <div
            class="dialog envelope-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("env.title")}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
              if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") apply();
            }}
          >
            <h2>{t("env.title")}</h2>
            <p>{t("env.intro").replace("{body}", bodyName(b()))}</p>
            <label class="field">
              {t("env.name")}
              <input value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
            </label>
            <label class="field">
              {t("env.owner")}
              <input value={owner()} onInput={(e) => setOwner(e.currentTarget.value)} />
            </label>
            <label class="field">
              {t("env.note")}
              <textarea rows={2} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
            </label>
            <div class="dialog-actions">
              <Show when={envelopeOfBody(b())}>
                {(e) => (
                  <button
                    class="btn"
                    onClick={() => {
                      removeEnvelope(e().id);
                      close();
                    }}
                  >
                    {t("env.remove")}
                  </button>
                )}
              </Show>
              <button class="btn" onClick={close}>
                {t("rep.cancel")}
              </button>
              <button class="btn primary" disabled={!name().trim()} onClick={apply}>
                {t("env.apply")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

/** Entries of the body menu (part tree, Bodies section). */
export function envelopeBodyItems(id: string): { label: string; run: () => void }[] {
  return [{ label: `${envelopeOfBody(id) ? t("env.edit") : t("env.declare")}…`, run: () => openEnvelopeDialog(id) }];
}

/** Bodies of the active part a "Place of…" can be declared on (Interfaces section button). */
export const canDeclareEnvelope = () => state.bodies.length > 0;

// --- Rows under a skeleton (assembly tree) ------------------------------------------------------------------------

const DISPLAYS: [SkeletonDisplay, "env.ghost" | "env.wire" | "env.hidden"][] = [
  ["ghost", "env.ghost"],
  ["wire", "env.wire"],
  ["hidden", "env.hidden"],
];

/** Actions of an envelope row: detail it (part or sub-assembly), go to its detail, its display. */
export function envelopeMenu(occId: string, row: EnvelopeRow) {
  const detail = row.detail;
  const run = (kind: "part" | "assembly", volume = false) => () =>
    void detailEnvelope(occId, row.iface.id, kind, { volume }).then((r) => {
      if (typeof r === "string") setMessage(r);
    });
  return [
    ...(detail
      ? [
          { label: t("env.goTo").replace("{name}", detail.name), run: () => (pickComponent(detail.id, false), locateComponent(detail.id)) },
        ]
      : [
          { label: t("env.createPart"), run: run("part") },
          { label: t("env.createPartVolume"), run: run("part", true) },
          { label: t("env.createSub"), run: run("assembly") },
        ]),
    ...DISPLAYS.map(([d, key], i) => ({
      label: `${row.display === d ? "✓ " : ""}${t(key)}`,
      run: () => setEnvelopeDisplay(occId, row.iface.id, d),
      ...(i === 0 ? { separator: true } : {}),
    })),
  ];
}

export function EnvelopeRows(p: { c: AssemblyComponent }) {
  const rows = () => skeletonEnvelopes(p.c.id);
  return (
    <Show when={rows().length > 0}>
      <div class="group-children sub-children" data-testid="asm-envelopes">
        <div class="tree-subtitle">
          {t("env.section")} <span class="count">{rows().length}</span>
        </div>
        <For each={rows()}>
          {(row) => (
            <div
              class="tree-row sub-row envelope-row"
              classList={{ error: row.missing }}
              data-testid="asm-envelope-row"
              title={[row.iface.name, row.iface.envelope.owner ? `${t("env.owner")} : ${row.iface.envelope.owner}` : "", row.iface.note ?? "", row.missing ? t("iface.missing") : ""].filter(Boolean).join(" · ")}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openContextMenu(e, envelopeMenu(p.c.id, row));
              }}
            >
              <span class="asm-icon">⬚</span>
              <span class="name">{row.iface.envelope.name}</span>
              <Show when={row.iface.envelope.owner}>
                <span class="env-owner">· {row.iface.envelope.owner}</span>
              </Show>
              <button
                class="env-state"
                classList={{ todo: !row.detail }}
                title={row.detail ? t("env.detailedBy").replace("{name}", row.detail.name) : t("env.todoTip")}
                onClick={(e) => {
                  e.stopPropagation();
                  openContextMenu(e, envelopeMenu(p.c.id, row));
                }}
              >
                {row.detail ? `→ ${row.detail.name}` : t("env.todo")}
              </button>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
