import { createResource, For, Show, type JSX } from "solid-js";
import { Icon, Row } from "@reel/ui";
import { api, ApiError, type LaneSource } from "../api";
import { primeFromCards } from "../lib/downloads";
import { usePageFocus } from "../lib/focus";
import { isAdmin } from "../lib/auth";
import { href } from "../lib/mode";
import { DiscoverTile, useDiscoverSheet } from "../components/Discover";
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
  usePageFocus(() => !!rows.error || !!rows(), () => el);

  const tmdbMissing = () => rows.error instanceof ApiError && rows.error.status === 424;

  return (
    <div class="page discover" ref={el}>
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
          <div class="discover__rows">
            <For each={rows()}>
              {(r, i) => (
                <Row title={r.title} subtitle={SOURCE[r.source]} class={`row--discover row--src-${r.source}`}>
                  <For each={r.cards}>{(c, j) => <DiscoverTile card={c} onOpen={sheet.open} autofocus={i() === 0 && j() === 0} />}</For>
                </Row>
              )}
            </For>
          </div>
        </Show>
      </Show>
      {sheet.view()}
    </div>
  );
}
