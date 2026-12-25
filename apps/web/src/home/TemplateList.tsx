import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n.ts";
import { ask } from "../components/Dialog.tsx";
import { openContextMenu } from "../components/ContextMenu.tsx";
import { readOnly } from "../edition.ts";
import { nativeFilters } from "../docfiles/documents.ts";
import { openTemplate, removeTemplate, renameTemplate, templateBusy, templates, templatesFromFiles, type DocTemplate } from "../docfiles/templates.ts";
import { homeEvent } from "./home.ts";

/** Templates of the Home tab: one card per template (click = new document from it) and a drop zone to add one. */
export function TemplateList() {
  const [over, setOver] = createSignal(false);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  let input!: HTMLInputElement;
  const accept = () => [...nativeFilters()[0]!.exts.map((e) => `.${e}`), ".zip"].join(",");
  const hasFiles = (ev: DragEvent) => !!ev.dataTransfer?.types.includes("Files");

  const remove = async (tpl: DocTemplate) => {
    const choice = await ask(
      t("tpl.remove"),
      t("tpl.removeText").replace("{name}", tpl.name),
      [
        { id: "remove", label: t("tpl.removeOk"), primary: true },
        { id: "cancel", label: t("ws.cancel") },
      ],
      "cancel",
    );
    if (choice === "remove") await removeTemplate(tpl.id);
  };

  const Card = (p: { tpl: DocTemplate }) => (
    <li
      class="recent-card template-card"
      onContextMenu={(ev) =>
        openContextMenu(ev, [
          { label: t("tpl.use"), run: () => (homeEvent("template"), void openTemplate(p.tpl.id)) },
          { label: t("tpl.rename"), run: () => setRenaming(p.tpl.id) },
          { label: t("tpl.remove"), run: () => void remove(p.tpl) },
        ])
      }
    >
      <button class="recent-open" disabled={templateBusy() || readOnly()} title={t("tpl.useTitle").replace("{name}", p.tpl.name)} onClick={() => (homeEvent("template"), void openTemplate(p.tpl.id))}>
        <span class="recent-thumb">
          <Show when={p.tpl.thumb} fallback={<span class="recent-ext">{p.tpl.ext.slice(1)}</span>}>
            <img src={p.tpl.thumb} alt="" draggable={false} />
          </Show>
        </span>
        <Show when={renaming() === p.tpl.id} fallback={<span class="recent-name">{p.tpl.name}</span>}>
          <input
            class="template-rename"
            value={p.tpl.name}
            aria-label={t("tpl.rename")}
            ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setRenaming(null);
            }}
            onBlur={(e) => {
              if (renaming() === p.tpl.id) void renameTemplate(p.tpl.id, e.currentTarget.value);
              setRenaming(null);
            }}
          />
        </Show>
        <span class="recent-meta">{t(p.tpl.ext === ".vasm" ? "recent.kind.assembly" : p.tpl.ext === ".vpart" ? "recent.kind.part" : "recent.kind.other")}</span>
      </button>
      <button class="recent-remove" title={t("tpl.remove")} aria-label={`${t("tpl.remove")} ${p.tpl.name}`} onClick={() => void remove(p.tpl)}>
        ×
      </button>
    </li>
  );

  return (
    <>
      <div class="home-section-head">
        <h3>{t("home.templates")}</h3>
      </div>
      <ul class="recent-row template-row">
        <For each={templates()}>{(tpl) => <Card tpl={tpl} />}</For>
        <li class="template-drop-item">
          <button
            class="template-drop"
            classList={{ over: over(), busy: templateBusy() }}
            disabled={templateBusy()}
            title={t("tpl.dropTitle")}
            onClick={() => input.click()}
            onDragOver={(ev) => {
              if (!hasFiles(ev)) return;
              ev.preventDefault();
              ev.dataTransfer!.dropEffect = "copy";
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(ev) => {
              if (!hasFiles(ev)) return;
              // Taken here: the window's drop (import) leaves it alone.
              ev.preventDefault();
              setOver(false);
              void templatesFromFiles([...(ev.dataTransfer?.files ?? [])]);
            }}
          >
            <span class="template-drop-plus" aria-hidden="true">
              +
            </span>
            <strong>{t("tpl.addTitle")}</strong>
            <small>{templateBusy() ? t("tpl.busy") : t("tpl.drop")}</small>
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept={accept()}
            hidden
            onChange={(e) => {
              const files = [...(e.currentTarget.files ?? [])];
              e.currentTarget.value = "";
              void templatesFromFiles(files);
            }}
          />
        </li>
      </ul>
    </>
  );
}
