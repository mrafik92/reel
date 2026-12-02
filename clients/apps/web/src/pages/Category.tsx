import { createMemo, createResource, Match, Show, Switch, type JSX } from "solid-js";
import { useNavigate, useParams } from "@solidjs/router";
import { Icon } from "@reel/ui";
import { feedApi, type FeedType, type WireCategoryPage } from "../api/feed";
import { createFeedPager } from "../api/homeFeed";
import { homeStops } from "../lib/feed";
import { fromWireRow } from "../lib/feedWire";
import { TV } from "../lib/mode";
import { categoryHome } from "../lib/typeTabs";
import { usePageFocus } from "../lib/focus";
import { ErrorState, SkeletonRow } from "../components/States";
import { useTopBarTitle } from "../components/TopBar";
import { ScrollRows } from "../components/next/ScrollRows";
import { TvRows } from "../components/next/TvRows";
import "../styles/next.css";

/**
 * A category page (#356, design doc §3.6): `/category/{slug}`, rows of library and IPTV titles from
 * `GET /categories/{slug}/rows` in the same row engine as Home, the first row focused on entry. The top
 * bar shows the category's name instead of the tabs. Back returns to Home, where focus is on the tile it
 * came from (the engine remembers it). Opened from the Shows or Movies tab (#357) it is
 * `/{shows|movies}/category/{slug}`: `type` keeps that type's titles, and Back returns to the tab.
 */
export default function Category(props: { type?: FeedType }): JSX.Element {
  const params = useParams<{ slug: string }>();
  const type = (): FeedType => props.type ?? "all";
  const [page, { refetch }] = createResource(
    () => [params.slug, type()] as const,
    ([slug, t]) => feedApi.categoryRows(slug, t),
  );
  useTopBarTitle(() => page()?.label);
  const navigate = useNavigate();
  // Back to where the viewer came from (Home or the tab), or there when the page was opened directly.
  const goBack = () => (window.history.length > 1 ? window.history.back() : navigate(categoryHome(type())));
  let el!: HTMLDivElement;
  if (!TV) usePageFocus(() => !!page() || !!page.error, () => el);

  return (
    <div class="nexthome nextcat" classList={{ "nexthome--tv": TV }} ref={el}>
      <div class="cathead">
        <button type="button" class="cathead__back" aria-label="Back" onClick={() => goBack()}>
          <Icon name="back" />
        </button>
        <h1 class="cathead__title">{page()?.label ?? ""}</h1>
      </div>
      <Switch>
        <Match when={page.error}>
          <ErrorState error={page.error} onRetry={refetch} />
        </Match>
        <Match when={!page()}>
          <div class="nexthome__rows" aria-busy="true" aria-label="Loading">
            <SkeletonRow count={8} />
            <SkeletonRow count={8} />
          </div>
        </Match>
        <Match when={page()}>{(p) => <Rows page={p()} slug={params.slug} type={type()} />}</Match>
      </Switch>
    </div>
  );
}

function Rows(props: { page: WireCategoryPage; slug: string; type: FeedType }): JSX.Element {
  const wire = (r: WireCategoryPage["rows"][number]) => fromWireRow(r, props.type);
  const pager = createFeedPager({ rows: props.page.rows.map(wire), next: props.page.next }, (cursor) =>
    feedApi.categoryRows(props.slug, props.type, cursor).then((p) => ({ rows: p.rows.map(wire), next: p.next })),
  );
  const more = () => (pager.hasMore() ? pager.more : undefined);
  const stops = createMemo(() => homeStops({ billboard: [], tiles: [], rows: pager.rows() }));
  return (
    <Show when={TV} fallback={<div class="nexthome__rows"><ScrollRows rows={pager.rows()} onNearEnd={more()} /></div>}>
      <TvRows stops={stops()} onNearEnd={more()} memoryKey={props.type === "all" ? `category:${props.slug}` : `category:${props.type}:${props.slug}`} backToTop={false} />
    </Show>
  );
}
