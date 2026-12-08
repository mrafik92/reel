/**
 * Phase 1 API response shapes (SPEC §4.1). Wire format is snake_case.
 *
 * Hand-written until the server exports these through OpenAPI; once they land in
 * `@reel/sdk` (`components["schemas"]`), re-export from there instead.
 */

/** Database ids are SQLite INTEGER primary keys. */
export type Id = number;

export type LibraryKind = "movies" | "shows";
export type ItemKind = "movie" | "show" | "season" | "episode";
export type Hdr = "none" | "hdr10" | "hlg" | "dv";

export interface Library {
  id: Id;
  name: string;
  kind: LibraryKind;
  paths: string[];
  item_count: number;
}

export interface ItemSummary {
  id: Id;
  kind: ItemKind;
  title: string;
  year?: number | null;
  /** Relative, e.g. `/api/v1/images/poster/{item_id}?w=342` */
  poster_url?: string | null;
  backdrop_url?: string | null;
  season_no?: number | null;
  episode_no?: number | null;
  parent_id?: Id | null;
  /** 0..1 */
  progress?: number | null;
  resume_s?: number | null;
  played: boolean;
  /** Unix seconds */
  added_at: number;
  /** Browse metadata (movies/shows); optional so older servers still type-check. */
  rating?: number | null;
  runtime_s?: number | null;
  genres?: string[] | null;
  /** The series of an episode in Continue watching: its title and art, while `id` stays the episode to resume. */
  series?: SeriesRef | null;
  /**
   * The title's logo art (movies and shows, from TMDB): a transparent PNG sized for a 500 px wide
   * slot. Absent when TMDB has none or it hasn't been looked up yet: show the title in text.
   */
  logo_url?: string | null;
  /** The title's TMDB tagline (movies and shows). */
  tagline?: string | null;
}

export interface SeriesRef {
  id: Id;
  title: string;
  poster_url?: string | null;
  backdrop_url?: string | null;
}

export interface CastMember {
  name: string;
  character?: string | null;
  photo_url?: string | null;
  /** TMDB person id → `/person/{id}` (absent for unmatched/NFO-only cast). */
  person_tmdb_id?: number | null;
}

export interface VideoStreamInfo {
  codec: string;
  width: number;
  height: number;
  hdr: Hdr;
  bit_depth: number;
}

export interface AudioStreamInfo {
  index: number;
  codec: string;
  channels: number;
  language?: string | null;
  title?: string | null;
  default: boolean;
}

export interface SubtitleStreamInfo {
  index: number;
  codec: string;
  language?: string | null;
  title?: string | null;
  forced: boolean;
  external: boolean;
}

export interface EpisodeSegment {
  item_id: Id;
  start_s: number;
  end_s: number;
  source: "chapter" | "split" | "manual";
}

export interface MediaFile {
  id: Id;
  container: string;
  duration_s: number;
  size: number;
  /** `/api/v1/direct/{id}` */
  url: string;
  /**
   * Multi-episode files (`S01E02E03`): every episode item stored in this file, in
   * episode order. Absent for ordinary files.
   */
  item_ids?: Id[] | null;
  /** Multi-episode files (#25): where each episode starts and ends, in seconds of the file. */
  segments?: EpisodeSegment[] | null;
  video?: VideoStreamInfo | null;
  audio: AudioStreamInfo[];
  subtitles: SubtitleStreamInfo[];
}

export interface ItemDetail extends ItemSummary {
  overview?: string | null;
  runtime_s?: number | null;
  rating?: number | null;
  content_rating?: string | null;
  genres: string[];
  tmdb_id?: number | null;
  cast: CastMember[];
  children_count: number;
  files: MediaFile[];
  /** YouTube id of the title's trailer (films and shows, from TMDB). */
  trailer_youtube_id?: string | null;
  /** Shows: the episode Play picks, the same one Continue watching resumes (#460). */
  up_next?: ItemSummary | null;
}

export interface Page<T> {
  items: T[];
  next_cursor?: string | null;
}

export interface HomeRow {
  library_id: Id;
  title: string;
  items: ItemSummary[];
}

export interface Home {
  continue_watching: ItemSummary[];
  recently_added: ItemSummary[];
  rows: HomeRow[];
}

export type LibrarySort = "title" | "added" | "year" | "rating" | "runtime" | "random";
