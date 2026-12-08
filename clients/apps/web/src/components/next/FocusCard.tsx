import { createEffect, createSignal, For, Show, type Accessor, type JSX } from "solid-js";
import { Icon, mediaUrl } from "@reel/ui";
import { episodeHeading, episodeLine, focusBadge, metaParts, resumeState, type FeedBadge, type FeedTitle } from "../../lib/feed";
import { ProgressEdge, SeeAllArt } from "./parts";
import type { TvSlot } from "./TvRows";

/** Focus-card backdrop width (design doc §8 budget). */
const BACKDROP_W = 780;
/** Logo art width (design doc §8 budget). */
const LOGO_W = 500;

/**
 * Load `url` into a reused `<img>` and call `done` once it is decoded, unless a newer load for the same
 * element started meanwhile. Decoding first means the fade-in never shows a half-painted image.
 */
const tokens = new WeakMap<HTMLImageElement, object>();
export function loadInto(img: HTMLImageElement | undefined, url: string | undefined, done: () => void): void {
  if (!img) return;
  const tok = {};
  tokens.set(img, tok);
  if (!url) return;
  const ok = () => {
    if (tokens.get(img) === tok) done();
  };
  img.onload = null;
  img.src = url;
  if (typeof img.decode === "function") img.decode().then(ok, () => undefined);
  else if (img.complete && img.naturalWidth) ok();
  else img.onload = ok;
}

/** Rank (a small "10" box) or a star in front of the badge's label. */
export function BadgeGlyph(props: { badge: FeedBadge }): JSX.Element {
  return (
    <Show when={props.badge.kind === "rank"} fallback={<Icon name="star" filled class="fbadge__star" />}>
      <span class="fbadge__rank" aria-hidden="true">10</span>
    </Show>
  );
}

/** The logo art, or the title in text when there is none or it isn't loaded yet. */
export function TitleMark(props: { title: FeedTitle; logoShown: boolean; logo: (el: HTMLImageElement) => void; class: string }): JSX.Element {
  return (
    <span class={props.class}>
      <span class={`${props.class}-name`} classList={{ "is-hidden": props.logoShown }} dir="auto">{props.title.title}</span>
      <img ref={props.logo} class={`${props.class}-logo`} classList={{ "is-on": props.logoShown }} alt="" decoding="async" />
    </span>
  );
}

/**
 * The focus card (#355, design doc §3.5): one element fixed in the first slot of the focused row. Only
 * its content changes. Text swaps at once; the backdrop and logo art are requested once focus has
 * rested (`moving` false, 150 ms after the last step), decoded, then faded in. While an arrow is held
 * it shows a plain fill and the title.
 */
export function FocusCard(props: { slot: Accessor<TvSlot | null>; moving: Accessor<boolean> }): JSX.Element {
  let backdrop!: HTMLImageElement;
  let logo!: HTMLImageElement;
  const [artFor, setArtFor] = createSignal<string | null>(null);
  const [logoFor, setLogoFor] = createSignal<string | null>(null);
  const title = (): FeedTitle | null => {
    const s = props.slot();
    return s && s.kind === "title" ? s.title : null;
  };

  createEffect(() => {
    const t = title();
    const resting = !props.moving();
    // A new title hides the old art at once; nothing loads until focus rests.
    setArtFor(null);
    setLogoFor(null);
    if (!t || !resting) {
      loadInto(backdrop, undefined, () => undefined);
      loadInto(logo, undefined, () => undefined);
      return;
    }
    loadInto(backdrop, mediaUrl(t.backdrop_url, BACKDROP_W), () => setArtFor(t.key));
    loadInto(logo, mediaUrl(t.logo_url, LOGO_W), () => setLogoFor(t.key));
  });

  return (
    <span class="fcard" classList={{ "fcard--seeall": props.slot()?.kind === "see_all" }}>
      <img ref={backdrop} class="fcard__art" classList={{ "is-on": !!title() && artFor() === title()!.key }} alt="" decoding="async" />
      <Show when={title()} fallback={<SeeAllArt title={(() => { const s = props.slot(); return s && s.kind === "see_all" ? s.row.title : ""; })()} />}>
        {(t) => (
          <>
            <span class="fcard__scrim" aria-hidden="true" />
            {/* The poster's IPTV mark stays when it grows into the focus card (#504). */}
            <Show when={t().source === "iptv"}>
              <span class="fmark fcard__iptv">IPTV</span>
            </Show>
            <TitleMark title={t()} logoShown={logoFor() === t().key} logo={(el) => (logo = el)} class="fcard__mark" />
            {/* Continue watching (#456): the episode instead of the tagline, the time left instead of the badge. */}
            <Show
              when={t().resumes}
              fallback={
                <>
                  <Show when={t().tagline}>
                    <span class="fcard__quote" dir="auto">{t().tagline}</span>
                  </Show>
                  <Show when={focusBadge(t())}>
                    {(b) => (
                      <span class="fcard__badge fbadge">
                        <BadgeGlyph badge={b()} />
                        {b().label}
                      </span>
                    )}
                  </Show>
                </>
              }
            >
              <Show when={episodeLine(t())}>
                {(line) => <span class="fcard__quote fcard__quote--ep" dir="auto">{line()}</span>}
              </Show>
              <Show when={resumeState(t())}>{(state) => <span class="fcard__left">{state()}</span>}</Show>
            </Show>
            <ProgressEdge title={t()} class="fcard__bar" />
          </>
        )}
      </Show>
    </span>
  );
}

/** The metadata line: parts joined by dots, then the age rating in its box. */
export function MetaLine(props: { title: FeedTitle; class?: string }): JSX.Element {
  return (
    <p class={"fmeta" + (props.class ? " " + props.class : "")}>
      <For each={metaParts(props.title)}>
        {(part, i) => (
          <>
            <Show when={i() > 0}><i class="fmeta__dot" aria-hidden="true">•</i></Show>
            <span>{part}</span>
          </>
        )}
      </For>
      <Show when={props.title.content_rating}>
        <i class="fmeta__dot" aria-hidden="true">•</i>
        <span class="fmeta__age">{props.title.content_rating}</span>
      </Show>
    </p>
  );
}

/** `S1:E7` in a box, then the episode's name (Continue watching, #456). */
export function EpisodeHeading(props: { title: FeedTitle; class: string }): JSX.Element {
  return (
    <Show when={episodeHeading(props.title)}>
      {(h) => (
        <p class={props.class} dir="auto">
          <b class="epcode">{h().code}</b>
          <Show when={h().name}><span>{h().name}</span></Show>
        </p>
      )}
    </Show>
  );
}

/**
 * Under the focused row, in a slot of fixed height so the next row never moves: the metadata line and
 * up to three lines of synopsis. It fades in after a snap lands. In Continue watching an episode adds
 * its code and name above the line, and its own synopsis (two lines) replaces the series' (#456).
 */
export function FocusDetail(props: { slot: Accessor<TvSlot | null>; landing: Accessor<boolean> }): JSX.Element {
  const title = (): FeedTitle | null => {
    const s = props.slot();
    return s && s.kind === "title" ? s.title : null;
  };
  return (
    <div class="tvdetail" classList={{ "is-landing": props.landing() }} aria-hidden="true">
      <Show when={title()}>
        {(t) => (
          <>
            <EpisodeHeading title={t()} class="tvdetail__ep" />
            <MetaLine title={t()} />
            <Show when={(episodeHeading(t()) && t().episode_overview) || t().overview}>
              {(syn) => (
                <p class="tvdetail__syn" classList={{ "tvdetail__syn--short": !!episodeHeading(t()) }} dir="auto">
                  {syn()}
                </p>
              )}
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
