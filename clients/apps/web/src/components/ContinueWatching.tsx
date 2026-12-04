import { For, Show, type JSX } from "solid-js";
import { Row, PosterCard, type ItemSummary } from "@reel/ui";
import type { VodCard as Card, VodContinuation, VodContinueEntry, VodUnavailableEntry } from "../api/vod";

import { href } from "../lib/mode";
import { continueHref, continueSubtitle, continueTile, episodeTag } from "../lib/continue";
import { cardPreview } from "../lib/preview";
import { VodCard } from "./vod/VodCard";
import { vodHref } from "./vod/links";

export function LibraryContinue(props: { items?: ItemSummary[] }): JSX.Element {
  return (
    <Show when={props.items?.length}>
      <Row title="Continue watching" variant="landscape">
        <For each={props.items}>
          {(item) => {
            // The title page (#456); its Resume button and the hover card's Play resume.
            const target = continueHref(item);
            return (
              <PosterCard
                item={continueTile(item)}
                href={target}
                variant="landscape"
                subtitle={continueSubtitle(item)}
                preview={cardPreview(target)}
              />
            );
          }}
        </For>
      </Row>
    </Show>
  );
}

/** A title only an old source had: a card that says so and searches for it everywhere. */
function Unavailable(props: { entry: VodUnavailableEntry; index: number }): JSX.Element {
  const e = () => props.entry;
  // Not a catalog row: the string id never reaches the API (the card links to search).
  const card = (): Card => ({ id: `gone-${props.index}`, kind: e().kind, title: e().title, year: e().year, played: e().played }) as unknown as Card;
  return (
    <VodCard
      card={card()}
      badge={false}
      subtitle={`${e().kind === "series" && e().season_no != null ? episodeTag(e()) + " · " : ""}Not on your IPTV source now`}
      focusId={`vod-gone:${props.index}`}
      href={href(`/search?q=${encodeURIComponent(e().title)}`)}
    />
  );
}

/** An IPTV title in progress (or its next episode): opens its page, where Resume is focused (#456). */
export function VodContinueCard(props: { entry: VodContinueEntry; badge: boolean; focusPrefix: string }): JSX.Element {
  const entry = props.entry;
  const episode = entry.card.kind === "series";
  const label = episode ? episodeTag(entry) : undefined;
  const sub = episode && !entry.card.played && !entry.position_s ? `Next up · ${label}` : label;
  return (
    <VodCard
      card={entry.card}
      badge={props.badge}
      subtitle={sub}
      focusId={`vod-watch:${props.focusPrefix}:${entry.card.kind}:${entry.play_id}`}
      href={vodHref({ kind: episode ? "series" : "movie", id: entry.card.id })}
    />
  );
}

export function VodContinue(props: { data?: VodContinuation; home?: boolean }): JSX.Element {
  const gone = () => (props.home ? [] : props.data?.unavailable ?? []);
  return (
    <For each={[
      { title: props.home ? "Continue watching on IPTV" : "Continue watching", items: props.data?.continue_watching, gone: false },
      { title: "Recently watched", items: props.home ? undefined : props.data?.recently_watched, gone: true },
    ]}>
      {(row) => (
        <Show when={row.items?.length || (row.gone && gone().length)}>
          <Row title={row.title}>
            <For each={row.items}>
              {(entry) => <VodContinueCard entry={entry} badge={props.home ?? false} focusPrefix={row.title} />}
            </For>
            <Show when={row.gone}>
              <For each={gone()}>{(entry, i) => <Unavailable entry={entry} index={i()} />}</For>
            </Show>
          </Row>
        </Show>
      )}
    </For>
  );
}
