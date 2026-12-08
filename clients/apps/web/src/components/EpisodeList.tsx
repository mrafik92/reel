import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { formatRuntime, type ItemSummary } from "@reel/ui";
import { api, invalidateLibrary } from "../api";
import { playHref } from "../lib/links";
import { TV } from "../lib/mode";
import { EpisodeMark } from "./EpisodeMark";
import { EpisodeStill } from "./EpisodeStill";
import { episodeStill } from "../lib/episodeStill";
import { TcEpisodes } from "./TvTitleCard";

/** Children are summaries without an overview: fetch synopses as rows appear, a few at a time. */
const MAX_IN_FLIGHT = 4;
let inFlight = 0;
const waiting: Array<() => void> = [];

function next(): void {
  while (inFlight < MAX_IN_FLIGHT && waiting.length) waiting.shift()!();
}

function loadOverview(id: number, done: (text: string) => void, live: () => boolean): void {
  waiting.push(() => {
    if (!live()) return;
    inFlight++;
    api
      .item(id)
      .then((d) => live() && done(d.overview ?? ""), () => undefined)
      .then(() => {
        inFlight--;
        next();
      });
  });
  next();
}

/** The library title page's vertical episode list. On TV, the title card's list (#424). */
export function EpisodeList(props: {
  episodes: ItemSummary[];
  nextId?: number;
  /** The show's wide picture, for episodes without a still (#444). */
  series?: string | null;
  /** An episode was marked watched or unwatched (#460): Play's episode may have changed. */
  onMarked?: () => void;
}): JSX.Element {
  if (TV) {
    const eps = props.episodes;
    const ep = (i: number) => eps[i]!;
    return (
      <TcEpisodes
        count={eps.length}
        initial={Math.max(0, eps.findIndex((e) => e.id === props.nextId))}
        label="Episodes"
        row={(i) => <EpisodeRow ep={ep(i)} index={ep(i).episode_no ?? i + 1} next={ep(i).id === props.nextId} series={props.series} onMarked={props.onMarked} />}
      />
    );
  }
  return (
    <div class="eplist" data-nav-group role="list" aria-label="Episodes">
      <For each={props.episodes}>
        {(ep, i) => <EpisodeRow ep={ep} index={ep.episode_no ?? i() + 1} next={ep.id === props.nextId} series={props.series} onMarked={props.onMarked} />}
      </For>
    </div>
  );
}

function EpisodeRow(props: { ep: ItemSummary; index: number; next: boolean; series?: string | null; onMarked?: () => void }): JSX.Element {
  let el!: HTMLAnchorElement;
  const [overview, setOverview] = createSignal("");
  // Marked here (#460): the row keeps its place and focus; either way its progress is gone.
  const [played, setPlayed] = createSignal(!!props.ep.played);
  const [marked, setMarked] = createSignal(false);
  const p = () => {
    const v = props.ep.progress;
    return v && v > 0.005 && v < 0.995 && !played() && !marked() ? v : 0;
  };
  const mark = async (next: boolean) => {
    await api.setPlayed(props.ep.id, next);
    setPlayed(next);
    setMarked(true);
    invalidateLibrary();
    props.onMarked?.();
  };

  onMount(() => {
    let alive = true;
    onCleanup(() => (alive = false));
    const start = () => loadOverview(props.ep.id, setOverview, () => alive);
    if (typeof IntersectionObserver === "undefined") return start();
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting || e.intersectionRatio > 0)) return;
        io.disconnect();
        start();
      },
      { rootMargin: "300px 0px" },
    );
    io.observe(el);
    onCleanup(() => io.disconnect());
  });

  return (
    <div class="epitem" classList={{ "is-next": props.next }} role="listitem">
      <a
        ref={el}
        class="eprow"
        classList={{ "is-watched": played(), "is-next": props.next }}
        href={playHref(props.ep)}
        data-fid={props.ep.id}
        data-nav-anchor
        data-nav-default={props.next ? "" : undefined}
        aria-label={`Episode ${props.index}: ${props.ep.title}${played() ? ", watched" : ""}`}
      >
        <span class="eprow__index" aria-hidden="true">{props.index}</span>
        <EpisodeStill src={episodeStill(props.ep)} series={props.series} played={played()} progress={p()} />
        <div class="eprow__body">
          <p class="eprow__line">
            <span class="eprow__title">{props.ep.title}</span>
            <Show when={props.ep.runtime_s}><span class="eprow__runtime">{formatRuntime(props.ep.runtime_s)}</span></Show>
          </p>
          <Show when={overview()}><p class="eprow__overview">{overview()}</p></Show>
        </div>
      </a>
      <EpisodeMark played={played()} name={`Episode ${props.index}`} onToggle={mark} />
    </div>
  );
}
