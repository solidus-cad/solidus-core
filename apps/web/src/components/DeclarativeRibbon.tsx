import { createMemo, For, Show } from "solid-js";
import type { I18nText } from "@solidus-cad/sdk";
import { commandById, runCommand } from "../commands.ts";
import { tx } from "../i18n.ts";
import { shortcutTitle } from "../keymap/keymap.ts";
import { previewUrl } from "./HoverPreview.tsx";
import { groupIdOf, RibbonEditable, type RibbonGroupSpec } from "./RibbonEditable.tsx";

/** Ribbon command group described by a workbench or a plugin (identifiers of registered commands). */
export interface RibbonGroup {
  /** Stable id of the group (user layout); derived from the English label if omitted. */
  id?: string;
  label?: I18nText;
  /** Label and icon: those of the registered command if omitted. */
  commands: { id: string; label?: I18nText; icon?: string }[];
  /** Small buttons spread over 3 rows. */
  stacked?: boolean;
}

/** Groups of registered commands as specs of the shared ribbon (RibbonEditable). */
export function commandGroupSpecs(groups: RibbonGroup[]): RibbonGroupSpec[] {
  const seen = new Set<string>();
  return groups.map((group, index) => {
    let id = group.id ?? groupIdOf(group.label?.en, index);
    if (seen.has(id)) id = `${id}-${index}`;
    seen.add(id);
    return {
      id,
      label: group.label ? () => tx(group.label!) : undefined,
      stacked: !!group.stacked,
      items: group.commands.map((c) => {
        const cmd = () => commandById.get(c.id);
        const label = () => (c.label ? tx(c.label) : (cmd()?.label() ?? c.id));
        return {
          id: c.id,
          label,
          get icon() {
            return c.icon ?? cmd()?.icon ?? "";
          },
          run: () => runCommand(c.id),
          // Shortcut as configured by the user (follows its changes).
          title: () => shortcutTitle(label(), c.id),
          preview: previewUrl(c.id),
          disabled: () => !(cmd()?.enabled?.() ?? !!cmd()),
          cmd: c.id,
        };
      }),
    };
  });
}

/**
 * Declarative ribbon body: groups of command buttons. With `bench`, the user layout of that workbench applies and the
 * ribbon can be customised (RibbonEditable); without, the groups are shown as described (plugin tabs).
 */
export function DeclarativeRibbon(props: { groups: RibbonGroup[]; bench?: string }) {
  const specs = createMemo(() => commandGroupSpecs(props.groups));
  return (
    <Show when={props.bench} fallback={<PlainRibbon groups={props.groups} />}>
      {(bench) => <RibbonEditable bench={bench()} groups={specs()} />}
    </Show>
  );
}

function PlainRibbon(props: { groups: RibbonGroup[] }) {
  return (
    <div class="ribbon-body">
      <For each={props.groups}>
        {(group) => (
          <div class="ribbon-group">
            <div class="ribbon-buttons" classList={{ stacked: !!group.stacked }}>
              <For each={group.commands}>
                {(c) => {
                  const cmd = () => commandById.get(c.id);
                  const preview = previewUrl(c.id);
                  const label = () => (c.label ? tx(c.label) : (cmd()?.label() ?? c.id));
                  const title = () => shortcutTitle(label(), c.id);
                  return (
                    <button
                      class="ribbon-btn"
                      disabled={!(cmd()?.enabled?.() ?? !!cmd())}
                      onClick={() => runCommand(c.id)}
                      // With a video preview, the native tooltip would duplicate it (the shortcut stays in the label).
                      title={preview ? undefined : title()}
                      data-preview={preview}
                      data-cmd={c.id}
                      data-preview-label={title()}
                    >
                      <span class="icon" innerHTML={c.icon ?? cmd()?.icon ?? ""} />
                      <span>{label()}</span>
                    </button>
                  );
                }}
              </For>
            </div>
            <Show when={group.label}>
              <div class="ribbon-group-label">{tx(group.label!)}</div>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
