import type { Rating, Reviews } from "../api";
import type { VodCard } from "../api/vod";

type Scores = Pick<VodCard, "rating" | "tmdb_rating">;

/**
 * Every score of an IPTV title, each labelled with its source: what `/reviews` returned (IMDb,
 * Rotten Tomatoes, Metacritic, TMDB), Reel's cached TMDB score while that loads or when it has
 * none, and the provider's own score.
 */
export function vodRatings(title: Scores, reviews?: Pick<Reviews, "ratings">): Rating[] {
  const out = [...(reviews?.ratings ?? [])];
  const tmdb = title.tmdb_rating ?? 0;
  if (tmdb > 0 && !out.some((r) => r.source === "tmdb")) {
    out.push({ source: "tmdb", label: "TMDB", value: `${tmdb.toFixed(1)}/10`, score_100: Math.round(tmdb * 10) });
  }
  const provider = title.rating ?? 0;
  if (provider > 0) out.push({ source: "provider", label: "Provider", value: `${provider.toFixed(1)}/10` });
  return out;
}

/** The one score a card has room for: TMDB when known, else the provider's (e.g. "TMDB 7.8"). */
export function cardRating(c: Scores): string {
  const tmdb = c.tmdb_rating ?? 0;
  if (tmdb > 0) return `TMDB ${tmdb.toFixed(1)}`;
  const provider = c.rating ?? 0;
  return provider > 0 ? `Provider ${provider.toFixed(1)}` : "";
}
