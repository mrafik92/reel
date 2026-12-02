/**
 * Where the new Home (epic #349) gets its data: `GET /home/feed` (#175), through `api/feed.ts` (HTTP, or
 * the wire-shaped fixtures in mock mode) and the one adapter in `lib/feedWire.ts`. The first page has the
 * billboard, the tiles and four rows; `createFeedPager` fetches the next pages as the viewer moves down.
 */
import { createSignal, type Accessor } from "solid-js";
import type { FeedRow, HomeFeed } from "../lib/feed";
import { fromWireFeed, fromWireRow } from "../lib/feedWire";
import { feedApi, type FeedSource, type FeedType } from "./feed";

export function loadHomeFeed(type: FeedType = "all", source: FeedSource = "all"): Promise<HomeFeed> {
  return feedApi.home(type, null, source).then((f) => fromWireFeed(f, type));
}

export interface FeedPager {
  /** Every row loaded so far, the first page's first. */
  rows: Accessor<FeedRow[]>;
  /** A next page exists and hasn't been loaded. */
  hasMore: Accessor<boolean>;
  /** Load the next page, unless one is loading or there is none. A failed page can be asked again. */
  more(): void;
}

/**
 * Rows of a paged feed. `fetch(cursor)` loads one page; rows already shown keep their place, and a row
 * id seen before is dropped (paging is by offset, so a plan rebuilt between two pages can repeat a row,
 * A108).
 */
export function createFeedPager(first: { rows: FeedRow[]; next?: string | null }, fetch: (cursor: string) => Promise<{ rows: FeedRow[]; next?: string | null }>): FeedPager {
  const [rows, setRows] = createSignal(first.rows);
  const [next, setNext] = createSignal(first.next ?? null);
  let loading = false;
  return {
    rows,
    hasMore: () => !!next(),
    more() {
      const cursor = next();
      if (!cursor || loading) return;
      loading = true;
      fetch(cursor).then(
        (page) => {
          loading = false;
          const seen = new Set(rows().map((r) => r.id));
          const add = page.rows.filter((r) => r.items.length > 0 && !seen.has(r.id));
          if (add.length) setRows(rows().concat(add));
          setNext(page.next ?? null);
        },
        () => {
          loading = false;
        },
      );
    },
  };
}

/** The pager of the Home feed after its first page. */
export function homeFeedPager(feed: HomeFeed, type: FeedType = "all", source: FeedSource = "all"): FeedPager {
  return createFeedPager(feed, (cursor) =>
    feedApi.home(type, cursor, source).then((f) => ({ rows: f.rows.map((r) => fromWireRow(r, type)), next: f.next })),
  );
}
