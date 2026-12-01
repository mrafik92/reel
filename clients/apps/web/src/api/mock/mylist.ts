/**
 * Mock My List (`?mock=1`): a few IPTV titles, a library movie and show, a requestable TMDB
 * title and one the current source no longer has. Matching follows the server: by TMDB id,
 * else folded title + year.
 */
import type { ItemSummary } from "@reel/ui";
import { api } from "../index";
import { vod, type VodCard, type VodKind } from "../vod";
import type { MyListApi, MyListEntry, MyListRef } from "../mylist";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const latency = () => sleep(80 + Math.random() * 120);
const NOW_S = Math.floor(Date.UTC(2026, 9, 30, 20, 0, 0) / 1000);
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

interface Stored {
  id: number;
  type: VodKind;
  title: string;
  year?: number | null;
  tmdb_id?: number | null;
  added_at: number;
  item_id?: number;
  vod_id?: number | string;
  new_episodes?: boolean;
}

interface Identity { type: VodKind; tmdb_id?: number | null; title: string; year?: number | null }

const same = (a: Identity, b: Identity) =>
  a.type === b.type &&
  (a.tmdb_id && b.tmdb_id
    ? a.tmdb_id === b.tmdb_id
    : !!fold(a.title) && fold(a.title) === fold(b.title) && (!a.year || !b.year || a.year === b.year));

// Kept in sessionStorage so the list survives page loads, as it would on a server.
const KEY = "reel.mock.mylist";
const load = (): Stored[] | undefined => {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Stored[]) : undefined;
  } catch {
    return undefined;
  }
};
const save = (all: Stored[]) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode: in-memory only */
  }
};

export function mockMyList(): MyListApi {
  let next = 1;
  let seeded: Promise<Stored[]> | undefined;

  const seed = (): Promise<Stored[]> =>
    (seeded ??= (async () => {
      const kept = load();
      if (kept) {
        next = Math.max(0, ...kept.map((s) => s.id)) + 1;
        return kept;
      }
      const home = await api.home();
      const movie = home.recently_added.find((i) => i.kind === "movie");
      const show = home.rows.flatMap((r) => r.items).find((i) => i.kind === "show");
      const out: Stored[] = [];
      const push = (s: Omit<Stored, "id" | "added_at">) => out.push({ ...s, id: next++, added_at: NOW_S - out.length * 86_400 });
      push({ type: "series", vod_id: 20002, title: "", new_episodes: true });
      push({ type: "movie", vod_id: 10003, title: "" });
      if (movie) push({ type: "movie", item_id: movie.id as number, title: movie.title, year: movie.year, tmdb_id: null });
      push({ type: "movie", vod_id: 10012, title: "" });
      if (show) push({ type: "series", item_id: show.id as number, title: show.title, year: show.year });
      push({ type: "movie", tmdb_id: 693134, title: "Dune: Part Two", year: 2024 });
      push({ type: "movie", title: "A film your old provider had", year: 2019 });
      // Fill in titles of IPTV entries from the mock catalogue.
      for (const s of out) {
        if (s.vod_id == null) continue;
        const c = s.type === "movie" ? await vod.movie(s.vod_id) : await vod.series(s.vod_id);
        Object.assign(s, { title: c.title, year: c.year, tmdb_id: c.tmdb_id });
      }
      save(out);
      return out;
    })());

  const resolve = async (ref: MyListRef): Promise<Identity & { item_id?: number; vod_id?: number | string }> => {
    if ("item_id" in ref) {
      const it = await api.item(ref.item_id);
      return { type: it.kind === "show" ? "series" : "movie", title: it.title, year: it.year, tmdb_id: null, item_id: ref.item_id };
    }
    if ("vod_id" in ref) {
      const c: VodCard = ref.type === "movie" ? await vod.movie(ref.vod_id) : await vod.series(ref.vod_id);
      return { type: ref.type, title: c.title, year: c.year, tmdb_id: c.tmdb_id, vod_id: ref.vod_id };
    }
    return { type: ref.type, title: ref.title ?? "", year: ref.year, tmdb_id: ref.tmdb_id };
  };

  const view = async (s: Stored): Promise<MyListEntry> => {
    let library: ItemSummary | undefined;
    let card: VodCard | undefined;
    if (s.item_id != null) {
      const it = await api.item(s.item_id);
      library = { ...it };
    }
    if (s.vod_id != null) card = s.type === "movie" ? await vod.movie(s.vod_id) : await vod.series(s.vod_id);
    return {
      id: s.id, type: s.type, title: s.title, year: s.year, tmdb_id: s.tmdb_id, added_at: s.added_at,
      library, vod: card, poster_url: null, new_episodes: !!s.new_episodes && !!card,
    };
  };

  return {
    async list(type) {
      await latency();
      const all = await seed();
      return Promise.all(all.filter((s) => !type || s.type === type).sort((a, b) => b.added_at - a.added_at).map(view));
    },
    async add(ref) {
      await latency();
      const all = await seed();
      const who = await resolve(ref);
      let s = all.find((x) => same(x, who));
      if (!s) {
        s = { id: next++, type: who.type, title: who.title, year: who.year, tmdb_id: who.tmdb_id, item_id: who.item_id, vod_id: who.vod_id, added_at: Math.floor(Date.now() / 1000) };
        all.push(s);
        save(all);
      }
      return view(s);
    },
    async remove(ref) {
      await latency();
      const all = await seed();
      const who = await resolve(ref);
      for (let i = all.length - 1; i >= 0; i--) if (same(all[i]!, who)) all.splice(i, 1);
      save(all);
    },
    async status(ref) {
      await latency();
      const who = await resolve(ref);
      return { in_list: (await seed()).some((x) => same(x, who)) };
    },
  };
}
