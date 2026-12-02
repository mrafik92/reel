import { createResource, For, Index, Show, type JSX } from "solid-js";
import { Icon, PosterCard, Row, type ItemSummary } from "@reel/ui";
import { api, type DownloadItem, type RequestDto } from "../api";
import { myList, myListVersion, type MyListEntry } from "../api/mylist";
import { vod } from "../api/vod";
import { currentUser } from "../lib/auth";
import { downloadQueue, downloads } from "../lib/downloads";
import { usePageFocus } from "../lib/focus";
import { continueSubtitle, continueTile } from "../lib/continue";
import { itemHref, playHref } from "../lib/links";
import { href } from "../lib/mode";
import { canRequest, downloadTiles, myReelRows, requestTiles, ROW_LIMIT, SEE_ALL, type MyReelRow, type RequestTile } from "../lib/myReel";
import { MyListCard } from "../components/MyList";
import { VodContinueCard } from "../components/ContinueWatching";
import { useDiscoverSheet } from "../components/Discover";
import { EmptyState, ErrorState } from "../components/States";
import { createWatchRooms, ROOMS_PATH } from "../lib/watchRooms";
import { roomsSummaryText } from "../lib/watchText";

const TITLES: Record<MyReelRow, string> = {
  mylist: "My List",
  continue: "Continue watching",
  requests: "Requests",
  downloads: "Downloads",
};

const EMPTY: Record<MyReelRow, string> = {
  mylist: "Nothing on your list yet. Add titles with My List on a title page.",
  continue: "Nothing in progress. Films and episodes you start show up here.",
  requests: "No requests yet. Find something in Discover and add it.",
  downloads: "Nothing downloading right now.",
};

/**
 * My Reel (#358, A112): one personal tab with rows for My List, Continue watching, Requests and
 * Downloads, in today's `Row` and `PosterCard`. Each row ends in "See all", which opens the full page.
 */
export default function MyReel(): JSX.Element {
  const requests = () => canRequest(currentUser());
  const rows = () => myReelRows(requests());

  const [list] = createResource(myListVersion, () => myList.list().catch(() => [] as MyListEntry[]));
  const [libContinue] = createResource(() => api.home().then((h) => h.continue_watching, () => [] as ItemSummary[]));
  const [vodContinue] = createResource(() => vod.continuation().then((c) => c.continue_watching, () => []));
  const [reqs] = createResource(requests, (ok) => (ok ? api.requests({ limit: 100 }).catch(() => [] as RequestDto[]) : Promise.resolve([] as RequestDto[])));
  const sheet = useDiscoverSheet();

  const ready = () => !list.loading && !libContinue.loading && !vodContinue.loading && !reqs.loading;
  let el!: HTMLDivElement;
  usePageFocus(ready, () => el);

  const reqTiles = () => requestTiles(reqs() ?? [], (tmdb) => downloads.get(tmdb));
  const dlTiles = () => downloadTiles(downloadQueue());

  return (
    <div class="myreel" ref={el}>
      <header class="myreel__head">
        <h1 class="page-title">My Reel</h1>
      </header>
      <RoomsEntry />
      <Show when={ready()} fallback={<div class="myreel__loading" aria-busy="true" aria-label="Loading" />}>
        <For each={rows()}>
          {(row) => (
            <Row title={TITLES[row]} class="row--myreel">
              {row === "mylist" ? (
                <For each={(list() ?? []).slice(0, ROW_LIMIT)} fallback={<Empty row={row} />}>
                  {(e) => <MyListCard entry={e} badge onDiscover={sheet.open} />}
                </For>
              ) : row === "continue" ? (
                <Show when={(libContinue() ?? []).length + (vodContinue() ?? []).length} fallback={<Empty row={row} />}>
                  <For each={libContinue() ?? []}>
                    {(item) => (
                      <PosterCard
                        item={continueTile(item)}
                        href={playHref(item, { at: item.resume_s })}
                        subtitle={continueSubtitle(item)}
                      />
                    )}
                  </For>
                  <For each={vodContinue() ?? []}>
                    {(entry) => <VodContinueCard entry={entry} badge focusPrefix="myreel" />}
                  </For>
                </Show>
              ) : row === "requests" ? (
                // Index: the tiles are rebuilt on every progress tick; keyed rendering would replace the
                // focused card and drop key focus.
                <Index each={reqTiles()} fallback={<Empty row={row} />}>
                  {(t) => <RequestCard tile={t()} onOpen={() => sheet.open(discoverFor(t().request))} />}
                </Index>
              ) : (
                <Index each={dlTiles()} fallback={<Empty row={row} />}>
                  {(d, i) => <DownloadCard item={d()} index={i} />}
                </Index>
              )}
              <Show when={SEE_ALL[row]}>{(to) => <SeeAllCard href={to()} label={TITLES[row]} fid={`seeall:${row}`} />}</Show>
            </Row>
          )}
        </For>
      </Show>
      {sheet.view()}
    </div>
  );
}

/** Watch together (#417): shown while you host, joined or are invited to a room; opens the Rooms page. */
function RoomsEntry(): JSX.Element {
  const { rooms } = createWatchRooms();
  const line = () => roomsSummaryText(rooms() ?? []);
  return (
    <Show when={line()}>
      <a class="myreel__rooms" href={href(ROOMS_PATH)} data-fid="myreel:rooms" aria-label={`Watch together: ${line()}`}>
        <Icon name="users" class="myreel__rooms-icon" />
        <span class="myreel__rooms-text">
          <strong>Watch together</strong>
          <span>{line()}</span>
        </span>
        <Icon name="forward" class="myreel__rooms-go" />
      </a>
    </Show>
  );
}

const discoverFor = (r: RequestDto) => ({
  tmdb_id: r.tmdb_id,
  media_type: r.media_type,
  title: r.title ?? "",
  poster_url: r.poster_url,
  status: "requested" as const,
  progress: null,
});

/** A request with its progress ring (the same overlay as Discover); OK opens its sheet. */
function RequestCard(props: { tile: RequestTile; onOpen: () => void }): JSX.Element {
  const r = () => props.tile.request;
  const item = (): ItemSummary => ({
    // Not a library id: negative and offset, so it can't collide with My List's stubs (-entry id).
    id: -(2_000_000 + r().id),
    kind: r().media_type === "tv" ? "show" : "movie",
    title: r().title ?? `TMDB #${r().tmdb_id}`,
    poster_url: r().poster_url,
    played: false,
    added_at: r().created_at,
  });
  return (
    <PosterCard
      item={item()}
      href="#"
      subtitle={r().media_type === "tv" ? "Series" : "Film"}
      download={{ request_id: String(r().id), tmdb_id: r().tmdb_id, state: props.tile.state, progress: props.tile.progress, eta_seconds: null, speed_bps: null }}
      onClick={(e) => {
        e.preventDefault();
        props.onOpen();
      }}
    />
  );
}

/** A download from the Radarr / Sonarr queue: its title once in the library, the Downloads page before. */
function DownloadCard(props: { item: DownloadItem; index: number }): JSX.Element {
  const d = () => props.item;
  const item = (): ItemSummary => ({
    id: -(3_000_000 + props.index),
    kind: d().media_type === "tv" ? "show" : "movie",
    title: d().title,
    poster_url: d().poster_url,
    played: false,
    added_at: 0,
  });
  const target = () => (d().library_item_id ? itemHref({ id: d().library_item_id!, kind: item().kind }) : href("/downloads"));
  return (
    <PosterCard
      item={item()}
      href={target()}
      subtitle={d().media_type === "tv" && d().season != null ? `Season ${d().season}` : d().media_type === "tv" ? "Series" : "Film"}
      download={{ request_id: String(d().request_id ?? ""), tmdb_id: d().tmdb_id ?? 0, state: d().state, progress: d().progress, eta_seconds: d().eta_seconds ?? null, speed_bps: d().speed_bps ?? null }}
    />
  );
}

/** The last card of a row: opens the row's full page. */
function SeeAllCard(props: { href: string; label: string; fid: string }): JSX.Element {
  return (
    <a class="card card--poster seeall" href={href(props.href)} aria-label={`See all: ${props.label}`} data-fid={props.fid}>
      <div class="card__frame seeall__frame">
        <div class="seeall__body">
          <Icon name="forward" class="seeall__icon" />
          <span class="seeall__label">See all</span>
        </div>
      </div>
    </a>
  );
}

function Empty(props: { row: MyReelRow }): JSX.Element {
  return <p class="myreel__empty">{EMPTY[props.row]}</p>;
}

/** `/my/list`: every My List entry as a grid, the "See all" of My Reel's first row. */
export function MyListGrid(): JSX.Element {
  const [list] = createResource(myListVersion, () => myList.list());
  const sheet = useDiscoverSheet();
  let el!: HTMLDivElement;
  usePageFocus(() => !list.loading, () => el);
  return (
    <div class="page mylist-page" ref={el}>
      <header class="page-head">
        <p class="eyebrow eyebrow--accent">My Reel</p>
        <h1 class="page-title">My List</h1>
      </header>
      <Show when={!list.error} fallback={<ErrorState error={list.error} />}>
        <Show when={list()}>
          {(l) => (
            <Show
              when={l().length}
              fallback={
                <EmptyState title="Nothing on your list yet" body="Add films and series with My List on their title page, or from Discover.">
                  <a class="btn btn--primary" href={href("/discover")}>
                    <Icon name="compass" /> <span>Go to Discover</span>
                  </a>
                </EmptyState>
              }
            >
              <div class="mylist-grid" data-nav-group>
                <For each={l()}>{(e) => <MyListCard entry={e} badge onDiscover={sheet.open} />}</For>
              </div>
            </Show>
          )}
        </Show>
      </Show>
      {sheet.view()}
    </div>
  );
}
