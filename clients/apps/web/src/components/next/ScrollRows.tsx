import { For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon, Row, type ItemSummary } from "@reel/ui";
import { resumeState, type FeedRow, type FeedTitle } from "../../lib/feed";
import { toPath } from "../../lib/links";
import { cardPreview } from "../../lib/preview";
import { PosterArt, PosterMarks, ProgressEdge, SeeAllArt } from "./parts";

/**
 * Desktop and phone rows of the new Home (epic #349): the page scrolls as it always has, the rows
 * scroll sideways (arrows, wheel, drag, swipe), and every row is portrait posters with the progress
 * bar along the bottom edge in Continue watching. Keyboard users keep today's spatial navigation.
 */
export function ScrollRows(props: { rows: FeedRow[]; onNearEnd?: () => void }): JSX.Element {
  return (
    <>
      <For each={props.rows}>
        {(row) => (
          <Row title={row.title} class="row--feed" action={row.see_all ? { label: "Explore all", href: row.see_all } : undefined}>
            <For each={row.items}>{(t) => <FeedPoster title={t} />}</For>
            <Show when={row.see_all}>
              {(to) => (
                <a class="card card--poster card--seeall" href={to()} data-fid={`seeall:${row.id}`}>
                  <div class="card__frame">
                    <SeeAllArt title={row.title} />
                  </div>
                </a>
              )}
            </Show>
          </Row>
        )}
      </For>
      <Show when={props.onNearEnd}>{(fn) => <NearEnd onNear={fn()} />}</Show>
    </>
  );
}

/** An empty marker after the last row: when it comes within a screen of the viewport, the next page loads. */
function NearEnd(props: { onNear: () => void }): JSX.Element {
  let el!: HTMLDivElement;
  onMount(() => {
    if (typeof IntersectionObserver !== "function") return props.onNear();
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && props.onNear(), { rootMargin: "0px 0px 100% 0px" });
    io.observe(el);
    onCleanup(() => io.disconnect());
  });
  return <div ref={el} class="nexthome__more" aria-hidden="true" />;
}

/** The hover card (#301) keys on a summary; with the feed title attached it requests nothing (#355). */
function summaryOf(t: FeedTitle): ItemSummary {
  return {
    id: t.item_id ?? 0,
    kind: t.kind,
    title: t.title,
    year: t.year,
    poster_url: t.poster_url,
    backdrop_url: t.backdrop_url,
    progress: t.progress,
    played: false,
    added_at: 0,
    rating: t.rating,
    runtime_s: t.runtime_s,
    genres: t.genres,
  };
}

/**
 * A poster in a scrolling row. Shares the `.card` look and the hover card with today's rows. A tap or
 * click opens the title. In Continue watching (#456) phones also get a ▶ in the poster's middle that
 * resumes, and the episode and time left under it; desktop resumes from the hover card's ▶.
 */
export function FeedPoster(props: { title: FeedTitle }): JSX.Element {
  const t = props.title;
  const summary = summaryOf(t);
  const preview = cardPreview(t.href, t);
  const navigate = useNavigate();
  const state = [t.resumes ? t.episode : null, resumeState(t)].filter(Boolean).join(" · ");
  // A link can't hold another link: the ▶ is a span that takes the tap before the card does.
  const resume = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    navigate(toPath(t.play_href));
  };
  return (
    <a
      class="card card--poster card--feed"
      classList={{ "card--preview": true }}
      href={t.href}
      data-fid={t.key}
      aria-label={t.title}
      onMouseEnter={(e) => preview.enter(summary, e.currentTarget)}
      onMouseLeave={(e) => preview.leave(e.currentTarget)}
      onFocus={(e) => preview.focus(summary, e.currentTarget)}
      onBlur={(e) => preview.blur(e.currentTarget)}
    >
      <div class="card__frame">
        <PosterArt title={t} />
        <PosterMarks title={t} />
        <ProgressEdge title={t} />
        <Show when={t.resumes}>
          <span class="fresume" aria-hidden="true" onClick={resume}>
            <Icon name="play" />
          </span>
        </Show>
      </div>
      <div class="card__caption" classList={{ "card__caption--resume": !!state }}>
        <span class="card__title">{t.title}</span>
        <Show when={state}>
          <span class="card__sub fresume__state">{state}</span>
        </Show>
      </div>
    </a>
  );
}
