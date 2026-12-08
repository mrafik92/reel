/**
 * An episode's own picture (#482). The server keeps a library episode's still (TMDB's `still_path`,
 * or the episode's local thumb) in the episode's `poster`, so `poster_url` comes first; `backdrop_url`
 * is only a fallback for an episode that carries one. Null when the episode has neither: the row
 * then shows the series' wide picture (#444).
 */
export function episodeStill(ep: { poster_url?: string | null; backdrop_url?: string | null }): string | null {
  return ep.poster_url || ep.backdrop_url || null;
}
