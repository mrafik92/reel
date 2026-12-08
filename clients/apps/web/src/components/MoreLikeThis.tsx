import { createResource, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js";
import { Icon } from "@reel/ui";
import type { DiscoverCard } from "../api";
import { canAutoAdd } from "../lib/auth";
import { feedApi, type SimilarRef } from "../api/feed";
import { fromWireTitle } from "../lib/feedWire";
import type { FeedTitle } from "../lib/feed";
import { DiscoverTile, discoverNote, useDiscoverSheet } from "./Discover";
import { PosterArt, PosterMarks, ProgressEdge } from "./next/parts";
import { TcSection, TcStrip } from "./TitlePage";
import "../styles/next.css";

/** While the server's TMDB lists load (`pending`), ask again this often, this many times. */
const RETRY_MS = 3000;
const RETRIES = 3;

type Entry = { title: FeedTitle } | { discover: DiscoverCard };

/**
 * More like this (#397): what TMDB recommends for this title, in TMDB's order, in a strip of the title
 * page. Titles on Reel are the Home rows' posters: OK / a click opens the title (inside the pop-over one
 * level deeper, so Back returns here). Titles not on Reel yet (only for accounts that may request) are
 * Discover cards marked "+ Request" ("+ Add" when requests go straight through): OK opens the Discover
 * menu (Request / Add, More info), as on Discover. Nothing shows
 * until there are at least six (the server sends none below that) or when the request fails. `onOpen`
 * lets a sheet close itself before a title opens (Discover).
 */
export function MoreLikeThis(props: { of: SimilarRef | null | undefined; onOpen?: () => void }): JSX.Element {
  const sheet = useDiscoverSheet();
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const [data, { refetch }] = createResource(
    () => props.of ?? null,
    async (of): Promise<Entry[]> => {
      clearTimeout(timer);
      const r = await feedApi.similar(of).catch(() => null);
      if (r?.pending && tries++ < RETRIES) timer = setTimeout(() => void refetch(), RETRY_MS);
      const out: Entry[] = [];
      for (const it of r?.items ?? []) {
        if (it.title) out.push({ title: fromWireTitle(it.title) });
        else if (it.discover) out.push({ discover: it.discover });
      }
      return out;
    },
  );
  const items = () => data.latest ?? [];
  return (
    <Show when={items().length}>
      <TcSection title="More like this" class="tcard__similar">
        <TcStrip label="More like this">
          <For each={items()}>
            {(e) => (
              <Switch>
                <Match when={"title" in e && e.title}>{(t) => <SimilarCard title={t()} onOpen={props.onOpen} />}</Match>
                <Match when={"discover" in e && e.discover}>{(c) => <AskCard card={c()} onOpen={sheet.open} />}</Match>
              </Switch>
            )}
          </For>
        </TcStrip>
      </TcSection>
      {sheet.view()}
    </Show>
  );
}

function SimilarCard(props: { title: FeedTitle; onOpen?: () => void }): JSX.Element {
  const t = props.title;
  return (
    <a class="card card--poster card--feed tsim" href={t.href} data-fid={`sim:${t.key}`} aria-label={t.title} onClick={() => props.onOpen?.()}>
      <div class="card__frame">
        <PosterArt title={t} />
        <PosterMarks title={t} />
        <ProgressEdge title={t} />
      </div>
      <div class="card__caption">
        <span class="card__title" dir="auto">{t.title}</span>
      </div>
    </a>
  );
}

/**
 * A title not on Reel: the Discover card, marked while nothing is requested or downloading yet. Its sheet
 * returns focus to the card: on TV the card's menu hands focus back only after the sheet has opened.
 */
function AskCard(props: { card: DiscoverCard; onOpen: (c: DiscoverCard, from: HTMLElement | null) => void }): JSX.Element {
  let wrap!: HTMLDivElement;
  const fresh = () => props.card.status === "none" && !discoverNote(props.card);
  const poster = () => wrap.querySelector<HTMLElement>(".dcard button, .dcard a[href], .dcard [tabindex]");
  return (
    <div class="tsim-ask" ref={wrap}>
      <DiscoverTile card={props.card} onOpen={(c) => props.onOpen(c, poster())} />
      <Show when={fresh()}>
        <span class="fmark tsim-ask__mark" aria-hidden="true">
          <Icon name="plus" />
          {canAutoAdd() ? "Add" : "Request"}
        </span>
      </Show>
    </div>
  );
}
