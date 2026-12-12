import { createSignal, Show } from "solid-js";
import { t } from "../i18n.ts";
import { openDocument } from "../files.ts";
import { RecentList, RecentModeSwitch } from "./RecentList.tsx";

/** File › Open recent: cards with the thumbnail of the recent files. */
const [open, setOpen] = createSignal(false);
export const openRecentDialog = () => setOpen(true);

export function RecentDialog() {
  const close = () => setOpen(false);
  return (
    <Show when={open()}>
      <div class="dialog-backdrop" onClick={close}>
        <div
          class="dialog wide recent-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="recent-title"
          onClick={(ev) => ev.stopPropagation()}
          onKeyDown={(ev) => {
            ev.stopPropagation();
            if (ev.key === "Escape") close();
          }}
          tabIndex={-1}
          ref={(el) => queueMicrotask(() => el.focus())}
        >
          <div class="recent-head">
            <h2 id="recent-title">{t("recent.title")}</h2>
            <RecentModeSwitch />
          </div>
          <RecentList onOpen={close} />
          <div class="dialog-actions">
            <button
              class="btn"
              onClick={() => {
                close();
                void openDocument();
              }}
            >
              {t("recent.browse")}
            </button>
            <button class="btn primary" onClick={close}>
              {t("plg.close")}
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
