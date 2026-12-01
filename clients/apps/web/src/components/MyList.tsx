import { createResource, createSignal, For, Show, type JSX } from "solid-js";
import { Icon, PosterCard, Row, type ItemSummary } from "@reel/ui";
import { myList, myListVersion, type MyListEntry, type MyListRef } from "../api/mylist";
import type { VodKind } from "../api/vod";
import type { DiscoverCard } from "../api";
import { itemHref } from "../lib/links";
import { href } from "../lib/mode";
import { toast } from "../lib/toast";
import { RoundAction } from "./TitleSheet";
import { VodCard } from "./vod/VodCard";
import { useDiscoverSheet } from "./Discover";

/** Add/remove a title. `round` matches the library page's secondary actions; `btn` the IPTV pages'. */
export function MyListButton(props: { item: MyListRef; variant?: "btn" | "round" }): JSX.Element {
  const [status, { mutate }] = createResource(
    () => ({ ref: props.item, v: myListVersion() }),
    ({ ref }) => myList.status(ref).then((s) => s.in_list).catch(() => undefined),
  );
  const [busy, setBusy] = createSignal(false);
  const inList = () => status() === true;
  const toggle = async () => {
    if (busy() || status() === undefined) return;
    setBusy(true);
    const was = inList();
    try {
      if (was) await myList.remove(props.item);
      else await myList.add(props.item);
      mutate(!was);
      toast(was ? "Removed from My List" : "Added to My List", "success", 2400);
    } catch {
      toast("Couldn’t update My List", "error");
    } finally {
      setBusy(false);
    }
  };
  const label = () => (inList() ? "In My List" : "My List");
  return (
    <Show when={status() !== undefined || status.loading}>
      <Show
        when={props.variant === "round"}
        fallback={
          <button type="button" class="btn" aria-pressed={inList()} aria-disabled={busy() || status.loading ? "true" : undefined} onClick={() => void toggle()}>
            <Icon name={inList() ? "check" : "plus"} /> <span>{label()}</span>
          </button>
        }
      >
        <RoundAction icon={<Icon name={inList() ? "check" : "plus"} />} label={label()} pressed={inList()} disabled={busy() || status.loading} onClick={() => void toggle()} />
      </Show>
    </Show>
  );
}

const stub = (e: MyListEntry): ItemSummary => ({
  id: -e.id,
  kind: e.type === "movie" ? "movie" : "show",
  title: e.title,
  year: e.year ?? undefined,
  poster_url: e.poster_url ?? undefined,
  played: false,
  added_at: e.added_at,
});

/** A My List entry → the discover card its sheet opens (a title no source has, but TMDB knows). */
export const discoverCardFor = (e: MyListEntry): DiscoverCard => ({
  tmdb_id: e.tmdb_id!,
  media_type: e.type === "movie" ? "movie" : "tv",
  title: e.title,
  year: e.year ?? null,
  poster_url: e.poster_url ?? null,
  status: "none",
});

/**
 * One My List entry as a card: the library copy, else the IPTV copy (`iptv` prefers IPTV), else a
 * requestable TMDB title (`onDiscover` opens its sheet), else a search link for a title no source has.
 */
export function MyListCard(props: {
  entry: MyListEntry;
  iptv?: boolean;
  badge?: boolean;
  onDiscover: (card: DiscoverCard) => void;
}): JSX.Element {
  const e = () => props.entry;
  return (
    <Show
      when={!e().library || props.iptv ? e().vod : undefined}
      fallback={
        <Show
          when={e().library}
          fallback={
            <PosterCard
              item={stub(e())}
              href={e().tmdb_id ? "#" : href(`/search?q=${encodeURIComponent(e().title)}`)}
              subtitle={e().tmdb_id ? "Not in your library · Request" : "Not on your sources"}
              onClick={(ev) => {
                if (!e().tmdb_id) return;
                ev.preventDefault();
                props.onDiscover(discoverCardFor(e()));
              }}
            />
          }
        >
          {(lib) => <PosterCard item={lib()} href={itemHref(lib())} />}
        </Show>
      }
    >
      {(card) => (
        <VodCard
          card={card()}
          badge={props.badge ?? false}
          subtitle={e().new_episodes ? "New episodes" : undefined}
          focusId={`mylist:${e().id}`}
        />
      )}
    </Show>
  );
}

/**
 * "My List". `iptv`: only titles the IPTV catalog has (the IPTV browsers). Otherwise every
 * entry, picking the library over IPTV, then a requestable TMDB title, then a search link for
 * a title no source has any more.
 */
export function MyListRow(props: { type?: VodKind; iptv?: boolean; badge?: boolean }): JSX.Element {
  const [entries] = createResource(
    () => ({ type: props.type, v: myListVersion() }),
    ({ type }) => myList.list(type).catch(() => [] as MyListEntry[]),
  );
  const shown = () => (entries() ?? []).filter((e) => !props.iptv || e.vod);
  const sheet = useDiscoverSheet();
  return (
    <Show when={shown().length}>
      <Row title="My List">
        <For each={shown()}>
          {(e) => <MyListCard entry={e} iptv={props.iptv} badge={props.badge} onDiscover={sheet.open} />}
        </For>
      </Row>
      {sheet.view()}
    </Show>
  );
}
