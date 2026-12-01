/**
 * The new Home's data in live mode until the server feed exists (#175): an adapter over what the
 * server serves today (`GET /home`, IPTV Continue watching, My List, the film library's browse
 * lanes), mapped into the feed's view-model (`lib/feed.ts`). Wave 2 deletes this file and loads
 * `GET /home/feed` in `api/homeFeed.ts` instead.
 *
 * What it can't give: today's summaries carry no synopsis, age rating, season count or badges, and the
 * focus card never fetches per title. Those parts stay empty here. Logo art and taglines (#350) pass
 * straight through.
 */
import type { ItemSummary, Library } from "@reel/ui";
import type { FeedRow, FeedTitle, HomeFeed } from "../lib/feed";
import { continueTile, episodeTag } from "../lib/continue";
import { itemHref, libraryHref, playHref } from "../lib/links";
import { laneHref } from "../lib/browse";
import { vodHref, vodPlayHref } from "../components/vod/links";
import { api, type BrowseLane } from "./index";
import { myList, type MyListEntry } from "./mylist";
import { vod, type VodCard, type VodContinueEntry } from "./vod";

function fromSummary(it: ItemSummary): FeedTitle {
  const show = it.kind === "show";
  return {
    key: `lib:${it.id}`,
    source: "library",
    item_id: it.id,
    kind: show ? "show" : "movie",
    title: it.title,
    year: it.year,
    genres: (it.genres ?? []).slice(0, 2),
    runtime_s: show ? null : it.runtime_s,
    rating: it.rating,
    tagline: it.tagline,
    poster_url: it.poster_url,
    backdrop_url: it.backdrop_url,
    logo_url: it.logo_url,
    progress: it.progress,
    badges: [],
    href: itemHref(it),
    play_href: show ? itemHref(it) : playHref(it),
  };
}

/** An episode in progress wears its series' title and poster; the link still resumes the episode. */
function fromContinue(it: ItemSummary): FeedTitle {
  const tile = continueTile(it);
  const resume = playHref(it, { at: it.resume_s });
  const p = it.progress ?? 0;
  return {
    ...fromSummary(tile),
    key: it.series ? `lib:${it.series.id}` : `lib:${it.id}`,
    item_id: it.series?.id ?? it.id,
    kind: it.series || it.kind === "episode" ? "show" : "movie",
    runtime_s: it.series ? null : it.runtime_s,
    remaining_s: it.runtime_s && p ? Math.round(it.runtime_s * (1 - p)) : null,
    episode: it.kind === "episode" ? episodeTag(it) || null : null,
    // The card stands for the series; an episode's own logo or tagline (if any) would be the wrong one.
    logo_url: it.series ? null : it.logo_url,
    tagline: it.series ? null : it.tagline,
    href: resume,
    play_href: resume,
  };
}

function fromVodCard(c: VodCard): FeedTitle {
  const show = c.kind === "series";
  return {
    key: `vod:${c.kind}:${c.id}`,
    source: c.library_item_id != null ? "both" : "iptv",
    item_id: c.library_item_id,
    vod_id: c.id,
    kind: show ? "show" : "movie",
    title: c.title,
    year: c.year,
    genres: (c.genres ?? []).slice(0, 2),
    rating: c.tmdb_rating ?? c.rating,
    tagline: c.tagline,
    poster_url: c.poster_url,
    logo_url: c.logo_url,
    progress: c.progress,
    badges: [],
    href: vodHref(c),
    play_href: show ? vodHref(c) : vodPlayHref("movie", c.id),
  };
}

function fromVodContinue(e: VodContinueEntry): FeedTitle {
  const episode = e.card.kind === "series";
  const resume = vodPlayHref(episode ? "episode" : "movie", e.play_id, { t: e.position_s, fromStart: !e.position_s, series: episode ? e.card.id : undefined });
  return {
    ...fromVodCard(e.card),
    episode: episode ? episodeTag(e) || null : null,
    href: resume,
    play_href: resume,
  };
}

function fromMyList(e: MyListEntry): FeedTitle | null {
  if (e.library) return fromSummary(e.library);
  if (e.vod) return { ...fromVodCard(e.vod), badges: e.new_episodes ? [{ kind: "new_episodes", label: "New episodes" }] : [] };
  return null;
}

/** Because you watched, Top unwatched and one genre, as today's Home shows them. */
function pickLanes(all: BrowseLane[]): BrowseLane[] {
  const ok = all.filter((l) => l.items.length >= 4);
  const out: BrowseLane[] = [];
  for (const kind of ["because_you_watched", "top_unwatched", "genre"]) {
    const l = ok.find((x) => x.kind === kind && out.indexOf(x) < 0);
    if (l) out.push(l);
  }
  return out;
}

const dedupe = (items: FeedTitle[]): FeedTitle[] => {
  const seen = new Set<string>();
  return items.filter((t) => (seen.has(t.key) ? false : (seen.add(t.key), true)));
};

export async function legacyHomeFeed(): Promise<HomeFeed> {
  const [home, libs] = await Promise.all([api.home(), api.libraries()]);
  const filmLib = libs.find((l: Library) => l.kind === "movies" && l.item_count > 0);
  const [iptv, list, lanes] = await Promise.all([
    vod.continuation().catch(() => undefined),
    myList.list().catch(() => [] as MyListEntry[]),
    filmLib ? api.browseLanes(filmLib.id).then(pickLanes, () => [] as BrowseLane[]) : Promise.resolve([] as BrowseLane[]),
  ]);

  const rows: FeedRow[] = [];
  const cont = dedupe([...home.continue_watching.map(fromContinue), ...(iptv?.continue_watching ?? []).map(fromVodContinue)]);
  rows.push({ id: "continue", kind: "continue", title: "Continue watching", items: cont });
  rows.push({ id: "my_list", kind: "my_list", title: "My List", items: list.map(fromMyList).filter((t): t is FeedTitle => !!t) });
  for (const lane of lanes) {
    const because = lane.kind === "because_you_watched";
    rows.push({
      id: `lane:${lane.key}`,
      kind: because ? "because" : lane.kind === "genre" ? "genre" : lane.kind,
      title: lane.title,
      items: lane.items.slice(0, 20).map((it) => {
        const t = fromSummary(it);
        return because ? { ...t, badges: [{ kind: "because" as const, label: lane.title }] } : t;
      }),
      see_all: laneHref(lane, libs),
    });
  }
  rows.push({ id: "recent", kind: "new", title: "Recently added", items: home.recently_added.filter((i) => i.kind !== "episode").slice(0, 20).map(fromSummary) });
  for (const r of home.rows) {
    const lib = libs.find((l) => l.id === r.library_id);
    rows.push({
      id: `library:${r.library_id}`,
      kind: "library",
      title: r.title,
      items: r.items.slice(0, 20).map(fromSummary),
      see_all: lib ? libraryHref(lib) : null,
    });
  }
  const featured = home.recently_added.find((i) => i.backdrop_url && i.kind !== "episode");
  return { billboard: featured ? [fromSummary(featured)] : [], tiles: [], rows: rows.filter((r) => r.items.length) };
}
