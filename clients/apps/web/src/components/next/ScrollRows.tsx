import { For, Show, type JSX } from "solid-js";
import { Row, type ItemSummary } from "@reel/ui";
import type { FeedRow, FeedTitle } from "../../lib/feed";
import { cardPreview } from "../../lib/preview";
import { PosterArt, PosterMarks, ProgressEdge, SeeAllArt } from "./parts";

/**
 * Desktop and phone rows of the new Home (epic #349): the page scrolls as it always has, the rows
 * scroll sideways (arrows, wheel, drag, swipe), and every row is portrait posters with the progress
 * bar along the bottom edge in Continue watching. Keyboard users keep today's spatial navigation.
 */
export function ScrollRows(props: { rows: FeedRow[] }): JSX.Element {
  return (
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
  );
}

/** What the desktop hover card (#301) opens from: today it reads the library title by id. */
function summaryOf(t: FeedTitle): ItemSummary | null {
  if (t.item_id == null || t.source === "iptv") return null;
  return {
    id: t.item_id,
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

/** A poster in a scrolling row. Shares the `.card` look and the hover card with today's rows. */
export function FeedPoster(props: { title: FeedTitle }): JSX.Element {
  const t = props.title;
  const summary = summaryOf(t);
  const preview = summary ? cardPreview(t.href) : undefined;
  return (
    <a
      class="card card--poster card--feed"
      classList={{ "card--preview": !!preview }}
      href={t.href}
      data-fid={t.key}
      aria-label={t.title}
      onMouseEnter={(e) => summary && preview?.enter(summary, e.currentTarget)}
      onMouseLeave={(e) => preview?.leave(e.currentTarget)}
      onFocus={(e) => summary && preview?.focus(summary, e.currentTarget)}
      onBlur={(e) => preview?.blur(e.currentTarget)}
    >
      <div class="card__frame">
        <PosterArt title={t} />
        <PosterMarks title={t} />
        <ProgressEdge title={t} />
      </div>
      <div class="card__caption">
        <span class="card__title">{t.title}</span>
      </div>
    </a>
  );
}
