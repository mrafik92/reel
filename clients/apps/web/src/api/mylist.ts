/**
 * My List (#139) — `/api/v1/my-list`: one list for library, IPTV and requestable titles.
 *
 * Entries are stored by title (TMDB id, else title + year), not by a library or provider id,
 * so the server resolves each one to wherever the title is now. HTTP by default, in-browser
 * fixtures with `?mock=1`.
 */
import { createSignal } from "solid-js";
import type { ItemSummary } from "@reel/ui";
import { MOCK } from "../lib/mode";
import { http } from "./http";
import type { VodCard, VodId, VodKind } from "./vod";

/** A title to add, remove or look up. */
export type MyListRef =
  | { item_id: number }
  | { type: VodKind; vod_id: VodId }
  | { type: VodKind; tmdb_id: number; title?: string; year?: number | null };

export interface MyListEntry {
  id: number;
  type: VodKind;
  title: string;
  year?: number | null;
  tmdb_id?: number | null;
  /** TMDB poster when no library or IPTV source has the title. */
  poster_url?: string | null;
  added_at: number;
  library?: ItemSummary | null;
  vod?: VodCard | null;
  new_episodes: boolean;
}

export interface MyListApi {
  list(type?: VodKind): Promise<MyListEntry[]>;
  add(ref: MyListRef): Promise<MyListEntry>;
  remove(ref: MyListRef): Promise<void>;
  status(ref: MyListRef): Promise<{ in_list: boolean }>;
}

const query = (ref: MyListRef) => ({ ...ref }) as Record<string, string | number | undefined>;

const httpMyList: MyListApi = {
  list: (type) => http.get("/my-list", { type }),
  add: (ref) => http.post("/my-list", ref),
  remove: (ref) => http.del("/my-list", { query: query(ref) }),
  status: (ref) => http.get("/my-list/status", query(ref)),
};

let impl: Promise<MyListApi> | undefined;
function backend(): Promise<MyListApi> {
  if (!impl) impl = MOCK ? import("./mock/mylist").then((m) => m.mockMyList()) : Promise.resolve(httpMyList);
  return impl;
}

/** Bumps on every add/remove so open rows and buttons refetch. */
const [version, setVersion] = createSignal(0);
export const myListVersion = version;

export const myList: MyListApi = {
  list: (type) => backend().then((a) => a.list(type)),
  status: (ref) => backend().then((a) => a.status(ref)),
  add: async (ref) => {
    const out = await (await backend()).add(ref);
    setVersion((v) => v + 1);
    return out;
  },
  remove: async (ref) => {
    await (await backend()).remove(ref);
    setVersion((v) => v + 1);
  },
};
