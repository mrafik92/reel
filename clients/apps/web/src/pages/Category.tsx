import { createMemo, createResource, Match, Show, Switch, type JSX } from "solid-js";
import { useNavigate, useParams } from "@solidjs/router";
import { Icon } from "@reel/ui";
import { feedApi, type FeedSource, type FeedType, type WireCategoryPage } from "../api/feed";
import { createFeedPager } from "../api/homeFeed";
import { homeStops } from "../lib/feed";
import { fromWireRow } from "../lib/feedWire";
import { TV } from "../lib/mode";
import { categoryHome, feedTypeOf, tabKindOf } from "../lib/typeTabs";
import { feedSource, sourceChoice } from "../lib/sourceChoice";
import { PhoneSourceSwitch, SourceEmpty, useSourceAvailability } from "../components/SourceChoice";
import { usePageFocus } from "../lib/focus";
import { ErrorState, SkeletonRow } from "../components/States";
import { useTopBarCategories, useTopBarTitle } from "../components/TopBar";
import { CategoryBar } from "../components/next/CategoryBar";
import { barChips, type BarChip } from "../lib/categoryBar";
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
  // Under a tab the page follows the tab's source switch (#434).
  const kind = () => (props.type && props.type !== "all" ? tabKindOf(props.type) : null);
  const available = useSourceAvailability(kind);
  // A memo: availability resolving without changing the source mustn't load the page again.
  const source = createMemo((): FeedSource => {
    const k = kind();
    return k ? feedSource(sourceChoice(k), available()) : "all";
  });
  const [page, { refetch }] = createResource(
    () => [params.slug, type(), source()] as const,
    ([slug, t, src]) => feedApi.categoryRows(slug, t, null, src),
  );
  useTopBarTitle(() => page()?.label);
  // The genre bar (#544): the tiles of this page's type and source, the current one marked. The list
  // keeps its identity while only the current chip changes, so a switch doesn't rebuild the chips (and
  // TV focus stays on the one the viewer is on).
  const [tiles] = createResource(
    () => [type(), source()] as const,
    ([t, src]) => feedApi.categories(t, src).catch(() => []),
  );
  const chips = createMemo<BarChip[]>(
    () => barChips(tiles.latest ?? [], { slug: params.slug, label: page.latest?.slug === params.slug ? page.latest.label : undefined }, type()),
    [],
    { equals: (a, b) => a.length === b.length && a.every((c, i) => c.slug === b[i]!.slug && c.label === b[i]!.label) },
  );
  useTopBarCategories(() => (chips().length ? { chips: chips(), current: params.slug } : undefined));
  const navigate = useNavigate();
  // Back to where the viewer came from (Home or the tab), or there when the page was opened directly.
  const goBack = () => (window.history.length > 1 ? window.history.back() : navigate(categoryHome(type())));
  let el!: HTMLDivElement;
  if (!TV) usePageFocus(() => !!page() || !!page.error, () => el);

  return (
    <div class="nexthome nextcat" classList={{ "nexthome--tv": TV, "nexthome--src": !!kind() && !!available(), "is-reloading": page.loading && !!page() }} ref={el}>
      <div class="cathead" classList={{ "cathead--bar": chips().length > 0 }}>
        <button type="button" class="cathead__back" aria-label="Back" onClick={() => goBack()}>
          <Icon name="back" />
        </button>
        <Show when={chips().length} fallback={<h1 class="cathead__title">{page()?.label ?? ""}</h1>}>
          <h1 class="vh">{page()?.label ?? ""}</h1>
          <CategoryBar chips={chips()} current={params.slug} />
        </Show>
      </div>
      <Show when={kind() && available() ? kind() : null}>
        {(k) => (
          <div class="phonesrc phonesrc--cat">
            <PhoneSourceSwitch kind={k()} />
          </div>
        )}
      </Show>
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
        {/* Keyed: another source is another list, so the row engine starts over. */}
        <Match when={page()} keyed>
          {(p) => (
            <Show
              when={p.rows.length || !kind() || source() === "all"}
              fallback={<SourceEmpty type={feedTypeOf(kind()!)} source={source() as "library" | "iptv"} category={p.label} />}
            >
              <Rows page={p} slug={params.slug} type={type()} source={source()} />
            </Show>
          )}
        </Match>
      </Switch>
    </div>
  );
}

function Rows(props: { page: WireCategoryPage; slug: string; type: FeedType; source: FeedSource }): JSX.Element {
  const wire = (r: WireCategoryPage["rows"][number]) => fromWireRow(r, props.type);
  const pager = createFeedPager({ rows: props.page.rows.map(wire), next: props.page.next }, (cursor) =>
    feedApi.categoryRows(props.slug, props.type, cursor, props.source).then((p) => ({ rows: p.rows.map(wire), next: p.next })),
  );
  const more = () => (pager.hasMore() ? pager.more : undefined);
  const stops = createMemo(() => homeStops({ billboard: [], tiles: [], rows: pager.rows() }));
  return (
    <Show when={TV} fallback={<div class="nexthome__rows"><ScrollRows rows={pager.rows()} onNearEnd={more()} /></div>}>
      <TvRows stops={stops()} onNearEnd={more()} memoryKey={props.type === "all" ? `category:${props.slug}` : `category:${props.type}:${props.slug}`} backToTop={false} />
    </Show>
  );
}
