/**
 * Mock IPTV on-demand catalogue (`?mock=1`): a big, messy, mostly-Arabic + international
 * Xtream-style catalogue — 100+ provider buckets, thousands of titles, patchy metadata.
 */
import type { CastMember } from "@reel/ui";
import { mockQuality } from "./select";
import { ApiError } from "../http";
import type { DecideResponse } from "../types";
import type {
  VodApi, VodCard, VodCategory, VodEpisode, VodHolder, VodId, VodKind, VodLane, VodMovie, VodQuery, VodSeason, VodSeries, VodVersion,
} from "../vod";
import { backdropArt, hash, posterArt, rng } from "./art";
import { buildDb, castFor, SAMPLE_VIDEO } from "./fixtures";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const latency = () => sleep(140 + Math.random() * 220);
const NOW_S = Math.floor(Date.UTC(2026, 9, 30, 20, 0, 0) / 1000);

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// ---------------------------------------------------------------------------
// Provider buckets

/** [name, weight, language, genre hint] */
type CatSeed = [string, number, "ar" | "en" | "xx", string?];

const MOVIE_CATS: CatSeed[] = [
  ["AR | New Releases 2026", 60, "ar"], ["AR | Egyptian Movies", 120, "ar"], ["AR | Egyptian Classics", 80, "ar", "Drama"],
  ["AR | Gulf Movies", 40, "ar"], ["AR | Syrian Movies", 30, "ar", "Drama"], ["AR | Lebanese Movies", 28, "ar"],
  ["AR | Moroccan Movies", 26, "ar"], ["AR | Tunisian Movies", 18, "ar"], ["AR | Iraqi Movies", 14, "ar"],
  ["AR | Comedy", 50, "ar", "Comedy"], ["AR | Action", 44, "ar", "Action"], ["AR | Horror", 16, "ar", "Horror"],
  ["AR | Ramadan Specials", 20, "ar", "Family"], ["AR | Plays مسرحيات", 36, "ar", "Comedy"], ["AR | Dubbed Movies", 40, "ar"],
  ["AR | Kids Dubbed", 34, "ar", "Animation"], ["AR | Documentary", 18, "ar", "Documentary"],
  ["EN | New Releases", 90, "en"], ["EN | 4K UHD", 60, "en"], ["EN | Action", 80, "en", "Action"], ["EN | Comedy", 70, "en", "Comedy"],
  ["EN | Drama", 70, "en", "Drama"], ["EN | Horror", 50, "en", "Horror"], ["EN | Thriller", 56, "en", "Thriller"],
  ["EN | Sci-Fi", 44, "en", "Science Fiction"], ["EN | Romance", 36, "en", "Romance"], ["EN | Documentary", 30, "en", "Documentary"],
  ["EN | Animation", 40, "en", "Animation"], ["EN | Family", 30, "en", "Family"], ["EN | Crime", 34, "en", "Crime"],
  ["EN | War", 18, "en", "War"], ["EN | Western", 14, "en", "Western"], ["EN | Oscar Winners", 24, "en", "Drama"],
  ["EN | Christmas", 16, "en", "Family"], ["EN | Stand-up Comedy", 20, "en", "Comedy"],
  ["NETFLIX | Movies", 70, "en"], ["DISNEY+ | Movies", 40, "en", "Family"], ["APPLE TV+ | Movies", 20, "en"],
  ["PRIME | Movies", 34, "en"], ["HBO | Movies", 22, "en"], ["SHAHID | أفلام", 40, "ar"], ["OSN+ | Movies", 24, "en"],
  ["BOX OFFICE | Cinema", 20, "en"], ["MULTI-AUDIO | Movies", 26, "en"], ["4K | HDR", 30, "en"], ["3D | Movies", 8, "en"],
  ["FR | Films", 40, "xx"], ["FR | Nouveautés", 20, "xx"], ["DE | Filme", 30, "xx"], ["IT | Film", 22, "xx"],
  ["ES | Películas", 30, "xx"], ["LAT | Películas", 26, "xx"], ["PT | Filmes", 16, "xx"], ["NL | Films", 12, "xx"],
  ["TR | Türk Filmleri", 40, "xx"], ["TR | Yeni Filmler", 16, "xx"], ["IN | Bollywood", 60, "xx"], ["IN | Tollywood", 30, "xx"],
  ["IN | Punjabi", 14, "xx"], ["PK | Pakistani", 12, "xx"], ["IR | Persian Movies", 18, "xx"], ["KU | Kurdish", 8, "xx"],
  ["KR | Korean Movies", 30, "xx"], ["JP | Anime Movies", 26, "xx", "Animation"], ["CN | Chinese Movies", 20, "xx"],
  ["PH | Filipino", 10, "xx"], ["AF | African Movies", 14, "xx"], ["SE | Filmer", 8, "xx"], ["PL | Filmy", 10, "xx"],
  ["RU | Фильмы", 18, "xx"], ["GR | Ταινίες", 8, "xx"], ["AL | Filma", 6, "xx"], ["RO | Filme", 8, "xx"],
  ["KIDS | Cartoons", 50, "en", "Animation"], ["KIDS | Pixar & Friends", 24, "en", "Animation"], ["KIDS | Arabic Cartoons", 30, "ar", "Animation"],
  ["SPORT | Documentaries", 14, "en", "Documentary"], ["MUSIC | Concerts", 12, "en", "Music"], ["ISLAMIC | Films", 14, "ar", "History"],
  ["COLLECTION | Spy Sagas", 20, "en", "Action"], ["COLLECTION | Car Chases", 12, "en", "Action"], ["COLLECTION | Wizarding", 10, "en", "Fantasy"],
  ["COLLECTION | Space Operas", 14, "en", "Science Fiction"], ["COLLECTION | Heist", 12, "en", "Crime"], ["COLLECTION | Monsters", 10, "en", "Horror"],
  ["COLLECTION | Adel Emam", 30, "ar", "Comedy"], ["COLLECTION | Ahmed Helmy", 16, "ar", "Comedy"], ["COLLECTION | Faten Hamama", 18, "ar", "Drama"],
  ["COLLECTION | Youssef Chahine", 12, "ar", "Drama"], ["COLLECTION | Soad Hosny", 14, "ar", "Romance"], ["COLLECTION | Black & White", 24, "ar", "Drama"],
  ["VIP | Premium 1080p", 30, "en"], ["VIP | Premium Arabic", 30, "ar"], ["ADULT ANIMATION", 8, "en", "Animation"],
  ["EN | Biography", 16, "en", "History"], ["EN | Music", 12, "en", "Music"], ["EN | Mystery", 20, "en", "Mystery"],
  ["EN | Fantasy", 20, "en", "Fantasy"], ["EN | Sports", 12, "en", "Sport"], ["EN | Classics", 26, "en", "Drama"],
  ["AR | Algerian Movies", 12, "ar"], ["AR | Sudanese Movies", 6, "ar"], ["AR | Jordanian Movies", 8, "ar"], ["AR | Palestinian Cinema", 10, "ar", "Drama"],
];

const SERIES_CATS: CatSeed[] = [
  ["AR | Ramadan 2026", 40, "ar"], ["AR | Ramadan 2025", 36, "ar"], ["AR | Egyptian Series", 50, "ar"], ["AR | Syrian Series", 30, "ar", "Drama"],
  ["AR | Gulf Series", 24, "ar"], ["AR | Lebanese Series", 16, "ar"], ["AR | Moroccan Series", 12, "ar"], ["AR | Old Classics", 20, "ar", "Drama"],
  ["AR | Sitcoms", 16, "ar", "Comedy"], ["AR | Kids Series", 16, "ar", "Animation"], ["SHAHID | مسلسلات", 30, "ar"],
  ["TR | Turkish Series (Arabic Dubbed)", 40, "ar", "Drama"], ["TR | Türk Dizileri", 24, "xx", "Drama"], ["IN | Hindi Series (Arabic Dubbed)", 14, "ar"],
  ["KR | K-Drama", 30, "xx", "Romance"], ["NETFLIX | Series", 50, "en"], ["HBO | Series", 26, "en"], ["APPLE TV+ | Series", 16, "en"],
  ["DISNEY+ | Series", 20, "en"], ["PRIME | Series", 20, "en"], ["EN | Drama", 30, "en", "Drama"], ["EN | Comedy", 30, "en", "Comedy"],
  ["EN | Crime", 24, "en", "Crime"], ["EN | Sci-Fi", 16, "en", "Science Fiction"], ["EN | Reality", 14, "en", "Reality"],
  ["EN | Documentary Series", 20, "en", "Documentary"], ["EN | Anime", 24, "en", "Animation"], ["KIDS | Cartoons", 30, "en", "Animation"],
  ["FR | Séries", 14, "xx"], ["ES | Series", 14, "xx"], ["DE | Serien", 10, "xx"], ["LAT | Novelas", 16, "xx", "Romance"],
];

// ---------------------------------------------------------------------------
// Title generators

const AR_A = ["ليل", "بيت", "طريق", "سر", "قلب", "ظل", "نجمة", "صيف", "شارع", "مدينة", "حكاية", "رسائل", "أيام", "زمن", "عودة", "بحر", "سوق", "باب", "حلم", "وعد", "أبناء", "نساء", "رجال", "ضحكة"];
const AR_B = ["المدينة", "الرمال", "الشمال", "القمر", "الذهب", "الصحراء", "الإسكندرية", "النيل", "الضباب", "العيد", "الحب", "الغائب", "الورد", "الجزيرة", "البحر", "الماضي", "الحارة", "الأمل", "الليل", "الشتاء", "الجبل", "الريح"];
const AR_LATIN = ["Kira w El Gen", "El Kebeer", "Bab El Shams", "Welad Rizk", "Sahar El Layali", "Hepta", "El Fil El Azraq", "Teer Enta", "Sherbet Loz", "Hassan w Morcos", "El Mamar", "Laylat El Eid", "Bel Arabi", "Khaly Balak", "Al Hayba", "El Asleyeen"];
const AR_OVERVIEW = [
  "حين يعود سليم إلى حارته القديمة بعد عشرين عاماً، يكتشف أن كل شيء تغيّر إلا سرّاً واحداً لم يجرؤ أحد على البوح به.",
  "عائلة بسيطة في الإسكندرية تجد نفسها في قلب صراع على ميراث لم يكن في الحسبان، في كوميديا دافئة عن الطمع والمحبة.",
  "ضابط شاب يلاحق عصابة تهريب على طول الحدود، ليكتشف أن أقرب الناس إليه يعرف أكثر مما يقول.",
  "قصة حب تبدأ في ليلة العيد وتمتد عبر ثلاثين عاماً من التحولات في مدينة لا تنام.",
  "مطربة شعبية تحاول العودة إلى المسرح بعد غياب طويل، بينما تطاردها فضيحة قديمة.",
];
const EN_ADJ = ["Silent", "Crimson", "Hollow", "Last", "Burning", "Golden", "Distant", "Broken", "Midnight", "Paper", "Iron", "Velvet", "Wild", "Electric", "Winter", "Lucky", "Bitter", "Secret", "Painted", "Restless", "Northern", "Savage"];
const EN_NOUN = ["Harbour", "Orchard", "Signal", "Garden", "Frontier", "Archive", "Mirror", "Season", "Canyon", "Parade", "Republic", "Protocol", "Carnival", "Garrison", "Atlas", "Rivers", "Summer", "Witness", "Machine", "Hotel", "Empire", "Cartel"];
const EN_SOLO = ["Ashfall", "Driftwood", "Afterglow", "Monsoon", "Saltmarsh", "Flicker", "Overpass", "Tremor", "Nightjar", "Copperhead", "Quarry", "Halcyon", "Sundial", "Wildcard", "Bellwether", "Firebreak", "Undertow", "Riptide"];
const XX = ["La Nuit de Marseille", "Der Lange Winter", "Il Silenzio", "La Casa del Mar", "Amor en Llamas", "Kara Sevda", "Dil Se Dil Tak", "Bahar Ki Raat", "Seoul Station", "Tokyo Drift Club", "Les Enfants du Port", "Das Boot Haus", "Sotto il Sole", "El Último Tren", "O Mar Azul", "Yeni Hayat", "Pyaar Ka Safar", "Sarab", "Moskva Noch", "Jeju Blues", "Kaze no Machi", "Babaji", "Ayla", "Söz"];
const EN_OVERVIEW = [
  "A small crew takes one last job that goes sideways in the most beautiful way.",
  "Two strangers share a sleeper carriage across a continent and a secret neither can keep.",
  "When the town's only cinema closes, its projectionist refuses to leave.",
  "An ex-soldier turned bodyguard is hired to protect the one witness everyone wants silenced.",
  "A family reunion on a remote island turns deadly when the ferry stops running.",
  "A detective with a perfect record takes the case that ended her father's career.",
];
const GENRES = ["Drama", "Comedy", "Action", "Thriller", "Romance", "Crime", "Horror", "Family", "Science Fiction", "Adventure", "Mystery", "Animation", "History", "Documentary"];
const AR_NUM = ["٢", "٣"];

/** Discover ("TMDB") titles that the provider also carries → Play now (IPTV) on Discover. */
const DISCOVER_MOVIES: [string, number, number][] = [["Tidewater", 700012, 2014], ["Halflight", 700015, 2021], ["Saltwind", 700017, 2009], ["Kingfisher", 700018, 2016], ["Nightswimmers", 700003, 2019], ["Velvet Fog", 700022, 2012]];
const DISCOVER_SHOWS: [string, number, number][] = [["Lighthouse Keepers", 800000, 2017], ["Signal & Noise", 800007, 2022], ["Glasshouse", 800008, 2020]];

/** #137: a listing of a title the provider has several times; rank 0 is the one cards show. */
interface VersionInfo {
  group?: string;
  rank?: number;
  name_raw?: string;
  tags?: Pick<VodVersion, "quality" | "language" | "codec" | "hdr" | "cut">;
}

interface MovieRec extends VodMovie, VersionInfo {
  overview_ar?: boolean;
}
type SeriesRec = VodSeries & VersionInfo;
const isExtraVersion = (x: VersionInfo) => (x.rank ?? 0) > 0;

export interface VodDb {
  movieCats: VodCategory[];
  seriesCats: VodCategory[];
  movies: MovieRec[];
  series: SeriesRec[];
  movieById: Map<string, MovieRec>;
  seriesById: Map<string, VodSeries>;
  episodeById: Map<string, { series: VodSeries; season: VodSeason; ep: VodEpisode }>;
}

/** Cached TMDB score for most titles with metadata; from the title hash so the seeded RNG is untouched. */
const mockTmdbRating = (hasMeta: boolean, s: number): number | null =>
  hasMeta && s % 5 !== 0 ? Math.round((5.2 + (s % 41) / 10) * 10) / 10 : null;

function build(): VodDb {
  const r = rng(2026);
  const lib = buildDb();
  const libFilms = (lib.byLibrary.get(1) ?? []).slice(0, 8).map((id) => lib.byId.get(id)!);
  const libShows = (lib.byLibrary.get(2) ?? []).slice(0, 2).map((id) => lib.byId.get(id)!);
  const pick = <T,>(a: T[]): T => a[Math.floor(r() * a.length)]!;
  const used = new Set<string>();

  const titleFor = (lang: CatSeed[2]): string => {
    let t = "";
    for (let i = 0; i < 30; i++) {
      const p = r();
      if (lang === "ar") t = p < 0.62 ? `${pick(AR_A)} ${pick(AR_B)}${r() > 0.85 ? " " + pick(AR_NUM) : ""}` : pick(AR_LATIN) + (r() > 0.6 ? ` ${Math.floor(r() * 3) + 2}` : "");
      else if (lang === "xx") t = p < 0.5 ? pick(XX) + (r() > 0.55 ? ` ${Math.floor(r() * 4) + 2}` : "") : `${pick(EN_SOLO)} ${pick(["Express", "Nights", "Diaries", "Blues", "Story", "Affair"])}`;
      else t = p < 0.4 ? `The ${pick(EN_ADJ)} ${pick(EN_NOUN)}` : p < 0.7 ? pick(EN_SOLO) + (r() > 0.6 ? ` ${Math.floor(r() * 3) + 2}` : "") : `${pick(EN_NOUN)} of the ${pick(EN_ADJ)}`;
      if (!used.has(t)) break;
    }
    // Providers list the same title in several buckets anyway; duplicates are realistic.
    used.add(t);
    return t;
  };

  const makeCats = (seeds: CatSeed[], base: number): VodCategory[] => seeds.map((s, i) => ({ id: base + i, name: s[0], count: 0 }));
  const movieCats = makeCats(MOVIE_CATS, 100);
  const seriesCats = makeCats(SERIES_CATS, 500);

  // ---- Movies
  const movies: MovieRec[] = [];
  let mid = 10001;
  const addMovie = (catIdx: number, o: Partial<MovieRec> = {}): MovieRec => {
    const seed = MOVIE_CATS[catIdx]!;
    const cat = movieCats[catIdx]!;
    const lang = seed[2];
    const title = o.title ?? titleFor(lang);
    const s = hash(title) % 100000;
    const g1 = seed[3] ?? pick(GENRES);
    const g2 = pick(GENRES);
    const hasMeta = r() > 0.25;
    const m: MovieRec = {
      id: mid++, kind: "movie", title, year: 1958 + Math.floor(Math.pow(r(), 0.45) * 69),
      poster_url: r() > 0.07 ? posterArt(title, s) : null,
      rating: hasMeta && r() > 0.15 ? Math.round((4.6 + r() * 4.2) * 10) / 10 : null,
      tmdb_rating: mockTmdbRating(hasMeta, s),
      genres: g1 === g2 ? [g1] : [g1, g2],
      tmdb_id: hasMeta ? 900000 + mid : null,
      category_id: cat.id,
      progress: null, played: false,
      overview: hasMeta || r() > 0.5 ? (lang === "ar" && r() > 0.3 ? pick(AR_OVERVIEW) : pick(EN_OVERVIEW)) : null,
      backdrop_url: r() > 0.2 ? backdropArt(s) : null,
      runtime_s: r() > 0.1 ? (78 + Math.floor(r() * 75)) * 60 : null,
      director: hasMeta ? `${pick(["Marwan", "Yousry", "Hala", "Sherif", "Ines", "Tomás", "Nadia", "Kofi"])} ${pick(["Hamed", "Nasrallah", "Lotfy", "Arafa", "Moreau", "Okafor", "Haddad"])}` : null,
      cast: hasMeta ? castFor(s, 6 + Math.floor(r() * 6)) : r() > 0.5 ? castFor(s, 3).map((c): CastMember => ({ name: c.name, character: null, photo_url: null, person_tmdb_id: null })) : [],
      trailer_youtube_id: hasMeta && r() > 0.5 ? "aqz-KE-bpKQ" : null,
      container: pick(["mkv", "mp4", "mp4", "avi", "ts"]),
      added_at: NOW_S - Math.floor(Math.pow(r(), 1.8) * 420 * 86400),
      ...o,
    };
    if (m.year && m.year > 2026) m.year = 2026;
    cat.count++;
    movies.push(m);
    return m;
  };
  const totalW = MOVIE_CATS.reduce((a, c) => a + c[1], 0);
  const N_MOVIES = 2600;
  MOVIE_CATS.forEach((c, i) => {
    const n = Math.max(3, Math.round((c[1] / totalW) * N_MOVIES));
    for (let k = 0; k < n; k++) addMovie(i);
  });
  // The same films the library has (badge: In library) — spread over a few buckets.
  libFilms.forEach((rec, i) => {
    const m = addMovie([17, 18, 35, 19][i % 4]!, {
      title: rec.summary.title, year: rec.summary.year, tmdb_id: rec.tmdb_id, library_item_id: rec.summary.id,
      poster_url: rec.summary.poster_url, backdrop_url: rec.summary.backdrop_url, overview: rec.overview,
      rating: rec.rating ?? null, genres: rec.genres, runtime_s: rec.runtime_s ?? null, cast: rec.cast,
      added_at: NOW_S - (i + 1) * 86400 * 2,
    });
    used.add(m.title);
  });
  DISCOVER_MOVIES.forEach(([t, tmdb, year], i) => {
    addMovie([17, 35, 18, 36, 19, 20][i]!, {
      title: t, tmdb_id: tmdb, year, rating: 7.1, tmdb_rating: 8.3, poster_url: posterArt(t, hash(t) % 100000), added_at: NOW_S - (i + 3) * 3600 * 7,
    });
  });
  // Someone else is on the provider whenever this one is opened (mock 429, other user).
  addMovie(17, { title: "Signal Lost", year: 2025, rating: 6.4, added_at: NOW_S - 3600 });
  // Some watched / in progress.
  [3, 14, 40, 77, 120].forEach((i, k) => {
    const m = movies[i];
    if (m) m.progress = [0.32, 0.61, 0.12, 0.84, 0.45][k]!;
  });
  [5, 22, 61].forEach((i) => {
    const m = movies[i];
    if (m) m.played = true;
  });

  // ---- Series
  const series: SeriesRec[] = [];
  let sid = 20001;
  let eid = 300001;
  const addSeries = (catIdx: number, o: Partial<VodSeries> = {}): VodSeries => {
    const seed = SERIES_CATS[catIdx]!;
    const cat = seriesCats[catIdx]!;
    const lang = seed[2];
    const ramadan = /Ramadan/.test(seed[0]);
    const title = o.title ?? titleFor(lang);
    const s = hash(title) % 100000;
    const hasMeta = r() > 0.3;
    const nSeasons = ramadan ? 1 : 1 + Math.floor(Math.pow(r(), 2) * 5);
    const seasons: VodSeason[] = [];
    const stills = r() > 0.35;
    for (let sn = 1; sn <= nSeasons; sn++) {
      const nEp = ramadan ? 30 : lang === "ar" ? 15 + Math.floor(r() * 16) : 6 + Math.floor(r() * 8);
      const eps: VodEpisode[] = [];
      for (let e = 1; e <= nEp; e++) {
        const generic = lang === "ar" || r() > 0.55;
        eps.push({
          id: eid++, episode_no: e,
          title: generic ? (lang === "ar" ? `الحلقة ${e}` : `Episode ${e}`) : `${pick(EN_ADJ)} ${pick(EN_NOUN)}`,
          overview: hasMeta && r() > 0.3 ? (lang === "ar" ? pick(AR_OVERVIEW) : pick(EN_OVERVIEW)) : null,
          still_url: stills ? backdropArt(s + sn * 100 + e) : null,
          runtime_s: (lang === "ar" ? 38 + Math.floor(r() * 12) : 42 + Math.floor(r() * 20)) * 60,
          progress: null, played: false,
        });
      }
      seasons.push({ season_no: sn, name: lang === "ar" ? `الموسم ${sn}` : `Season ${sn}`, poster_url: null, episodes: eps });
    }
    const sr: VodSeries = {
      id: sid++, kind: "series", title, year: 1995 + Math.floor(Math.pow(r(), 0.4) * 32),
      poster_url: r() > 0.06 ? posterArt(title, s) : null,
      rating: hasMeta && r() > 0.2 ? Math.round((5 + r() * 4) * 10) / 10 : null,
      tmdb_rating: mockTmdbRating(hasMeta, s),
      genres: [seed[3] ?? pick(GENRES)],
      tmdb_id: hasMeta ? 950000 + sid : null,
      category_id: cat.id,
      progress: null, played: false,
      overview: hasMeta ? (lang === "ar" ? pick(AR_OVERVIEW) : pick(EN_OVERVIEW)) : null,
      backdrop_url: r() > 0.2 ? backdropArt(s) : null,
      cast: hasMeta ? castFor(s, 8) : [],
      trailer_youtube_id: null,
      seasons,
      ...o,
    };
    if (sr.year && sr.year > 2026) sr.year = 2026;
    cat.count++;
    series.push(sr);
    return sr;
  };
  const totalS = SERIES_CATS.reduce((a, c) => a + c[1], 0);
  SERIES_CATS.forEach((c, i) => {
    const n = Math.max(3, Math.round((c[1] / totalS) * 520));
    for (let k = 0; k < n; k++) addSeries(i);
  });
  libShows.forEach((rec, i) => {
    addSeries([15, 16][i]!, { title: rec.summary.title, year: rec.summary.year, tmdb_id: rec.tmdb_id, library_item_id: rec.summary.id, poster_url: rec.summary.poster_url, backdrop_url: rec.summary.backdrop_url, overview: rec.overview, cast: rec.cast });
  });
  DISCOVER_SHOWS.forEach(([t, tmdb, year], i) => {
    addSeries([15, 16, 20][i]!, { title: t, tmdb_id: tmdb, year, rating: 6.8, tmdb_rating: 8.1, poster_url: posterArt(t, hash(t) % 100000) });
  });
  // In progress: second season, a few episodes in.
  [0, 7, 42].forEach((i, k) => {
    const s = series[i];
    if (!s) return;
    const season = s.seasons[Math.min(s.seasons.length - 1, k === 0 ? 1 : 0)]!;
    const upto = Math.min(season.episodes.length - 1, 3 + k * 2);
    season.episodes.forEach((e, n) => {
      if (n < upto) e.played = true;
      if (n === upto) e.progress = 0.4;
    });
    // Earlier seasons fully watched.
    s.seasons.forEach((ss) => ss.season_no < season.season_no && ss.episodes.forEach((e) => (e.played = true)));
    s.progress = 0.4;
  });

  // #137: the same title listed several times (qualities, languages, cuts). Added last so the
  // seeded catalog above stays the same.
  const versions = <T extends VodCard & VersionInfo>(list: T[], title: string, own: [string, VersionInfo["tags"]], extra: [string, VersionInfo["tags"], () => T][]) => {
    const base = list.find((x) => x.title === title);
    if (!base) return;
    Object.assign(base, { group: title, rank: 0, name_raw: own[0], tags: own[1] });
    extra.forEach(([name, tags, make], i) => Object.assign(make(), { group: title, rank: i + 1, name_raw: name, tags }));
  };
  const twin = (m: MovieRec, catIdx: number, container: string) => () =>
    addMovie(catIdx, { title: m.title, year: m.year, tmdb_id: m.tmdb_id, rating: m.rating, tmdb_rating: m.tmdb_rating, poster_url: m.poster_url, backdrop_url: m.backdrop_url, overview: m.overview, runtime_s: m.runtime_s, container, cast: m.cast });
  const tide = movies.find((x) => x.title === "Tidewater")!;
  versions(movies, "Tidewater", ["EN - Tidewater (2014) 4K", { quality: "4K", language: "English" }], [
    ["AR | Tidewater (2014) FHD", { quality: "1080p", language: "Arabic" }, twin(tide, 0, "mkv")],
    ["MULTI | Tidewater [HEVC]", { language: "Multi-audio", codec: "HEVC" }, twin(tide, 1, "mkv")],
  ]);
  const half = movies.find((x) => x.title === "Halflight")!;
  versions(movies, "Halflight", ["Halflight (2021) Director's Cut FHD", { cut: "Director’s cut", quality: "1080p" }], [
    ["Halflight (2021) [Theatrical] HD", { cut: "Theatrical cut", quality: "HD" }, twin(half, 1, "mp4")],
  ]);
  const keepers = series.find((x) => x.title === "Lighthouse Keepers")!;
  versions(series, "Lighthouse Keepers", ["EN - Lighthouse Keepers (2017)", { language: "English" }], [
    ["FR - Lighthouse Keepers (2017)", { language: "French" }, () => addSeries(1, { title: keepers.title, tmdb_id: keepers.tmdb_id, year: keepers.year, rating: keepers.rating, tmdb_rating: keepers.tmdb_rating, poster_url: keepers.poster_url })],
  ]);

  // #420: IPTV copies of titles with a request in mock Discover (Add to library's states): a film
  // whose search failed and a series being downloaded. Added last, like the versions above.
  addMovie(17, { title: "Granite", tmdb_id: 700021, year: 2011, rating: 6.9, tmdb_rating: 7.4, poster_url: posterArt("Granite", hash("Granite") % 100000), added_at: NOW_S - 3600 * 5 });
  addSeries(15, { title: "Static Bloom", tmdb_id: 800001, year: 2023, rating: 7.2, tmdb_rating: 7.9, poster_url: posterArt("Static Bloom", hash("Static Bloom") % 100000) });

  // #424: a daily series with one 60-episode season, in progress, so the TV title card's episode list
  // is long enough to be windowed. Added last, like the versions above.
  const daily = addSeries(20, { title: "Harbourside Daily", year: 2025, tmdb_id: null, overview: pick(EN_OVERVIEW) });
  const dailyEps: VodEpisode[] = [];
  for (let e = 1; e <= 60; e++) {
    dailyEps.push({
      id: eid++, episode_no: e, title: `Episode ${e}`, overview: e % 3 ? pick(EN_OVERVIEW) : null,
      still_url: backdropArt(4240 + e), runtime_s: 24 * 60, progress: e === 38 ? 0.4 : null, played: e < 38,
    });
  }
  daily.seasons = [{ season_no: 1, name: "Season 1", poster_url: null, episodes: dailyEps }];
  daily.progress = 0.4;

  // #444: every kind of episode picture. "The Ninefold Tide" is matched to TMDB: TMDB's names, texts
  // and stills (1, 2, 5), the provider's still where TMDB has none (3), the series' wide picture where
  // nobody has one (4, 6). Its second listing has no wide picture either: the plain tile. Episode 2 has
  // a long name and text, to check the rows clamp. Added last, like the versions above.
  const tideArt = backdropArt(44400);
  const ninefold = addSeries(15, { title: "The Ninefold Tide", year: 2024, tmdb_id: 990444, overview: pick(EN_OVERVIEW), backdrop_url: tideArt });
  const tideEp = (no: number, title: string, still: string | null, overview: string | null, o: Partial<VodEpisode> = {}): VodEpisode => ({
    id: eid++, episode_no: no, title, overview, still_url: still, runtime_s: (52 + no) * 60, progress: null, played: false, ...o,
  });
  ninefold.seasons = [{
    season_no: 1, name: "Season 1", poster_url: null, episodes: [
      tideEp(1, "Anchorage", backdropArt(44401), "A pilot ship runs aground on the outer reef, and the harbour has three days to decide what to do with its crew.", { played: true }),
      tideEp(2, "The Harbour Master's Very Long Night Before the Storm Finally Breaks Over the Bay", backdropArt(44402),
        "While the tide turns against the town, the harbour master keeps a ledger of every promise made that night: who owes whom, who lied, and who will still be standing when the water goes down. Nobody sleeps, the bells ring until dawn, and by morning the town is no longer sure who governs it.",
        { progress: 0.4 }),
      tideEp(3, "Episode 3", backdropArt(44403), "The provider's own still and text: TMDB has no picture for this one."),
      tideEp(4, "Episode 4", null, null),
      tideEp(5, "Lowwater", null, "TMDB knows the name and the text but has no still yet: the series' picture fills the box."),
      tideEp(6, "Episode 6", null, null),
    ],
  }];
  const tideArchive = addSeries(15, { title: "The Ninefold Tide (Archive)", year: 2024, tmdb_id: null, overview: null, backdrop_url: null });
  tideArchive.seasons = [{
    season_no: 1, name: "Season 1", poster_url: null,
    episodes: [1, 2, 3].map((n) => tideEp(n, `Episode ${n}`, null, null)),
  }];

  const movieById = new Map(movies.map((m) => [String(m.id), m]));
  const seriesById = new Map(series.map((s) => [String(s.id), s]));
  const episodeById = new Map<string, { series: VodSeries; season: VodSeason; ep: VodEpisode }>();
  series.forEach((s) => s.seasons.forEach((season) => season.episodes.forEach((ep) => episodeById.set(String(ep.id), { series: s, season, ep }))));
  return { movieCats, seriesCats, movies, series, movieById, seriesById, episodeById };
}

// ---------------------------------------------------------------------------

const shownScore = (x: VodCard) => x.tmdb_rating ?? x.rating ?? 0;
const card = (x: VodCard): VodCard => ({
  id: x.id, kind: x.kind, title: x.title, year: x.year, poster_url: x.poster_url, rating: x.rating, tmdb_rating: x.tmdb_rating, genres: x.genres,
  tmdb_id: x.tmdb_id, category_id: x.category_id, library_item_id: x.library_item_id, progress: x.progress, played: x.played,
});
const titleKey = (s: string) => s.replace(/^(the|a|an)\s+/i, "").toLowerCase();

function sortCards<T extends VodCard & { added_at?: number | null }>(list: T[], sort: VodQuery["sort"] = "added"): T[] {
  const out = list.slice();
  const byTitle = (a: T, b: T) => (titleKey(a.title) < titleKey(b.title) ? -1 : 1);
  switch (sort) {
    // Like the server: the score the card shows (TMDB when cached, else the provider's).
    case "rating": return out.sort((a, b) => shownScore(b) - shownScore(a) || byTitle(a, b));
    case "year": return out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || byTitle(a, b));
    case "title": return out.sort(byTitle);
    default: return out.sort((a, b) => (b.added_at ?? 0) - (a.added_at ?? 0) || Number(b.id) - Number(a.id));
  }
}

let singleton: VodDb | undefined;
export function vodDb(): VodDb {
  return singleton ?? (singleton = build());
}

/** Unified search hook for the main mock (`/search/all` → `vod`). */
export function searchVod(q: string, limit = 30): VodCard[] {
  const n = fold(q.trim());
  if (!n) return [];
  const db = vodDb();
  const hits = ([...db.movies, ...db.series] as (VodCard & VersionInfo)[]).filter((x) => !isExtraVersion(x) && fold(x.title).indexOf(n) >= 0);
  hits.sort((a, b) => Number(fold(b.title).indexOf(n) === 0) - Number(fold(a.title).indexOf(n) === 0));
  return hits.slice(0, limit).map(card);
}

/** Discover cards: the IPTV twin of a TMDB title, if the provider carries it. */
export function vodIdsFor(tmdbId: number): { vod_movie_id?: number; vod_series_id?: number } {
  const db = vodDb();
  const m = db.movies.find((x) => x.tmdb_id === tmdbId && !x.library_item_id);
  if (m) return { vod_movie_id: m.id };
  const s = db.series.find((x) => x.tmdb_id === tmdbId && !x.library_item_id);
  return s ? { vod_series_id: s.id } : {};
}

/** Another household member is on the provider's single connection until an admin takes over. */
let holder: VodHolder | null = { user_id: 2, username: "maya", session_id: "live-mock-1", kind: "live", title: "MBC Drama HD", device: "Living room TV" };
const sessions = new Set<string>();

export function mockVod(): VodApi {
  const db = vodDb();
  // One card per title (#137): extra versions only show on the title page.
  const pool = (t: VodKind): (VodCard & { added_at?: number | null })[] => (t === "movie" ? db.movies : db.series).filter((x) => !isExtraVersion(x));
  const chosen = new Map<string, VodId>();
  const versionsOf = (kind: VodKind, x: VersionInfo & { id: VodId }) => {
    if (!x.group) return {};
    const cats = kind === "movie" ? db.movieCats : db.seriesCats;
    const all: (VodCard & VersionInfo & { container?: string | null; runtime_s?: number | null })[] = kind === "movie" ? db.movies : db.series;
    const list = all.filter((o) => o.group === x.group).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    return {
      versions: list.map((o): VodVersion => ({
        id: o.id, name: o.name_raw ?? o.title, ...o.tags, container: o.container ?? null, runtime_s: o.runtime_s ?? null,
        category: cats.find((c) => c.id === o.category_id)?.name ?? null,
      })),
      preferred_version_id: chosen.get(`${kind}:${x.group}`) ?? null,
    };
  };

  return {
    async continuation(type) {
      await latency();
      const movies = type === "series" ? [] : db.movies.filter((m) => m.progress || m.played).map((m) => ({
        card: card(m),
        play_id: m.id,
        position_s: m.played ? 0 : (m.progress ?? 0) * (m.runtime_s ?? 0),
      }));
      const episodes = type === "movie" ? [] : db.series.flatMap((s) => {
        const rows = s.seasons.flatMap((season) => season.episodes.map((ep) => ({
          card: { ...card(s), played: ep.played, progress: ep.progress },
          play_id: ep.id,
          season_no: season.season_no,
          episode_no: ep.episode_no,
          position_s: ep.played ? 0 : (ep.progress ?? 0) * (ep.runtime_s ?? 0),
        })));
        // One entry per series, as on the server: the episode in progress, else the one after
        // the last finished episode, else (all done) the last finished one.
        const active = rows.find((e) => !e.card.played && e.position_s > 0);
        const finished = rows.filter((e) => e.card.played);
        const last = finished[finished.length - 1];
        const next = active ?? (last ? rows[rows.indexOf(last) + 1] : undefined);
        const entry = next ?? last;
        return entry ? [entry] : [];
      });
      const entries = [...movies, ...episodes];
      return {
        continue_watching: entries.filter((e) => !e.card.played).slice(0, 20),
        recently_watched: entries.filter((e) => e.card.played).slice(0, 20),
        // Watched on a provider that was replaced; the current one doesn't list it.
        unavailable: type === "series" ? [] : [{ kind: "movie" as const, title: "The Old Provider Cut", year: 2018, played: false, last_played_at: NOW_S - 86_400 * 40 }],
      };
    },
    async categories(type) {
      await latency();
      return (type === "movie" ? db.movieCats : db.seriesCats).map((c) => ({ ...c }));
    },
    async genres(type) {
      return [...new Set(pool(type).flatMap((item) => item.genres ?? []))].sort();
    },
    async list(type, q) {
      await latency();
      const n = q.q ? fold(q.q.trim()) : "";
      let all = pool(type).filter(
        (x) =>
          (q.category == null || String(x.category_id) === String(q.category)) &&
          (!n || fold(x.title).indexOf(n) >= 0) &&
          (!q.genre || (x.genres ?? []).indexOf(q.genre) >= 0),
      );
      all = sortCards(all, q.sort);
      const start = q.cursor ? parseInt(atob(q.cursor), 10) || 0 : 0;
      const limit = q.limit ?? 60;
      return { items: all.slice(start, start + limit).map(card), next_cursor: start + limit < all.length ? btoa(String(start + limit)) : null };
    },
    async movie(id) {
      await latency();
      const m = db.movieById.get(String(id));
      if (!m) throw new ApiError(404, "Not on your IPTV provider anymore");
      return { ...m, cast: m.cast.slice(), ...versionsOf("movie", m) };
    },
    async series(id) {
      await latency();
      const s = db.seriesById.get(String(id));
      if (!s) throw new ApiError(404, "Not on your IPTV provider anymore");
      return { ...(JSON.parse(JSON.stringify(s)) as VodSeries), ...versionsOf("series", s) };
    },
    async lanes(type) {
      await latency();
      const all = pool(type);
      const noun = type === "movie" ? "films" : "series";
      const out: VodLane[] = [];
      out.push({ key: "new", kind: "new", title: "Recently added", subtitle: "Fresh from your provider", items: sortCards(all, "added").slice(0, 24).map(card), see_all: { query: "sort=added" } });
      out.push({ key: "top", kind: "top_rated", title: "Top rated", items: sortCards(all.filter((x) => shownScore(x) > 0), "rating").slice(0, 24).map(card), see_all: { query: "sort=rating" } });
      const cats = type === "movie" ? db.movieCats : db.seriesCats;
      const featured = type === "movie" ? [0, 17, 35, 1, 55, 40, 70, 9] : [0, 2, 11, 15, 14, 3];
      featured.forEach((i) => {
        const c = cats[i];
        if (!c) return;
        const items = sortCards(all.filter((x) => x.category_id === c.id), "added").slice(0, 24);
        if (items.length >= 3) out.push({ key: `cat:${c.id}`, kind: "category", title: c.name, subtitle: `${c.count} ${noun}`, items: items.map(card), see_all: { query: `category=${c.id}` } });
      });
      return out;
    },
    async setPlayed(what, id, played) {
      await latency();
      const mark = (x: { played?: boolean | null; progress?: number | null }) => {
        x.played = played;
        x.progress = null;
      };
      if (what === "movies") {
        const m = db.movieById.get(String(id));
        if (!m) throw new ApiError(404, "Not on your IPTV provider anymore");
        mark(m);
      } else if (what === "episodes") {
        const e = db.episodeById.get(String(id));
        if (!e) throw new ApiError(404, "This episode isn't on your IPTV provider anymore");
        mark(e.ep);
      } else {
        const s = db.seriesById.get(String(id));
        if (!s) throw new ApiError(404, "Not on your IPTV provider anymore");
        s.seasons.forEach((ss) => ss.episodes.forEach(mark));
      }
    },
    async play(body) {
      await sleep(380 + Math.random() * 300);
      let title = "";
      if (body.kind === "movie") {
        const m = db.movieById.get(String(body.id));
        if (!m) throw new ApiError(404, "Not on your IPTV provider anymore");
        title = m.title;
        if (m.group) chosen.set(`movie:${m.group}`, m.id);
        if (m.title === "Signal Lost") {
          // What a non-admin sees: no names, just "in use".
          throw new ApiError(429, "All 1 connection(s) of this provider are in use by other viewers right now. Try again in a moment.", 120);
        }
      } else {
        const e = db.episodeById.get(String(body.id));
        if (!e) throw new ApiError(404, "This episode isn't on your IPTV provider anymore");
        title = `${e.series.title} · S${e.season.season_no} E${e.ep.episode_no}`;
        const sr = e.series as SeriesRec;
        if (sr.group) chosen.set(`series:${sr.group}`, sr.id);
      }
      if (holder && body.takeover) holder = null;
      if (holder) {
        const h = holder;
        throw new ApiError(409, "All 1 connection(s) of this provider are in use by other users. Retry with takeover=true to stop their stream.", undefined, {
          error: "in use",
          takeover: true,
          holders: [{ user_id: h.user_id, username: h.username, session_id: h.session_id, channel_id: 13, channel_name: h.title, since: NOW_S - 1500 }],
        });
      }
      const sid = `vod-${Math.random().toString(36).slice(2, 10)}`;
      sessions.add(sid);
      const arabic = /[\u0600-\u06ff]/.test(title);
      const decision: DecideResponse["decision"] = {
        mode: "remux",
        reasons: ["IPTV source: container repackaged for this device"],
        audio_index: body.audio_index ?? 1,
        subtitle_index: body.subtitle_index ?? null,
        video: { type: "copy" },
        audio: { type: "copy" },
        subtitle: body.subtitle_index === 3 ? { type: "sidecar", format: "vtt" } : { type: "none" },
      };
      // Provider files are typically 1080p H.264 at ~4.5 Mbps.
      const quality = mockQuality({ width: 1920, height: 1080, hdr: "none", kbps: 4500 }, body, decision);
      return {
        session_id: sid,
        ...quality,
        url: SAMPLE_VIDEO,
        audio: [
          { index: 1, codec: "aac", channels: 2, language: arabic ? "ara" : "eng", title: null, default: true },
          ...(arabic ? [] : [{ index: 2, codec: "ac3", channels: 6, language: "fre", title: "Français", default: false }]),
        ],
        subtitles: arabic ? [] : [{ index: 3, stream_id: 1, language: "ara", title: null, forced: false, external: false, url: "/mock-media/subs.vtt?lang=ara" }],
        selected: {
          audio_index: decision.audio_index,
          subtitle_index: decision.subtitle_index,
          reason: "IPTV playback",
        },
        variants: [],
      };
    },
    async stopHolder(h) {
      await sleep(300);
      if (holder && h.session_id === holder.session_id) holder = null;
    },
  };
}
