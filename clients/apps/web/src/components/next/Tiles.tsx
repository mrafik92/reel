import { createEffect, For, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import type { FeedTile } from "../../lib/feed";
import { categoryHref } from "../../lib/feedWire";
import { forgetGlide, glide, STEP_MS } from "../../lib/glide";
import { translate } from "../../lib/rowGeometry";
import { lettering, tilesTrackX, tileX } from "../../lib/tiles";

/**
 * A category tile's label in its lettering style (#356, design doc §3.3): CSS only, the bundled Inter
 * plus system faces, no images and no font downloads. Sizes are in em of the tile, so a smaller tile
 * (phones) scales its lettering with one font size. A label too wide for the tile is set on two lines
 * or a size step smaller (#435, `lettering`); the step is on an outer span because each style sets its
 * own size on `.ftile__in`.
 */
export function TileFace(props: { tile: FeedTile }): JSX.Element {
  const l = lettering(props.tile);
  return (
    <span class={l.step ? `ftile__fit ftile__fit--${l.step}` : "ftile__fit"} aria-hidden="true">
      <span class="ftile__in">
        <Show when={l.small && l.smallFirst}>
          <small>{l.small}</small>
        </Show>
        <For each={l.lines}>{(line) => <span class="ftile__main">{line}</span>}</For>
        <Show when={l.small && !l.smallFirst}>
          <small>{l.small}</small>
        </Show>
      </span>
    </span>
  );
}

/** Desktop and phones: a row of tile links that scrolls sideways. */
export function ScrollTiles(props: { tiles: FeedTile[] }): JSX.Element {
  return (
    <nav class="ftiles" aria-label="Categories">
      <div class="ftiles__track">
        <For each={props.tiles}>
          {(t) => (
            <a class={`ftile ftile--${lettering(t).style}`} href={t.href ?? categoryHref(t.slug)} data-fid={`tile:${t.slug}`} aria-label={t.label}>
              <TileFace tile={t} />
            </a>
          )}
        </For>
      </div>
    </nav>
  );
}

/**
 * TV: the tiles as a stop of the row engine. The focused tile sits in the first slot and the row slides
 * under it (one transform on the track); tiles aren't focusable, the engine's frame holds focus.
 */
export function TvTiles(props: { tiles: FeedTile[]; index: Accessor<number>; focused: Accessor<boolean> }): JSX.Element {
  let track!: HTMLDivElement;
  createEffect(() => glide(track, translate(tilesTrackX(props.index()), 0), STEP_MS));
  onCleanup(() => forgetGlide(track));
  return (
    <div class="tvtiles" classList={{ "is-focus": props.focused() }}>
      <div ref={track} class="tvtiles__track">
        <For each={props.tiles}>
          {(t, i) => (
            <span
              class={`ftile ftile--${lettering(t).style}`}
              classList={{ "is-focus": props.focused() && i() === props.index(), "is-prev": props.focused() && i() < props.index() }}
              style={{ left: `${tileX(i())}rem` }}
            >
              <TileFace tile={t} />
            </span>
          )}
        </For>
      </div>
    </div>
  );
}
