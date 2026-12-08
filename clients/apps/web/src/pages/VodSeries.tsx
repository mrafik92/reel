import { createEffect, createMemo, createResource, createSignal, Show, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { useLocation, useNavigate } from "@solidjs/router";
import { Icon, formatRuntime } from "@reel/ui";
import { vod, type VodEpisode, type VodId, type VodSeason, type VodSeries as Series } from "../api/vod";
import { itemHref, toPath } from "../lib/links";
import { ErrorState } from "../components/States";
import { RatingsStrip, ReviewsSection, useReviews } from "../components/Reviews";
import { vodRatings } from "../lib/vodRatings";
import { vodHref, vodPlayHref } from "../components/vod/links";
import { VersionPicker } from "../components/vod/Versions";
import { VodEyebrow, VodFineprint, VodSkeleton } from "../components/vod/Detail";
import { TrailerModal } from "../components/Trailer";
import { useTitleFocus, useTitleId } from "../components/TitleSheet";
import { MyListButton } from "../components/MyList";
import { EpisodeStill } from "../components/EpisodeStill";
import { EpisodeMark } from "../components/EpisodeMark";
import { toast } from "../lib/toast";
import { LibraryRequestButton, SeasonChips, useLibraryRequest } from "../components/AddToLibrary";
import { TcCast, TcEpisodeStrip, TcSeasons, TcSection, TcText, TitlePage } from "../components/TitlePage";
import { MoreLikeThis } from "../components/MoreLikeThis";

/** An IPTV series: hero, season tabs, and the episode list with progress. */
export default function VodSeries(): JSX.Element {
  const id = useTitleId();
  const [s, { refetch }] = createResource(id, (x) => vod.series(x));
  const navigate = useNavigate();
  const location = useLocation<{ version?: boolean }>();
  // Each version of a show has its own seasons, so a version is a page (#137). Opening the show
  // from a card goes to the version this user last played; a version picked by hand stays. In the
  // pop-over (#173) the shell turns this into the pop-over's own address, keeping the state.
  const openVersion = (v: VodId) =>
    navigate(toPath(vodHref({ kind: "series", id: v })), { replace: true, scroll: false, state: { ...location.state, version: true } });
  createEffect(() => {
    const x = s();
    const pref = x?.preferred_version_id;
    if (x && pref != null && String(pref) !== String(x.id) && !location.state?.version) openVersion(pref);
  });
  let el!: HTMLDivElement;
  useTitleFocus(() => !!s() || !!s.error, () => el);

  return (
    <div class="page detail vdetail" ref={el}>
      <Show when={!s.error} fallback={<ErrorState error={s.error} title="Couldn’t open this IPTV series" onRetry={refetch} />}>
        {/* Keyed: another version is another show, with its own season and episode state. */}
        <Show when={s()} keyed fallback={<VodSkeleton />}>
          {(x) => <SeriesBody s={x} onVersion={openVersion} />}
        </Show>
      </Show>
    </div>
  );
}

/** An episode's watch state as the page shows it: the server's, or a mark made here (#460). */
interface Watch {
  played: (e: VodEpisode) => boolean;
  /** In progress. The server decides when an episode is watched (credits or last minute, #460). */
  live: (e: VodEpisode) => boolean;
}

/** Where to pick up: the episode Continue watching resumes (`up_next_id`, #460), else the one
 *  after the last watched, else the start. */
function nextUp(seasons: VodSeason[], w: Watch, upId?: VodId | null): { season: VodSeason; ep: VodEpisode } | undefined {
  const flat: { season: VodSeason; ep: VodEpisode }[] = [];
  seasons.forEach((season) => season.episodes.forEach((ep) => flat.push({ season, ep })));
  if (!flat.length) return undefined;
  const going = upId != null && flat.find((x) => String(x.ep.id) === String(upId));
  if (going) return going;
  let last = -1;
  flat.forEach((x, i) => w.played(x.ep) && (last = i));
  return flat[last + 1] ?? flat[0];
}

function SeriesBody(props: { s: Series; onVersion: (id: VodId) => void }): JSX.Element {
  const s = () => props.s;
  const seasons = () => s().seasons.slice().sort((a, b) => a.season_no - b.season_no);
  // Marks made on this page (#460): rows keep their place and focus instead of reloading.
  const [marks, setMarks] = createStore<Record<string, boolean>>({});
  const w: Watch = {
    played: (e) => marks[String(e.id)] ?? !!e.played,
    live: (e) => !(String(e.id) in marks) && !e.played && !!e.progress && e.progress > 0.005,
  };
  const live = w.live;
  const [upId, setUpId] = createSignal(s().up_next_id);
  const up = createMemo(() => nextUp(seasons(), w, upId()));
  /** Play's episode after a mark: the server's choice, as Continue watching makes it. */
  const refreshUp = () =>
    vod.series(s().id).then(
      (x) => setUpId(x.up_next_id ?? null),
      () => undefined,
    );
  const markEpisode = async (ep: VodEpisode, next: boolean) => {
    await vod.setPlayed("episodes", ep.id, next);
    setMarks(String(ep.id), next);
    void refreshUp();
  };
  const allEpisodes = () => seasons().flatMap((x) => x.episodes);
  const seriesPlayed = () => allEpisodes().length > 0 && allEpisodes().every(w.played);
  const [savingSeries, setSavingSeries] = createSignal(false);
  const markSeries = async () => {
    if (savingSeries()) return;
    const next = !seriesPlayed();
    setSavingSeries(true);
    try {
      await vod.setPlayed("series", s().id, next);
      allEpisodes().forEach((e) => setMarks(String(e.id), next));
      await refreshUp();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn’t update", "error");
    } finally {
      setSavingSeries(false);
    }
  };
  const [seasonNo, setSeasonNo] = createSignal<number>(up()?.season.season_no ?? seasons()[0]?.season_no ?? 1);
  const season = () => seasons().find((x) => x.season_no === seasonNo()) ?? seasons()[0];
  const local = () => s().library_item_id ?? null;
  const reviews = useReviews(() => (s().tmdb_id ? { media: "tv", tmdbId: s().tmdb_id! } : undefined));
  const [trailer, setTrailer] = createSignal(false);
  const lib = useLibraryRequest(() => ({ media: "tv", tmdbId: s().tmdb_id, title: s().title, year: s().year, libraryItemId: local() }));
  const nEpisodes = () => seasons().reduce((a, x) => a + x.episodes.length, 0);
  const code = (sn: number, en: number) => `S${sn} E${en}`;
  const started = () => seasons().some((x) => x.episodes.some((e) => w.played(e) || live(e)));
  const playEp = (_sn: VodSeason, ep: VodEpisode, fromStart = false) =>
    vodPlayHref("episode", ep.id, { series: s().id, fromStart, t: !fromStart && live(ep) && ep.runtime_s ? ep.progress! * ep.runtime_s : 0 });

  const libPlay = () => (
    <a class="btn btn--primary btn--lg" href={itemHref({ id: local()!, kind: "show" })} data-autofocus>
      <Icon name="play" /> <span>Watch from your library</span>
    </a>
  );
  const upPlay = (u: () => { season: VodSeason; ep: VodEpisode }) => (
    <a class={local() ? "btn" : "btn btn--primary btn--lg"} href={playEp(u().season, u().ep)} data-autofocus={local() ? undefined : ""}>
      <Icon name={local() ? "live" : "play"} />
      <span>
        {live(u().ep) ? "Resume" : started() ? "Continue" : "Play"}{" "}
        {code(u().season.season_no, u().ep.episode_no)}
      </span>
      <Show when={local()}><small class="btn__aside">on IPTV</small></Show>
    </a>
  );
  const noEpisodes = () => <p class="note"><Icon name="alert" /> Your provider lists no episodes for this series yet.</p>;
  const others = () => (
    <>
      <MyListButton item={{ type: "series", vod_id: s().id }} />
      <Show when={allEpisodes().length}>
        <button type="button" class="btn" aria-pressed={seriesPlayed()} aria-disabled={savingSeries() ? "true" : undefined} onClick={() => void markSeries()}>
          <Icon name={seriesPlayed() ? "eyeoff" : "eye"} /> <span>{seriesPlayed() ? "Mark unwatched" : "Mark watched"}</span>
        </button>
      </Show>
      {/* Add to library (#420). A series already there opens it with the first button. */}
      <Show when={!local()}>
        <LibraryRequestButton r={lib} />
      </Show>
      <VersionPicker versions={s().versions} selected={s().id} preferred={s().preferred_version_id} onSelect={(id) => String(id) !== String(s().id) && props.onVersion(id)} />
      <Show when={s().trailer_youtube_id}>
        <button type="button" class="btn" onClick={() => setTrailer(true)}>
          <Icon name="film" /> <span>Trailer</span>
        </button>
      </Show>
    </>
  );
  // Which seasons Add asks for, as in Discover's sheet: all of them unless some are unticked.
  const pickSeasons = () => (
    <Show when={!local() && lib.state().kind === "add" && lib.pick.seasons().length}>
      <SeasonChips pick={lib.pick} class="vseasons" />
    </Show>
  );
  const meta = () => (
    <p class="meta">
      <Show when={s().year}><span>{s().year}</span></Show>
      <Show when={seasons().length}>
        <span>{seasons().length} {seasons().length === 1 ? "season" : "seasons"} · {nEpisodes()} episodes</span>
      </Show>
      <Show when={(s().genres ?? []).length}><span>{s().genres!.slice(0, 3).join(" / ")}</span></Show>
    </p>
  );
  const ratings = () => <RatingsStrip data={{ ratings: vodRatings(s(), reviews()) }} />;
  const alsoLocal = () => (
    <Show when={local()}>
      <p class="vlib"><Icon name="check" /> <span><strong>Also in your library.</strong> Open it there to play from your own server.</span></p>
    </Show>
  );
  const seasonOptions = () =>
    seasons().map((sn) => ({
      value: sn.season_no,
      label: /^season \d+$/i.test(sn.name ?? "") || !sn.name ? `Season ${sn.season_no}` : sn.name,
    }));
  const trailerModal = () => (
    <Show when={trailer() && s().trailer_youtube_id}>
      <TrailerModal youtubeId={s().trailer_youtube_id!} title={s().title} onClose={() => setTrailer(false)} />
    </Show>
  );

  /** Play in the bar: the library copy, else the episode Play starts. */
  const barPlay = () => (local() ? itemHref({ id: local()!, kind: "show" }) : up() ? playEp(up()!.season, up()!.ep) : null);

  // One page on every form factor (#481).
  return (
    <TitlePage
      backdrop={s().backdrop_url}
      logo={s().logo_url}
      title={s().title}
      eyebrow={<VodEyebrow kind="series" categoryId={s().category_id} />}
      meta={meta()}
      ratings={ratings()}
      notes={
        <>
          {alsoLocal()}
          <Show when={!local() && !up()}>{noEpisodes()}</Show>
        </>
      }
      synopsis={s().overview}
      barPlay={barPlay()}
      play={
        <>
          <Show when={local()}>{libPlay()}</Show>
          <Show when={up()}>{(u) => upPlay(u)}</Show>
        </>
      }
      actions={others()}
      overlays={trailerModal()}
    >
      <Show when={!local() && lib.state().kind === "add" && lib.pick.seasons().length}>
        <TcSection title="Seasons to add" class="tcard__addseasons">
          <div data-tc-line>{pickSeasons()}</div>
        </TcSection>
      </Show>
      <Show when={seasons().length}>
        <TcSection title="Episodes" class="tcard__series">
          <TcSeasons seasons={seasonOptions()} selected={seasonNo()} onSelect={(v: number) => setSeasonNo(v)} />
          <Show when={season()} keyed>
            {(sn) => (
              <TcEpisodeStrip
                count={sn.episodes.length}
                initial={Math.max(0, sn.episodes.findIndex((e) => e.id === up()?.ep.id))}
                label={`Season ${sn.season_no} episodes`}
                card={(i: number) => <EpisodeCard ep={sn.episodes[i]!} w={w} series={s().backdrop_url} href={playEp(sn, sn.episodes[i]!)} next={up()?.ep.id === sn.episodes[i]!.id} />}
                info={(i: number) => <EpisodeInfo season={sn} ep={sn.episodes[i]!} w={w} onMark={markEpisode} />}
              />
            )}
          </Show>
        </TcSection>
      </Show>
      <MoreLikeThis of={{ vod_kind: "series", vod_id: Number(s().id) }} />
      <TcCast cast={s().cast} />
      <ReviewsSection data={reviews()} strip />
      <TcText class="tcard__about" label={`About ${s().title}`}>
        <h2 class="tcard__heading">About {s().title}</h2>
        <VodFineprint local={!!local()} />
      </TcText>
    </TitlePage>
  );
}

/** Providers often name episodes "Episode 4" / "الحلقة 4": show the number once, not twice. */
function genericTitle(ep: VodEpisode): boolean {
  return /^(episode|ep\.?|الحلقة)\s*\d+$/i.test(ep.title.trim());
}

function minutesLeft(ep: VodEpisode, p: number): number {
  return p && ep.runtime_s ? Math.round(((1 - p) * ep.runtime_s) / 60) : 0;
}

function EpisodeCard(props: { ep: VodEpisode; w: Watch; href: string; next: boolean; series?: string | null }): JSX.Element {
  const e = () => props.ep;
  const played = () => props.w.played(e());
  const p = () => (props.w.live(e()) ? e().progress! : 0);
  return (
    <a
      class="tpep__card"
      classList={{ "is-watched": played(), "is-next": props.next }}
      href={props.href}
      data-fid={`ve:${e().id}`}
      data-nav-default={props.next ? "" : undefined}
      aria-label={`Episode ${e().episode_no}${genericTitle(e()) ? "" : ": " + e().title}${played() ? ", watched" : p() ? `, ${minutesLeft(e(), p())} minutes left` : ""}`}
    >
      <EpisodeStill src={e().still_url} series={props.series} played={played()} progress={p()} />
      <span class="tpep__title" dir="auto">{genericTitle(e()) ? `Episode ${e().episode_no}` : `${e().episode_no}. ${e().title}`}</span>
      <Show when={p()} fallback={<Show when={e().runtime_s}><span class="tpep__time">{formatRuntime(e().runtime_s)}</span></Show>}>
        <span class="tpep__time">{minutesLeft(e(), p())} min left</span>
      </Show>
    </a>
  );
}

function EpisodeInfo(props: { season: VodSeason; ep: VodEpisode; w: Watch; onMark: (ep: VodEpisode, next: boolean) => Promise<void> }): JSX.Element {
  const e = () => props.ep;
  const played = () => props.w.played(e());
  const p = () => (props.w.live(e()) ? e().progress! : 0);
  return (
    <>
      <div class="tpeps__text">
        <p class="tpeps__line">
          <b dir="auto">S{props.season.season_no} · E{e().episode_no}{genericTitle(e()) ? "" : ` · ${e().title}`}</b>
          <Show when={played()}><span> · Watched</span></Show>
          <Show when={!played() && p()}><span> · {minutesLeft(e(), p())} min left</span></Show>
        </p>
        <Show when={e().overview}><p class="tpeps__syn" dir="auto">{e().overview}</p></Show>
      </div>
      <EpisodeMark played={played()} name={`Episode ${e().episode_no}`} labelled onToggle={(next) => props.onMark(e(), next)} />
    </>
  );
}
