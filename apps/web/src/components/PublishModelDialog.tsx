import { createSignal, For, Show } from "solid-js";
import { t, type TKey } from "../i18n.ts";
import { libraryAccess } from "../host.ts";
import { communityOrigin, MODEL_CATEGORIES, modelPage, modelSnapshot, publishModel, publishName, publishable, type ModelCategory } from "../docfiles/community.ts";

/**
 * File › Publish to the community…: title (English), description, category, tags, picture of the 3D view, and an
 * explicit confirmation that the model is the user's own work. Refused here for a document opened from a community
 * model (the server refuses it too).
 */
const [open, setOpen] = createSignal(false);
export const openPublishModel = (): void => {
  setOpen(true);
};

export function PublishModelDialog() {
  return (
    <Show when={open()}>
      <Dialog close={() => setOpen(false)} />
    </Show>
  );
}

function Dialog(props: { close: () => void }) {
  const head = publishable();
  const locked = head ? communityOrigin(head) : null;
  const signedIn = !!libraryAccess()?.accessToken();
  const [title, setTitle] = createSignal(publishName());
  const [description, setDescription] = createSignal("");
  const [category, setCategory] = createSignal<ModelCategory>("mechanisms");
  const [tags, setTags] = createSignal("");
  const [own, setOwn] = createSignal(false);
  const [snapshot, setSnapshot] = createSignal(modelSnapshot());
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [done, setDone] = createSignal<string | null>(null);
  const close = () => !busy() && props.close();
  const ready = () => !!head && !locked && signedIn && own() && title().trim().length >= 3 && !!snapshot() && !busy() && !done();

  const send = async () => {
    if (!ready()) return;
    // Second, explicit confirmation: publishing makes the model public.
    if (!confirm(t("community.confirm").replace("{name}", title().trim()))) return;
    setBusy(true);
    setError(null);
    const r = await publishModel(
      { title: title().trim(), description: description().trim(), category: category(), tags: tags().split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12) },
      snapshot()!,
    );
    setBusy(false);
    if ("id" in r) setDone(r.id);
    else setError(r.error === "already_published" ? `${t("community.err.already_published")} ${r.message ?? ""}`.trim() : t(`community.err.${r.error}` as TKey));
  };

  return (
    <div class="dialog-backdrop" onClick={close}>
      <div
        class="dialog publish-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("community.publishTitle")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") close();
        }}
      >
        <h2>{t("community.publishTitle")}</h2>
        <Show when={!head}>
          <p class="publish-note">{t("community.err.nothing")}</p>
        </Show>
        <Show when={locked}>
          <p class="publish-note warn" role="alert">
            {t("community.err.locked")}
          </p>
        </Show>
        <Show when={head && !locked && !signedIn}>
          <p class="publish-note warn" role="alert">
            {t("community.err.not_signed_in")}
          </p>
        </Show>
        <Show when={head && !locked}>
          <div class="publish-form">
            <div class="publish-shot">
              <Show when={snapshot()} fallback={<div class="publish-noshot">{t("community.noShot")}</div>}>
                <img src={snapshot()!} alt="" />
              </Show>
              <button class="btn" disabled={busy()} onClick={() => setSnapshot(modelSnapshot())}>
                {t("community.retake")}
              </button>
            </div>
            <div class="publish-fields">
              <label>
                {t("community.fTitle")}
                <input type="text" maxLength={120} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
              </label>
              <label>
                {t("community.fDesc")}
                <textarea maxLength={4000} rows={4} value={description()} onInput={(e) => setDescription(e.currentTarget.value)} />
              </label>
              <label>
                {t("community.fCat")}
                <select value={category()} onChange={(e) => setCategory(e.currentTarget.value as ModelCategory)}>
                  <For each={[...MODEL_CATEGORIES]}>{(c) => <option value={c}>{t(`community.cat.${c}` as TKey)}</option>}</For>
                </select>
              </label>
              <label>
                {t("community.fTags")}
                <input type="text" maxLength={200} value={tags()} onInput={(e) => setTags(e.currentTarget.value)} />
              </label>
              <label class="check">
                <input type="checkbox" checked={own()} onChange={(e) => setOwn(e.currentTarget.checked)} />
                <span>{t("community.own")}</span>
              </label>
            </div>
          </div>
        </Show>
        <Show when={error()}>
          <p class="publish-note warn" role="alert">
            {error()}
          </p>
        </Show>
        <Show when={done()}>
          {(id) => (
            <p class="publish-note ok">
              {t("community.done")}{" "}
              <a href={modelPage(id())} target="_blank" rel="noopener">
                {t("community.see")}
              </a>
            </p>
          )}
        </Show>
        <div class="dialog-actions">
          <button class="btn" disabled={busy()} onClick={close}>
            {t(done() ? "ws.close" : "ws.cancel")}
          </button>
          <Show when={!done()}>
            <button class="btn primary" disabled={!ready()} onClick={() => void send()}>
              {busy() ? t("community.sending") : t("community.publish")}
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
