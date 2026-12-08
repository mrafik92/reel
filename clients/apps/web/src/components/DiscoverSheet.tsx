import { createResource, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
import { MyListButton } from "./MyList";
import { Portal } from "solid-js/web";
import {
  focusElement, focusFirst, formatEta, formatRuntime, formatSpeed, Icon, onBack, ProgressRing, RING_LABEL,
} from "@reel/ui";
import { api, type DiscoverCard, type MediaType } from "../api";
import { progressFor } from "../lib/downloads";
import { canAutoAdd } from "../lib/auth";
import { isBusy, useRequestActions } from "../lib/requests";
import { ErrorState } from "./States";
import { RatingsStrip, ReviewsSection, useReviews } from "./Reviews";
import { TcCast, TcSection, TitlePage, TitlePageSkeleton } from "./TitlePage";
import { MoreLikeThis } from "./MoreLikeThis";
import { vodTwin } from "./vod/links";
import { TrailerModal } from "./Trailer";
import { SeasonChips, type SeasonPick } from "./AddToLibrary";
import { toggleSeason } from "../lib/addToLibrary";

/** TMDB title detail (SPEC §7.1): availability, live ring, season picker, Add / Play / Retry, on the title page (#481). */
export function DiscoverSheet(props: {
  media: MediaType;
  tmdbId: number;
  seed?: DiscoverCard;
  onClose: () => void;
  /** Where focus goes back on close, when not where it was on open (More like this on TV, #397). */
  returnTo?: HTMLElement | null;
}): JSX.Element {
  const [d] = createResource(() => [props.media, props.tmdbId] as const, ([m, id]) => api.discoverDetail(m, id));
  const card = () => d()?.card ?? props.seed;
  const reviews = useReviews(() => ({ media: props.media, tmdbId: props.tmdbId }));
  const actions = useRequestActions();
  const dl = () => progressFor(props.tmdbId);
  const state = () => dl()?.state;
  const available = () => state() === "available" || (!dl() && card()?.status === "available");
  const active = () => !!state() && state() !== "available" && state() !== "declined";
  const failed = () => state() === "failed" || state() === "not_found";
  const seasons = () => d()?.seasons ?? [];
  const [picked, setPicked] = createSignal<number[] | null>(null); // null = all seasons
  const [trailer, setTrailer] = createSignal(false);
  const pick: SeasonPick = { seasons, picked, toggle: (n) => setPicked(toggleSeason(seasons(), picked(), n)) };

  let panel!: HTMLDivElement;
  let returnTo: HTMLElement | null = null;
  onMount(() => {
    returnTo = props.returnTo ?? (document.activeElement as HTMLElement | null);
    requestAnimationFrame(() => focusFirst(panel));
    const off = onBack(() => {
      props.onClose();
      return true;
    });
    onCleanup(() => {
      off();
      if (returnTo && returnTo.isConnected) focusElement(returnTo, { smooth: false });
    });
  });

  const add = async () => {
    const c = card();
    if (!c || (picked() != null && picked()!.length === 0)) return;
    const ok = await actions.add(c, props.media === "tv" ? picked() ?? undefined : undefined);
    if (ok) requestAnimationFrame(() => focusFirst(panel));
  };

  const status = () => (
    <p class="dsheet__status">
      <Show when={available()}><span class="avail avail--available avail--inline"><Icon name="check" /> In your library</span></Show>
      <Show when={!available() && !active() && card()?.status === "partially"}><span class="avail avail--partially avail--inline">Partly in your library</span></Show>
      <Show when={!available() && !active() && card()?.status === "requested"}><span class="avail avail--requested avail--inline"><Icon name="clock" /> Requested</span></Show>
    </p>
  );

  // The same page as every other title (#481), over the page it was opened from.
  return (
    <Portal>
      <div class="dsheet-host" ref={panel} data-nav-trap data-nav-fixed role="dialog" aria-modal="true" aria-label={card()?.title ?? "Title details"}>
        <Show when={card()} fallback={<Show when={d.error} fallback={<TitlePageSkeleton />}><ErrorState error={d.error} /></Show>}>
          {(c) => (
            <TitlePage
              backdrop={c().backdrop_url}
              logo={c().logo_url}
              title={c().title}
              onClose={props.onClose}
              eyebrow={
                <p class="eyebrow tpage__source">
                  <span class="tcard__chip">Discover</span>
                  <span>{props.media === "tv" ? "Series" : "Film"}</span>
                </p>
              }
              meta={
                <p class="meta">
                  <Show when={c().year}><span>{c().year}</span></Show>
                  <Show when={d()?.runtime_minutes}><span>{formatRuntime(d()!.runtime_minutes! * 60)}</span></Show>
                  <Show when={d()?.genres.length}><span>{d()!.genres.slice(0, 3).join(" / ")}</span></Show>
                  <Show when={c().vote_average}><span class="meta__rating"><Icon name="star" filled /> {c().vote_average!.toFixed(1)}</span></Show>
                </p>
              }
              ratings={<RatingsStrip data={reviews()} />}
              notes={
                <>
                  {status()}
                  <Show when={dl() && (active() || state() === "available")}>
                    <div class={`dsheet__progress dsheet__progress--${state()}`}>
                      <ProgressRing state={dl()!.state} progress={dl()!.progress} size="2.4rem" />
                      <div>
                        <strong>{state() === "available" ? "Ready to watch" : RING_LABEL[dl()!.state]}{state() === "downloading" ? ` · ${Math.floor(dl()!.progress * 100)}%` : ""}</strong>
                        <span>
                          {state() === "downloading"
                            ? [dl()!.eta_seconds ? formatEta(dl()!.eta_seconds!) : "", dl()!.speed_bps ? formatSpeed(dl()!.speed_bps!) : ""].filter(Boolean).join(" · ")
                            : state() === "searching" ? "Looking for a good release…"
                            : state() === "stalled" ? "No progress for a while — it’ll keep trying"
                            : state() === "importing" ? "Moving it into your library…"
                            : state() === "requested" ? "Waiting for an admin to approve"
                            : failed() ? "Nothing suitable found yet" : ""}
                        </span>
                      </div>
                    </div>
                  </Show>
                  <Show when={!canAutoAdd() && !available() && !active()}>
                    <p class="dsheet__fine">Requests are reviewed by your server’s admin before downloading.</p>
                  </Show>
                </>
              }
              synopsis={c().overview}
              play={
                <>
                  <Show when={available()}>
                    <button type="button" class="btn btn--primary btn--lg" data-autofocus onClick={() => void actions.play({ ...c(), media_type: props.media })}>
                      <Icon name="play" /> <span>Play</span>
                    </button>
                  </Show>
                  <Show when={failed() && dl()?.request_id}>
                    <button type="button" class="btn btn--accent btn--lg" data-autofocus onClick={() => void actions.retry(dl()!.request_id, c().title)}>
                      <Icon name="retry" /> <span>Try again</span>
                    </button>
                  </Show>
                  <Show when={!available() && !active() && c().status !== "requested"}>
                    <button
                      type="button"
                      class="btn btn--accent btn--lg"
                      data-autofocus
                      aria-disabled={isBusy(props.media, props.tmdbId) || (picked() != null && picked()!.length === 0) ? "true" : undefined}
                      onClick={() => void add()}
                    >
                      <Icon name="plus" />
                      <span>
                        {isBusy(props.media, props.tmdbId) ? "Adding…" : `${canAutoAdd() ? "Add to library" : "Request"}${c().status === "partially" ? " missing" : ""}`}
                      </span>
                      <Show when={props.media === "tv"}>
                        <small class="btn__aside">
                          {picked() == null ? "All seasons" : `${picked()!.length} season${picked()!.length === 1 ? "" : "s"}`}
                        </small>
                      </Show>
                    </button>
                  </Show>
                  <Show when={!available() && vodTwin(c())}>
                    {(h) => (
                      <a class="btn btn--iptv" href={h()} onClick={() => props.onClose()}>
                        <Icon name="live" /> <span>Play now on IPTV</span>
                      </a>
                    )}
                  </Show>
                </>
              }
              actions={
                <>
                  <Show when={d()?.trailer_youtube_id}>
                    <button type="button" class="btn" onClick={() => setTrailer(true)}>
                      <Icon name="film" /> <span>Trailer</span>
                    </button>
                  </Show>
                  <MyListButton item={{ type: props.media === "tv" ? "series" : "movie", tmdb_id: props.tmdbId, title: c().title, year: c().year }} />
                </>
              }
              overlays={
                <Show when={trailer() && d()?.trailer_youtube_id}>
                  {(id) => <TrailerModal youtubeId={id()} title={c().title} onClose={() => setTrailer(false)} />}
                </Show>
              }
            >
              <Show when={props.media === "tv" && seasons().length && !available() && !active()}>
                <TcSection title="Seasons to add" class="tcard__addseasons">
                  <div data-tc-line><SeasonChips pick={pick} /></div>
                </TcSection>
              </Show>
              <MoreLikeThis of={{ kind: props.media === "tv" ? "show" : "movie", tmdb_id: props.tmdbId }} onOpen={props.onClose} />
              <TcCast cast={d()?.cast ?? []} />
              <ReviewsSection data={reviews()} strip limit={8} />
            </TitlePage>
          )}
        </Show>
      </div>
    </Portal>
  );
}
