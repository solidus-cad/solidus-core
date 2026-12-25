import { createSignal, For, onCleanup } from "solid-js";
import { t } from "../i18n.ts";
import { EXAMPLES, exampleBusy, exampleUrl, openExample } from "../docfiles/examples.ts";
import { pluginFeatureTypes } from "../plugins/features.ts";

/**
 * The example assemblies, one click each (tips pane, end of the guided tour, Home). `onOpened`: after a successful
 * opening. `rotate`: only that many cards are shown, and they take turns every few seconds (paused under the pointer).
 */
export function ExampleCards(props: { onOpened?: () => void; haloFirst?: boolean; rotate?: number }) {
  const all = () => EXAMPLES.filter((ex) => ex.card && (!ex.requires || pluginFeatureTypes.get(ex.requires)));
  const [offset, setOffset] = createSignal(0);
  let paused = false;
  if (props.rotate) {
    const timer = window.setInterval(() => !paused && !props.haloFirst && setOffset((o) => o + 1), 7000);
    onCleanup(() => clearInterval(timer));
  }
  const shown = () => {
    const list = all();
    const n = props.rotate;
    if (!n || list.length <= n) return list;
    return Array.from({ length: n }, (_, i) => list[(offset() + i) % list.length]!);
  };
  return (
    <div class="example-cards" classList={{ "example-rotate": !!props.rotate }} onPointerEnter={() => (paused = true)} onPointerLeave={() => (paused = false)}>
      <For each={shown()}>
        {(ex, i) => (
          <button
            class="example-card"
            classList={{ "home-halo": props.haloFirst && i() === 0 }}
            title={t("ex.open")}
            disabled={exampleBusy() !== null}
            aria-busy={exampleBusy() === ex.id}
            onClick={() => void openExample(ex).then((id) => id && props.onOpened?.())}
          >
            <img src={exampleUrl(ex.card!.thumb)} alt="" loading="lazy" width="480" height="360" />
            <span>{exampleBusy() === ex.id ? t("ex.opening") : t(ex.card!.title)}</span>
          </button>
        )}
      </For>
    </div>
  );
}
