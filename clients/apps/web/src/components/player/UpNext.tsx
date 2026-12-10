import { Show, type JSX } from "solid-js";
import { episodeCode, Icon, mediaUrl, type ItemSummary } from "@reel/ui";
import { UP_NEXT_SECONDS } from "../../lib/autoplay";

/**
 * The "Up next" card (#535): the next episode's still with a ring that empties as the countdown
 * runs, its code and title, Play now and Cancel. Without `left` (cancelled, then the episode
 * ended) it waits with "Play next" instead of counting.
 */
export function UpNext(props: {
  next: ItemSummary;
  /** Milliseconds left on the countdown; undefined when it isn't counting. */
  left?: number;
  onPlay: () => void;
  onCancel: () => void;
  playRef?: (el: HTMLButtonElement) => void;
}): JSX.Element {
  const R = 21;
  const C = 2 * Math.PI * R;
  const still = () => mediaUrl(props.next.poster_url ?? props.next.backdrop_url, 500);
  const secs = () => Math.max(1, Math.ceil((props.left ?? 0) / 1000));
  const done = () => (props.left == null ? 1 : 1 - Math.max(0, props.left) / (UP_NEXT_SECONDS * 1000));
  return (
    <section class="upnext" data-nav-group aria-label="Up next" aria-live="polite">
      <div class="upnext__still" aria-hidden="true">
        <Show when={still()}>{(src) => <img src={src()} alt="" />}</Show>
        <svg class="upnext__ring" viewBox="0 0 48 48">
          <circle cx="24" cy="24" r={R} class="upnext__track" />
          <Show when={props.left != null}>
            <circle cx="24" cy="24" r={R} class="upnext__left" stroke-dasharray={`${C}`} stroke-dashoffset={`${C * done()}`} transform="rotate(-90 24 24)" />
          </Show>
        </svg>
        <Icon name="play" solid class="upnext__glyph" />
      </div>
      <div class="upnext__body">
        <p class="upnext__eyebrow">
          Up next
          <Show when={props.left != null}>
            <span class="upnext__count"> · {secs()} s</span>
          </Show>
        </p>
        <p class="upnext__title">
          {episodeCode(props.next)} · {props.next.title}
        </p>
        <div class="upnext__actions">
          <button type="button" class="upnext__btn upnext__btn--play" data-nav-default ref={props.playRef} onClick={() => props.onPlay()}>
            <Icon name="play" solid />
            {props.left != null ? "Play now" : "Play next"}
          </button>
          <Show when={props.left != null}>
            <button type="button" class="upnext__btn" onClick={() => props.onCancel()}>
              Cancel
            </button>
          </Show>
        </div>
      </div>
    </section>
  );
}
