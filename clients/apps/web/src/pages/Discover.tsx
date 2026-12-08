import { createResource, createSignal, For, Show, untrack, type JSX } from "solid-js";
import { Icon, Row } from "@reel/ui";
import { api, ApiError, type LaneSource } from "../api";
import { primeFromCards } from "../lib/downloads";
import { usePageFocus } from "../lib/focus";
import { isAdmin } from "../lib/auth";
import { href, TV } from "../lib/mode";
import { DiscoverCardMenu, DiscoverTile, discoverNote, useDiscoverSheet } from "../components/Discover";
import { vodTwin } from "../components/vod/links";
import { TvRows } from "../components/next/TvRows";
import { discoverFeedTitle, discoverKey, discoverRow } from "../lib/discoverFeed";
import { homeStops } from "../lib/feed";
import type { DiscoverCard, DiscoverLane } from "../api";
import { PhoneBar } from "../components/next/PhoneTools";
import "../styles/next.css";
import { ErrorState, SkeletonRow } from "../components/States";

/** The small source tag after a lane's title. */
const SOURCE: Record<LaneSource, string> = { tmdb: "TMDB", trakt: "Trakt", iptv: "IPTV", for_you: "For you" };

export default function Discover(): JSX.Element {
  // One call: the server picks the lanes, their order, and shows each title once (#474).
  const [rows, { refetch }] = createResource(async () => {
    const { lanes } = await api.discoverLanes();
    lanes.forEach((l) => primeFromCards(l.cards));
    return lanes;
  });
  const sheet = useDiscoverSheet();
  let el!: HTMLDivElement;
  // The TV row engine keeps its own focus (#504); the scrolling page restores focus as usual.
  if (!TV) usePageFocus(() => !!rows.error || !!rows(), () => el);

  const tmdbMissing = () => rows.error instanceof ApiError && rows.error.status === 424;

  return (
    <div class="page discover" classList={{ "discover--tv": TV }} ref={el}>
      <PhoneBar title="Discover" />
      <header class="page-head">
        <p class="eyebrow eyebrow--accent">Discover</p>
        <div class="page-head__row">
          <h1 class="page-title">Find something new</h1>
          {/* Looks like a search field (#496): the grey button sat on the title on phones. */}
          <a class="dsearch" href={href("/search")} aria-label="Search everything">
            <Icon name="search" />
            <span>Search movies and shows</span>
          </a>
        </div>
        <p class="page-lede">Fresh picks from TMDB, Trakt, your IPTV provider and what you watch. Add a title and it downloads straight into your library.</p>
      </header>

      <Show when={!rows.error} fallback={
        <Show when={tmdbMissing()} fallback={<ErrorState error={rows.error} onRetry={refetch} />}>
          <div class="state">
            <h2 class="state__title">Discover isn’t connected yet</h2>
            <p class="state__body">
              {isAdmin()
                ? "Add a TMDB API key to the server config (tmdb_api_key, or the REEL_TMDB_API_KEY environment variable) and restart it."
                : "Your server’s admin needs to connect it to TMDB first."}
            </p>
          </div>
        </Show>
      }>
        <Show when={rows()} fallback={<><SkeletonRow /><SkeletonRow /></>}>
          <Show when={TV} fallback={
          <div class="discover__rows">
            <For each={rows()}>
              {(r, i) => (
                <Row title={r.title} subtitle={SOURCE[r.source]} class={`row--discover row--src-${r.source}`}>
                  <For each={r.cards}>{(c, j) => <DiscoverTile card={c} onOpen={sheet.open} autofocus={i() === 0 && j() === 0} />}</For>
                </Row>
              )}
            </For>
          </div>
          }>
            <DiscoverTvRows lanes={rows()!} onOpen={sheet.open} />
          </Show>
        </Show>
      </Show>
      {sheet.view()}
    </div>
  );
}

/**
 * Discover on TV (#504): Home's row engine, so the focused title grows into the focus card and its
 * details show under the row. OK opens the Discover menu (#496) by the focus card.
 */
function DiscoverTvRows(props: { lanes: DiscoverLane[]; onOpen: (c: DiscoverCard) => void }): JSX.Element {
  const cards = new Map<string, DiscoverCard>();
  // Built once: the engine never changes a stop it has shown. The menu shows the live request state.
  const stops = untrack(() =>
    homeStops({
      billboard: [],
      tiles: [],
      rows: props.lanes.map((l) =>
        discoverRow(
          l.id,
          l.title,
          l.cards.map((c) => {
            cards.set(discoverKey(c), c);
            const twin = vodTwin(c);
            return discoverFeedTitle(c, { iptv: !!twin, note: discoverNote(c)?.replace(" your library", " library"), href: href("/discover"), playHref: twin });
          }),
        ),
      ),
    }),
  );
  const [menu, setMenu] = createSignal<{ card: DiscoverCard; anchor: HTMLElement }>();
  return (
    <>
      <TvRows
        stops={stops}
        memoryKey="discover"
        backToTop
        holding={() => !!menu()}
        onOpen={(t, frame) => {
          const c = cards.get(t.key);
          if (c) setMenu({ card: c, anchor: frame });
        }}
      />
      <Show when={menu()}>
        {(m) => <DiscoverCardMenu card={m().card} anchor={m().anchor} onOpen={props.onOpen} onClose={() => setMenu(undefined)} />}
      </Show>
    </>
  );
}
