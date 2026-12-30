import { For, Show } from "solid-js";
import { DERIVE_BODY_OPS, DERIVE_LATEST, deriveBodyOp, derivedParamName, type DeriveBodyOp, type Feature } from "@solidus-cad/sdk";
import { t } from "../i18n.ts";
import { IFACE_ICONS, ifaceKindLabel } from "../interfaces.ts";
import { cancelEdit, confirmEdit, setFeatureName } from "../store.ts";
import { deriveSourceChoices, deriveState, editDerive, placementChoices, setDeriveFrozen, sourceInterfaces } from "../derive.ts";
import { pickDocumentFile } from "../files.ts";

const FILE = "__file";

const OP_LABELS: Record<DeriveBodyOp, "drv.opNew" | "drv.opAdd" | "drv.opCut" | "drv.opIntersect"> = {
  new: "drv.opNew",
  add: "drv.opAdd",
  cut: "drv.opCut",
  intersect: "drv.opIntersect",
};

/**
 * Editing panel of a "Derive" feature: source part (open parts, or a file), its published interfaces to bring in,
 * follow / freeze, frame (source part, or relative position in an assembly). A body interface is derived in body mode:
 * its operation (new body, add, cut, intersect) is chosen on its row. Each change resolves the copy again
 * (preview); Validate keeps it.
 */
export function DerivePanel(p: { feature: Feature; icon: string; error: string | null | undefined }) {
  const d = () => p.feature.derive!;
  const frozen = () => d().version !== DERIVE_LATEST;
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      (e.currentTarget as HTMLElement).blur();
      confirmEdit();
    } else if (e.key === "Escape") cancelEdit();
  };
  const ifaces = () => sourceInterfaces(d().source);
  /** Interfaces of the copy whose source is not open (listed, not editable). */
  const kept = () => (ifaces().length ? [] : (d().snapshot?.items ?? []));
  const state = () => deriveState(p.feature.id);
  const placements = () => placementChoices(d().source);
  const placementValue = () => (d().placement ? JSON.stringify({ asm: d().placement!.asm, source: d().placement!.source, target: d().placement!.target }) : "");

  const chooseSource = async (v: string) => {
    if (v === FILE) {
      const picked = await pickDocumentFile();
      if (!picked || picked.kind !== "part") return;
      v = picked.id;
    }
    await editDerive((x) => {
      x.source = v;
      x.ifaces = [];
      delete x.placement;
    });
  };
  const toggle = (id: string, on: boolean) =>
    void editDerive((x) => {
      const order = ifaces().map((i) => i.id);
      const set = new Set(x.ifaces);
      if (on) set.add(id);
      else set.delete(id);
      x.ifaces = order.filter((i) => set.has(i));
    });
  const setOp = (id: string, op: DeriveBodyOp) =>
    void editDerive((x) => {
      const ops = { ...(x.ops ?? {}) };
      if (op === "new") delete ops[id];
      else ops[id] = op;
      if (Object.keys(ops).length) x.ops = ops;
      else delete x.ops;
    });

  return (
    <div class="property-panel derive-panel" data-testid="derive-panel">
      <div class="panel-header">
        <span class="icon" innerHTML={p.icon} />
        <h2>{t("drv.title")}</h2>
      </div>
      <div class="panel-actions">
        <button class="btn primary" onClick={confirmEdit}>
          ✓ {t("prop.ok")}
        </button>
        <button class="btn" onClick={cancelEdit}>
          ✕ {t("prop.cancel")}
        </button>
      </div>
      <Show when={p.error}>
        <div class="panel-error" role="alert">
          {p.error}
        </div>
      </Show>
      <label class="field">
        <span>{t("prop.name")}</span>
        <input value={p.feature.name} onChange={(e) => setFeatureName(e.currentTarget.value)} onKeyDown={keys} />
      </label>
      <label class="field">
        <span>{t("drv.source")}</span>
        <select value={d().source} onChange={(e) => void chooseSource(e.currentTarget.value)} aria-label={t("drv.source")}>
          <Show when={!d().source || !deriveSourceChoices().some((c) => c.id === d().source)}>
            <option value={d().source}>{d().source ? (d().sourceName ?? "?") : "—"}</option>
          </Show>
          <For each={deriveSourceChoices()}>
            {(c) => (
              <option value={c.id} disabled={c.loop}>
                {c.loop ? `${c.name} (${t("drv.loopShort")})` : c.name}
              </option>
            )}
          </For>
          <option value={FILE}>{t("drv.fromFile")}</option>
        </select>
      </label>
      <div class="field">
        <span>{t("drv.interfaces")}</span>
        <Show when={d().source && ifaces().length === 0 && kept().length === 0}>
          <small class="field-hint">{t("drv.noInterfaces")}</small>
        </Show>
        <div class="derive-ifaces">
          <For each={ifaces()}>
            {(i) => (
              <label class="check derive-iface" data-testid="derive-iface" title={ifaceKindLabel(i.kind)}>
                <input type="checkbox" checked={d().ifaces.includes(i.id)} onChange={(e) => toggle(i.id, e.currentTarget.checked)} />
                <span class="kind">{IFACE_ICONS[i.kind]}</span>
                <span class="name">{i.name}</span>
                <Show when={i.kind === "param" && derivedParamName(i.name) !== i.name}>
                  <small class="muted">= {derivedParamName(i.name)}</small>
                </Show>
                <Show when={i.kind === "body" && d().ifaces.includes(i.id)}>
                  <select
                    class="derive-op"
                    data-testid="derive-op"
                    aria-label={t("drv.op")}
                    value={deriveBodyOp(d(), i.id)}
                    onChange={(e) => setOp(i.id, e.currentTarget.value as DeriveBodyOp)}
                  >
                    <For each={DERIVE_BODY_OPS}>{(op) => <option value={op}>{t(OP_LABELS[op])}</option>}</For>
                  </select>
                </Show>
              </label>
            )}
          </For>
          <For each={kept()}>
            {(i) => (
              <div class="check derive-iface kept" title={t("drv.keptCopy")}>
                <span class="kind">{IFACE_ICONS[i.kind]}</span>
                <span class="name">{i.name}</span>
              </div>
            )}
          </For>
        </div>
      </div>
      <div class="field">
        <span>{t("drv.mode")}</span>
        <label class="check">
          <input type="radio" name="derive-mode" checked={!frozen()} onChange={() => setDeriveFrozen(p.feature.id, false)} />
          {t("drv.follow")}
        </label>
        <label class="check">
          <input type="radio" name="derive-mode" checked={frozen()} onChange={() => setDeriveFrozen(p.feature.id, true)} />
          {t("drv.freeze")}
        </label>
      </div>
      <label class="field">
        <span>{t("drv.frame")}</span>
        <select
          value={placementValue()}
          onChange={(e) => {
            const v = e.currentTarget.value;
            void editDerive((x) => {
              if (v) x.placement = JSON.parse(v);
              else delete x.placement;
            });
          }}
        >
          <option value="">{t("drv.frameSource")}</option>
          <Show when={d().placement && !placements().some((c) => JSON.stringify(c.value) === placementValue())}>
            <option value={placementValue()}>{t("drv.frameAsm")}</option>
          </Show>
          <For each={placements()}>{(c) => <option value={JSON.stringify(c.value)}>{`${t("drv.frameAsm")} : ${c.label}`}</option>}</For>
        </select>
      </label>
      <Show when={state()?.status === "outdated" || state()?.status === "frozen"}>
        <div class="derive-status">
          <span>{t(state()!.status === "outdated" ? "drv.outdated" : "drv.frozenOutdated")}</span>
          <button class="btn" onClick={() => void editDerive(() => {})}>
            {t("drv.update")}
          </button>
        </div>
      </Show>
      <Show when={state()?.status === "nosource" && d().source}>
        <small class="field-hint">{t("drv.noSource").replace("{source}", d().sourceName ?? "?")}</small>
      </Show>
      <small class="field-hint">{t("drv.hint")}</small>
    </div>
  );
}
