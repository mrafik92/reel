import { createEffect, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Icon } from "@reel/ui";
import { hasLegendSlot, legendItems, trackFocus, useLegendSlot } from "../lib/colorKeys";
import { TV } from "../lib/mode";

function Items(props: { class: string }): JSX.Element {
  return (
    <span class={props.class} role="note" aria-label="Remote buttons">
      <For each={legendItems()}>
        {(item) => (
          <span class="keylegend__item">
            <Show
              when={item.key === "play"}
              fallback={<i class={`keylegend__dot keylegend__dot--${item.key}`} aria-label={item.key} />}
            >
              <i class="keylegend__key" aria-label="Play">
                <Icon name="play" />
              </i>
            </Show>
            <span>{item.label}</span>
          </span>
        )}
      </For>
    </span>
  );
}

/**
 * The coloured remote buttons the current screen handles, as dots and labels (#134). Mounted once
 * by the shell in TV mode; screens register their actions with `useColorKeys`. It floats in the
 * bottom corner unless the screen offers a `ColorKeySlot`.
 */
export function ColorKeyLegend(): JSX.Element {
  onMount(() => onCleanup(trackFocus()));
  const floating = () => legendItems().length > 0 && !hasLegendSlot();
  // Full-height pages (the guide) leave room for the floating legend under their last row.
  createEffect(() => document.documentElement.classList.toggle("has-keylegend", floating()));
  onCleanup(() => document.documentElement.classList.remove("has-keylegend"));
  return (
    <Show when={floating()}>
      <Items class="keylegend keylegend--float" />
    </Show>
  );
}

/**
 * An in-page spot for the legend, for screens where the corner would cover content (Live TV's
 * groups row, the full-screen top bar). The newest mounted slot shows it; TV mode only.
 */
export function ColorKeySlot(props: { class?: string }): JSX.Element {
  if (!TV) return null;
  const current = useLegendSlot();
  return (
    <Show when={current() && legendItems().length > 0}>
      <Items class={"keylegend keylegend--inline" + (props.class ? " " + props.class : "")} />
    </Show>
  );
}
