import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n.ts";
import { state } from "../store.ts";
import { openContextMenu } from "./ContextMenu.tsx";
import { canDeclareEnvelope, openEnvelopeDialog } from "../assembly/EnvelopeUi.tsx";
import {
  deleteInterface,
  hoverPartInterface,
  IFACE_ICONS,
  ifaceKindLabel,
  ifacePicking,
  ifaceProblem,
  partInterfaces,
  publishInterface,
  publishSelection,
  renameInterface,
  startIfacePicking,
} from "../interfaces.ts";

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/**
 * Interfaces section of the part tree: elements published for the other documents (assembly constraints, derived
 * features), with their state against the last recompute. Folded by default, open as soon as the part publishes some.
 */
export function InterfacesPanel() {
  /** Folded or opened by the user; by default open when the part publishes interfaces. */
  const [chosen, setChosen] = createSignal<boolean | null>(null);
  const open = () => (chosen() ?? (state.doc.interfaces?.length ?? 0) > 0) || !!ifacePicking();
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const list = () => partInterfaces();
  const menu = (e: MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    const body = (state.doc.interfaces ?? []).find((i) => i.id === id && i.kind === "body")?.ref.body;
    openContextMenu(e, [
      ...(body ? [{ label: `${t("env.edit")}…`, run: () => openEnvelopeDialog(body) }] : []),
      { label: t("tree.rename"), run: () => setRenaming(id) },
      { label: t("tree.delete"), run: () => deleteInterface(id), danger: true },
    ]);
  };
  return (
    <div class="tree-section" data-testid="iface-section">
      <button class="tree-section-title" onClick={() => setChosen(!open())}>
        <span class="chevron" classList={{ open: open() }}>
          ▸
        </span>
        {t("iface.title")}
        <span class="count">{state.doc.interfaces?.length ?? 0}</span>
      </button>
      <Show when={open()}>
        <For each={list()}>
          {(row) => (
            <div
              class="tree-row iface-row"
              classList={{ error: !row.res.ok }}
              data-testid="iface-row"
              title={[ifaceKindLabel(row.iface.kind), row.iface.note, ifaceProblem(row.res)].filter(Boolean).join(" · ")}
              onMouseEnter={() => hoverPartInterface(row.iface)}
              onMouseLeave={() => hoverPartInterface(null)}
              onDblClick={() => setRenaming(row.iface.id)}
              onContextMenu={(e) => menu(e, row.iface.id)}
            >
              <span class="asm-icon">{IFACE_ICONS[row.iface.kind]}</span>
              <Show when={renaming() === row.iface.id} fallback={<span class="name">{row.iface.name}</span>}>
                <input
                  class="rename"
                  value={row.iface.name}
                  aria-label={t("tree.rename")}
                  ref={(el) => queueMicrotask(() => el.select())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                  onBlur={(e) => {
                    if (renaming() === row.iface.id) renameInterface(row.iface.id, e.currentTarget.value);
                    setRenaming(null);
                  }}
                />
              </Show>
              <Show when={row.res.ok && row.res.kind === "param" ? row.res : undefined}>{(r) => <span class="param-value">{fmt((r() as { value: number }).value)}</span>}</Show>
              <Show when={!row.res.ok}>
                <span class="iface-problem">⚠ {ifaceProblem(row.res)}</span>
              </Show>
              <button
                class="icon-btn"
                title={t("tree.delete")}
                onClick={(e) => {
                  e.stopPropagation();
                  deleteInterface(row.iface.id);
                }}
              >
                ×
              </button>
            </div>
          )}
        </For>
        <Show when={!list().length}>
          <p class="empty">{t("iface.empty")}</p>
        </Show>
        <div class="family-actions iface-actions">
          <button class="link-btn" title={t("iface.publishSelTip")} onClick={() => publishSelection()}>
            + {t("iface.publishSel")}
          </button>
          <Show when={canDeclareEnvelope()}>
            <button class="link-btn" title={t("env.declareTip")} onClick={() => openEnvelopeDialog()}>
              + {t("env.declare")}
            </button>
          </Show>
          <button class="link-btn" classList={{ active: ifacePicking() === "edge" }} title={t("iface.pickEdgeTip")} onClick={() => startIfacePicking("edge")}>
            + {t("iface.pickEdge")}
          </button>
          <button class="link-btn" classList={{ active: ifacePicking() === "vertex" }} title={t("iface.pickVertexTip")} onClick={() => startIfacePicking("vertex")}>
            + {t("iface.pickVertex")}
          </button>
          <Show when={state.doc.parameters.length > 0}>
            <select
              aria-label={t("iface.publishParam")}
              value=""
              onChange={(e) => {
                const p = e.currentTarget.value;
                e.currentTarget.value = "";
                if (!p) return;
                const same = (state.doc.interfaces ?? []).find((i) => i.kind === "param" && i.ref.param === p);
                if (!same) publishInterface("param", { param: p }, (state.doc.interfaces ?? []).some((i) => i.name === p) ? undefined : p);
              }}
            >
              <option value="">+ {t("iface.publishParam")}</option>
              <For each={state.doc.parameters}>{(p) => <option value={p.name}>{p.name}</option>}</For>
            </select>
          </Show>
        </div>
        <Show when={ifacePicking()}>
          <p class="empty">{t("iface.pickHint")}</p>
        </Show>
      </Show>
    </div>
  );
}
