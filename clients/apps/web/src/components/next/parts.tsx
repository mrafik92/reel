import { Show, type JSX } from "solid-js";
import { Img } from "@reel/ui";
import { posterBadge, progressOf, type FeedTitle } from "../../lib/feed";

/** Poster art at the size the design budgets (342 px wide), with the title in text when there is none. */
export function PosterArt(props: { title: FeedTitle }): JSX.Element {
  return (
    <Img
      class="fart"
      src={props.title.poster_url}
      width={342}
      alt=""
      fallback={
        <div class="fart fart--none" aria-hidden="true">
          <span>{props.title.title}</span>
        </div>
      }
    />
  );
}

/** Red progress along the bottom edge (Continue watching). */
export function ProgressEdge(props: { title: FeedTitle; class?: string }): JSX.Element {
  return (
    <Show when={progressOf(props.title)}>
      {(p) => (
        <span class={"fbar" + (props.class ? " " + props.class : "")} aria-hidden="true">
          <i style={{ width: `${Math.round(p() * 1000) / 10}%` }} />
        </span>
      )}
    </Show>
  );
}

/** The small marks on a poster: "IPTV" when the title isn't in the library, and a rank chip. */
export function PosterMarks(props: { title: FeedTitle }): JSX.Element {
  return (
    <>
      <Show when={props.title.source === "iptv"}>
        <span class="fmark">IPTV</span>
      </Show>
      <Show
        when={posterBadge(props.title)}
        fallback={
          <Show when={props.title.note}>
            <span class="fchip fchip--note">{props.title.note}</span>
          </Show>
        }
      >
        {(b) => (
          <span class="fchip">
            <span class="fchip__rank" aria-hidden="true">10</span>
            {b().label}
          </span>
        )}
      </Show>
    </>
  );
}

/** The last card of a row with a destination. */
export function SeeAllArt(props: { title: string }): JSX.Element {
  return (
    <span class="fseeall">
      <span class="fseeall__label">See all</span>
      <span class="fseeall__row">{props.title}</span>
    </span>
  );
}
