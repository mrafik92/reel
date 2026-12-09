import { formatRuntime, type Id, type ItemSummary } from "@reel/ui";

/** One row of the player's episode list (#528): a library or an IPTV episode. */
export interface EpisodeEntry {
  key: string;
  no: number;
  title: string;
  runtime_s?: number | null;
  /** 0..1 */
  progress?: number | null;
  played?: boolean | null;
  /** Where picking it goes: the player for that episode, resuming like Next does. */
  href: string;
}

export interface EpisodeSeason {
  key: string;
  label: string;
  episodes: () => Promise<EpisodeEntry[]>;
}

/** The show's seasons and where the playing episode sits in them. */
export interface EpisodeGuide {
  series?: string;
  seasons: EpisodeSeason[];
  /** The playing episode's season and episode keys. */
  season: string;
  episode: string;
}

/** "Episode 3", "Ep. 3" or the Arabic "الحلقة 3": a provider's filler title, shown as the number alone. */
const GENERIC = /^(episode|ep\.?|الحلقة)\s*\d+$/i;

export function episodeTitle(e: Pick<EpisodeEntry, "no" | "title">): string {
  const t = e.title.trim();
  return !t || GENERIC.test(t) ? `Episode ${e.no}` : `${e.no}. ${t}`;
}

/** "45m · Watched", "45m · 12m left" or "45m". */
export function episodeDetail(e: Pick<EpisodeEntry, "runtime_s" | "progress" | "played">): string | undefined {
  const parts: string[] = [];
  const run = e.runtime_s ?? 0;
  if (run > 0) parts.push(formatRuntime(run));
  if (e.played) parts.push("Watched");
  else if (run > 0 && e.progress != null && e.progress > 0.01) parts.push(`${formatRuntime(Math.max(60, run * (1 - e.progress)))} left`);
  return parts.length ? parts.join(" · ") : undefined;
}

/** Season 0 is the specials: listed last, like the title page does. */
function seasonOrder(a: number, b: number): number {
  return (a === 0 ? 1e6 : a) - (b === 0 ? 1e6 : b);
}

export function seasonLabel(no: number, name?: string | null): string {
  if (no === 0) return "Specials";
  return name && !/^season\s*\d+$/i.test(name.trim()) ? name.trim() : `Season ${no}`;
}

/**
 * A library show's guide: its seasons from `children(show)`, each season's episodes fetched when
 * it is opened. A show whose episodes hang straight off it (no season items) is one season.
 */
export async function libraryGuide(o: {
  show: Id;
  series?: string;
  /** The playing episode, its season item (`parent_id`) and number. */
  episode: Pick<ItemSummary, "id" | "parent_id" | "season_no">;
  children: (id: Id) => Promise<ItemSummary[]>;
  href: (e: ItemSummary) => string;
}): Promise<EpisodeGuide> {
  const entries = (items: ItemSummary[]): EpisodeEntry[] =>
    items
      .filter((e) => e.kind === "episode")
      .sort((a, b) => (a.episode_no ?? 0) - (b.episode_no ?? 0))
      .map((e) => ({
        key: String(e.id),
        no: e.episode_no ?? 0,
        title: e.title,
        runtime_s: e.runtime_s,
        progress: e.progress,
        played: e.played,
        href: o.href(e),
      }));
  const top = await o.children(o.show);
  const seasons = top.filter((c) => c.kind === "season").sort((a, b) => seasonOrder(a.season_no ?? 0, b.season_no ?? 0));
  if (!seasons.length) {
    return {
      series: o.series,
      seasons: [{ key: String(o.show), label: "Season 1", episodes: () => Promise.resolve(entries(top)) }],
      season: String(o.show),
      episode: String(o.episode.id),
    };
  }
  const current =
    seasons.find((s) => o.episode.parent_id != null && String(s.id) === String(o.episode.parent_id)) ??
    seasons.find((s) => s.season_no === o.episode.season_no) ??
    seasons[0]!;
  return {
    series: o.series,
    seasons: seasons.map((s) => ({
      key: String(s.id),
      label: seasonLabel(s.season_no ?? 0, s.title),
      episodes: () => o.children(s.id).then(entries),
    })),
    season: String(current.id),
    episode: String(o.episode.id),
  };
}

/** An IPTV series' guide: the provider hands every season's episodes in one answer. */
export function vodGuide(o: {
  series?: string;
  seasons: { season_no: number; name?: string | null; episodes: { id: string | number; episode_no: number; title: string; runtime_s?: number | null; progress?: number | null; played?: boolean | null }[] }[];
  episode: string | number;
  href: (id: string | number, progress?: number | null) => string;
}): EpisodeGuide {
  const seasons = o.seasons
    .filter((s) => s.episodes.length)
    .sort((a, b) => seasonOrder(a.season_no, b.season_no));
  const current = seasons.find((s) => s.episodes.some((e) => String(e.id) === String(o.episode))) ?? seasons[0];
  return {
    series: o.series,
    seasons: seasons.map((s) => {
      const list: EpisodeEntry[] = s.episodes
        .slice()
        .sort((a, b) => a.episode_no - b.episode_no)
        .map((e) => ({
          key: String(e.id),
          no: e.episode_no,
          title: e.title,
          runtime_s: e.runtime_s,
          progress: e.progress,
          played: e.played,
          href: o.href(e.id, e.progress),
        }));
      return { key: `s${s.season_no}`, label: seasonLabel(s.season_no, s.name), episodes: () => Promise.resolve(list) };
    }),
    season: current ? `s${current.season_no}` : "",
    episode: String(o.episode),
  };
}
