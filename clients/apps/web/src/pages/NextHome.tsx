import { createEffect, createMemo, createResource, Match, Show, Switch, type JSX } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import { homeFeedPager, loadHomeFeed } from "../api/homeFeed";
import type { FeedSource, FeedType } from "../api/feed";
import { homeStops, type HomeFeed } from "../lib/feed";
import { TV } from "../lib/mode";
import { browserRedirect, tabKindOf, type TabKind } from "../lib/typeTabs";
import { feedSource, sourceChoice } from "../lib/sourceChoice";
import { usePageFocus } from "../lib/focus";
import { ErrorState, FirstRun, SkeletonRow } from "../components/States";
import { PhoneSourceSwitch, SourceEmpty, useSourceAvailability } from "../components/SourceChoice";
import { ScrollRows } from "../components/next/ScrollRows";
import { TvRows } from "../components/next/TvRows";
import { Billboard, createBillboard } from "../components/next/Billboard";
import { ScrollTiles } from "../components/next/Tiles";
import { PhoneTools } from "../components/next/PhoneTools";
import "../styles/next.css";

/**
 * The streaming-style Home of epic #349, behind the `next` flag (`lib/mode.ts`), fed by `GET /home/feed`
 * (#175). On TV every row takes the screen (`TvRows`); desktop and phones scroll (`ScrollRows`). Rows
 * after the first page load as the viewer moves down. Above the rows: the billboard (#171) and the
 * category tiles (#356).
 */
export default function NextHome(): JSX.Element {
  return <StreamHome type="all" />;
}

/**
 * The Shows and Movies tabs with the `next` flag (#357, A131): Home's structure filtered to one type. A
 * deep link into today's browser (`/movies?lib=2&genre=Drama`) goes on to `/movies/all` with its query.
 */
export function TypeTab(props: { type: "movie" | "show" }): JSX.Element {
  const loc = useLocation();
  const navigate = useNavigate();
  const to = () => browserRedirect(loc);
  createEffect(() => {
    const t = to();
    if (t) navigate(t, { replace: true });
  });
  return (
    <Show when={!to()}>
      <StreamHome type={props.type} />
    </Show>
  );
}

/**
 * Home's structure for one feed type; the Shows and Movies tabs (#357) pass `show` / `movie`. On a tab
 * the source switch (#434) filters the whole page: a new choice reloads the feed in place.
 */
export function StreamHome(props: { type: FeedType }): JSX.Element {
  const kind = (): TabKind | null => (props.type === "all" ? null : tabKindOf(props.type));
  const available = useSourceAvailability(kind);
  // A memo: availability resolving without changing the source mustn't load the page again.
  const source = createMemo((): FeedSource => {
    const k = kind();
    return k ? feedSource(sourceChoice(k), available()) : "all";
  });
  const [feed, { refetch }] = createResource(() => [props.type, source()] as const, ([type, src]) => loadHomeFeed(type, src));
  let el!: HTMLDivElement;
  // The TV engine restores its own row and title; scrolling pages restore focus and scroll as usual.
  if (!TV) usePageFocus(() => !!feed() || !!feed.error, () => el);

  return (
    <div class="nexthome" classList={{ "nexthome--tv": TV, "nexthome--src": !!kind() && !!available(), "is-reloading": feed.loading && !!feed() }} ref={el}>
      <div class="home__phonebar">
        <span class="logo">
          <span class="logo__mark" aria-hidden="true"><i /></span>
          <span class="logo__word">reel</span>
        </span>
        <PhoneTools />
      </div>
      {/* Phones have no top bar: the switch sits above the billboard (CSS shows it on phones only). */}
      <Show when={kind() && available() ? kind() : null}>
        {(k) => (
          <div class="phonesrc">
            <PhoneSourceSwitch kind={k()} />
          </div>
        )}
      </Show>
      <Switch>
        <Match when={feed.error}>
          <ErrorState error={feed.error} onRetry={refetch} />
        </Match>
        <Match when={!feed()}>
          <div class="nexthome__rows" aria-busy="true" aria-label="Loading">
            <SkeletonRow count={8} />
            <SkeletonRow count={8} />
          </div>
        </Match>
        {/* Keyed: another source is another feed, so the rows, the billboard and the TV engine start over. */}
        <Match when={feed()} keyed>
          {(f) => <Feed feed={f} type={props.type} source={source()} />}
        </Match>
      </Switch>
    </div>
  );
}

function Feed(props: { feed: HomeFeed; type: FeedType; source: FeedSource }): JSX.Element {
  const pager = homeFeedPager(props.feed, props.type, props.source);
  const more = () => (pager.hasMore() ? pager.more : undefined);
  const stops = createMemo(() => homeStops({ ...props.feed, rows: pager.rows() }, { billboard: true, tiles: true }));
  const navigate = useNavigate();
  return (
    <Show
      when={pager.rows().length || props.feed.billboard.length}
      fallback={props.type !== "all" && props.source !== "all" ? <SourceEmpty type={props.type} source={props.source} /> : <FirstRun />}
    >
      <Show
        when={TV}
        fallback={
          <div class="nexthome__rows">
            <Show when={props.feed.billboard.length}>
              <Billboard state={createBillboard(props.feed.billboard, (to) => navigate(to))} tv={false} />
            </Show>
            <Show when={props.feed.tiles.length}>
              <ScrollTiles tiles={props.feed.tiles} />
            </Show>
            <ScrollRows rows={pager.rows()} onNearEnd={more()} />
          </div>
        }
      >
        {/* Each tab remembers its own stop, tile and row positions (Back from a category lands on its tile). */}
        <TvRows stops={stops()} onNearEnd={more()} memoryKey={props.type === "all" ? "home" : `tab:${props.type}`} />
      </Show>
    </Show>
  );
}
