import { describe, expect, test } from "bun:test";
import { discoverFeedTitle, discoverKey, discoverRow } from "../src/lib/discoverFeed";
import { metaParts } from "../src/lib/feed";
import type { DiscoverCard } from "../src/api";

const card = {
  tmdb_id: 7, media_type: "tv", title: "Harbour Lights", year: 2022, status: "none", vote_average: 8.5,
  overview: "Port investigators.", tagline: "Everything comes in through the port.", poster_url: "/p", backdrop_url: "/b", logo_url: "/l",
} as DiscoverCard;

describe("Discover on the TV row engine (#504)", () => {
  test("a card becomes a feed title with the focus card's art and the detail line", () => {
    const t = discoverFeedTitle(card, { iptv: true, note: "Requested", href: "/discover", playHref: "/vod/series/9" });
    expect(t.key).toBe(discoverKey(card));
    expect(t.kind).toBe("show");
    expect(t.source).toBe("iptv");
    expect([t.backdrop_url, t.logo_url, t.tagline, t.rating]).toEqual(["/b", "/l", "Everything comes in through the port.", 8.5]);
    expect(t.play_href).toBe("/vod/series/9");
    expect(metaParts(t)).toEqual(["Show", "2022", "Requested"]);
  });

  test("not on IPTV: no IPTV mark; Play goes where a click goes", () => {
    const t = discoverFeedTitle({ ...card, media_type: "movie" } as DiscoverCard, { iptv: false, href: "/discover" });
    expect(t.source).toBe("library");
    expect(t.play_href).toBe("/discover");
    expect(metaParts(t)).toEqual(["Movie", "2022"]);
  });

  test("lanes keep their ids apart from Home's rows", () => {
    expect(discoverRow("trending-week", "Trending", []).id).toBe("discover:trending-week");
  });
});
