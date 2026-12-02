import { Show, type JSX } from "solid-js";
import { Icon, Img } from "@reel/ui";

/**
 * The picture box of an episode row (#444), shared by the library list, the IPTV list and the TV
 * title card's list: the episode's still, else the series' wide picture, else a plain tile with
 * the play mark. A still that fails to load falls back the same way. The hover / focus play
 * mark, the watched tick and the progress bar sit on top, as before.
 */
export function EpisodeStill(props: {
  /** The episode's own picture. */
  src?: string | null;
  /** The series' wide picture, used when the episode has none. */
  series?: string | null;
  played?: boolean;
  /** 0–1; nothing is drawn for 0. */
  progress?: number;
}): JSX.Element {
  return (
    <div class="eprow__still">
      {/* Inline, so each fallback is only built when it shows (Solid reads props lazily). */}
      <Img
        src={props.src}
        width={342}
        alt=""
        fallback={
          <Img
            src={props.series}
            width={342}
            alt=""
            class="eprow__series"
            fallback={
              <span class="eprow__nostill" aria-hidden="true">
                <Icon name="play" />
              </span>
            }
          />
        }
      />
      <span class="eprow__play" aria-hidden="true"><Icon name="play" /></span>
      <Show when={props.played}><span class="card__played"><Icon name="check" /></span></Show>
      <Show when={props.progress}><div class="card__progress"><i style={{ width: `${(props.progress ?? 0) * 100}%` }} /></div></Show>
    </div>
  );
}
