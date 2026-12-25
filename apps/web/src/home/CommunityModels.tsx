import { createResource, createSignal, For, Show } from "solid-js";
import { t, type TKey } from "../i18n.ts";
import { communityAvailable, listModels, MODELS_SITE, modelBusy, openModel, publishable, type CommunityModel } from "../docfiles/community.ts";
import { openPublishModel } from "../components/PublishModelDialog.tsx";

/**
 * Home: community models after the examples. Best rated first, a search field, one click opens a model in new tabs.
 * "See all" leads to the library on the website; "Publish" sends the active part or assembly (with confirmation).
 */
export function CommunityModels(props: { onOpened?: () => void }) {
  const [q, setQ] = createSignal("");
  let timer: number | undefined;
  const [models] = createResource(q, (text) => (communityAvailable() ? listModels({ q: text, sort: "rating", limit: 8 }).then((r) => r.items) : Promise.resolve([] as CommunityModel[])).catch(() => null));
  const stars = (a: number) => "★★★★★".slice(0, Math.round(a)) + "☆☆☆☆☆".slice(0, 5 - Math.round(a));
  return (
    <Show when={communityAvailable()}>
      <details class="home-examples home-community" open>
        <summary>{t("community.title")}</summary>
        <div class="community-bar">
          <input
            type="search"
            placeholder={t("community.search")}
            onInput={(e) => {
              const v = e.currentTarget.value.trim();
              clearTimeout(timer);
              timer = window.setTimeout(() => setQ(v), 300);
            }}
          />
          <a class="btn" href={MODELS_SITE} target="_blank" rel="noopener">
            {t("community.seeAll")}
          </a>
          <button class="btn" disabled={!publishable()} title={t("community.publishHint")} onClick={openPublishModel}>
            {t("community.publish")}
          </button>
        </div>
        <Show when={models() !== null} fallback={<p class="community-empty">{t("community.offline")}</p>}>
          <div class="example-cards community-cards">
            <For each={models() ?? []} fallback={<p class="community-empty">{t(q() ? "community.none" : "community.empty")}</p>}>
              {(m) => (
                <button
                  class="example-card community-card"
                  title={m.description || m.title}
                  disabled={modelBusy() !== null}
                  aria-busy={modelBusy() === m.id}
                  onClick={() => void openModel(m.id).then((id) => id && props.onOpened?.())}
                >
                  <img src={m.thumbnailUrl} alt="" loading="lazy" width="480" height="360" />
                  <span>{modelBusy() === m.id ? t("ex.opening") : m.title}</span>
                  <small>
                    {m.author.name}
                    <Show when={m.official}>
                      {" "}
                      <b class="community-badge">{t("community.official")}</b>
                    </Show>
                    {" · "}
                    {m.rating.count ? `${stars(m.rating.average ?? 0)} ${(m.rating.average ?? 0).toFixed(1)}` : t(`community.cat.${m.category}` as TKey)}
                  </small>
                </button>
              )}
            </For>
          </div>
        </Show>
      </details>
    </Show>
  );
}
