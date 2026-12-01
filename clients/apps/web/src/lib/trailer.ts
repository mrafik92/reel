/**
 * The YouTube embed for a trailer. Reel serves every page with `Referrer-Policy: no-referrer`, and
 * YouTube refuses an embed whose request carries no referrer ("Video player configuration error",
 * error 153; seen on Google TV). The iframe overrides the policy for itself only, so YouTube learns
 * the site's origin and never a path.
 */
export const TRAILER_REFERRER_POLICY = "strict-origin-when-cross-origin" as const;

export function trailerEmbedUrl(youtubeId: string): string {
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}?autoplay=1&rel=0&modestbranding=1`;
}
