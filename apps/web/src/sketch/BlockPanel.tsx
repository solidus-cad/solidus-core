import { For, Show } from "solid-js";
import { t } from "../i18n.ts";
import {
  blockPicking,
  cancelBlockPick,
  explode,
  exportBlock,
  importBlockFile,
  instancePoseOf,
  removeBlock,
  renameBlock,
  selectedInstance,
  setInstance,
  setInstanceProfileOf,
  startInsertBlock,
  startRedefineBlock,
} from "./blocks.ts";
import { session, sketch } from "./session.ts";

const num = (v: string) => Number(v.replace(",", "."));
const round = (v: number) => String(Math.round(v * 1e4) / 1e4);

/** Blocks of the sketch (definitions, import) and the selected instance (angle, scale, profile, explode). */
export function BlockPanel() {
  const blocks = () => sketch()?.blocks ?? [];
  const count = (id: string) => sketch()?.instances?.filter((i) => i.block === id).length ?? 0;
  const hasSelection = () => session.selection.length > 0;
  let file: HTMLInputElement | undefined;
  return (
    <div class="sk-blocks" data-testid="sketch-blocks">
      <Show when={blockPicking()}>
        <div class="panel-actions">
          <button class="btn" data-testid="block-pick-cancel" onClick={cancelBlockPick}>
            {t("prop.cancel")}
          </button>
        </div>
      </Show>
      <Show when={selectedInstance()}>
        {(inst) => {
          const pose = () => instancePoseOf(inst());
          const name = () => blocks().find((b) => b.id === inst().block)?.name ?? "";
          return (
            <div class="sk-offset" data-testid="block-instance">
              <strong>
                {t("sk.blk.instance")} {name()}
              </strong>
              <label class="field">
                <span>{t("sk.blk.angle")}</span>
                <div class="input-unit">
                  <input data-testid="block-angle" value={round(pose().angle)} onChange={(e) => Number.isFinite(num(e.currentTarget.value)) && setInstance(inst().id, { angle: num(e.currentTarget.value) })} />
                  <span class="unit">°</span>
                </div>
              </label>
              <label class="field">
                <span>{t("sk.blk.scale")}</span>
                <input data-testid="block-scale" value={round(pose().scale)} onChange={(e) => num(e.currentTarget.value) > 0 && setInstance(inst().id, { scale: num(e.currentTarget.value) })} />
              </label>
              <label class="field">
                <span>{t("sk.blk.profile")}</span>
                <input type="checkbox" data-testid="block-profile" checked={!!inst().profile} onChange={(e) => setInstanceProfileOf(inst().id, e.currentTarget.checked)} />
              </label>
              <div class="panel-actions">
                <button class="btn" data-testid="block-explode" onClick={() => explode(inst().id)}>
                  {t("sk.blk.explode")}
                </button>
              </div>
            </div>
          );
        }}
      </Show>
      <div class="field">
        <span class="sk-label">{t("sk.blk.title")}</span>
        <For each={blocks()}>
          {(b) => (
            <div class="field-row" data-testid="block-row">
              <input value={b.name} title={t("prop.name")} onChange={(e) => renameBlock(b.id, e.currentTarget.value)} />
              <span class="sk-pick-value">×{count(b.id)}</span>
              <button class="btn" data-testid="block-insert" title={t("sk.blk.insertTip")} onClick={() => startInsertBlock(b.id)}>
                {t("sk.blk.insert")}
              </button>
              <button class="btn" data-testid="block-redefine" title={t("sk.blk.redefineTip")} disabled={!hasSelection()} onClick={() => startRedefineBlock(b.id)}>
                {t("sk.blk.redefine")}
              </button>
              <button class="btn" title={t("sk.blk.export")} onClick={() => void exportBlock(b)}>
                ⤓
              </button>
              <button class="btn" title={t("sk.blk.delete")} onClick={() => removeBlock(b.id)}>
                ✕
              </button>
            </div>
          )}
        </For>
        <div class="field-row">
          <button class="btn" data-testid="block-import" onClick={() => file?.click()}>
            {t("sk.blk.import")}
          </button>
          <input
            ref={file}
            type="file"
            accept=".cadyblock,.json"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (f) void importBlockFile(f);
            }}
          />
        </div>
      </div>
    </div>
  );
}
