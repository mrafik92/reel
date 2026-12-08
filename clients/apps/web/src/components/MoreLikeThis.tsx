import { createResource, For, onCleanup, Show, type JSX } from "solid-js";
import { feedApi, type SimilarRef } from "../api/feed";
import { fromWireTitle } from "../lib/feedWire";
import type { FeedTitle } from "../lib/feed";
import { PosterArt, PosterMarks, ProgressEdge } from "./next/parts";
import { TcSection, TcStrip } from "./TitlePage";

/** While the server's TMDB lists load (`pending`), ask again this often, this many times. */
const RETRY_MS = 3000;
const RETRIES = 3;

/**
 * More like this (#397): the library and IPTV titles TMDB recommends for this title, as the Home rows'
 * posters, in a strip of the title page. Nothing shows until there are at least six (the server sends
 * none below that) or when the request fails. OK / a click opens the title; inside the pop-over that is
 * one level deeper, so Back returns here. `onOpen` lets a sheet close itself first (Discover).
 */
export function MoreLikeThis(props: { of: SimilarRef | null | undefined; onOpen?: () => void }): JSX.Element {
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const [data, { refetch }] = createResource(
    () => props.of ?? null,
    async (of): Promise<FeedTitle[]> => {
      clearTimeout(timer);
      const r = await feedApi.similar(of).catch(() => null);
      if (r?.pending && tries++ < RETRIES) timer = setTimeout(() => void refetch(), RETRY_MS);
      return (r?.items ?? []).map((t) => fromWireTitle(t));
    },
  );
  // Keep the row while a retry loads, so it never blinks.
  const items = () => (data.state === "ready" || data.state === "refreshing" ? data.latest ?? [] : []);
  return (
    <Show when={items().length}>
      <TcSection title="More like this" class="tcard__similar">
        <TcStrip label="More like this">
          <For each={items()}>{(t) => <SimilarCard title={t} onOpen={props.onOpen} />}</For>
        </TcStrip>
      </TcSection>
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
