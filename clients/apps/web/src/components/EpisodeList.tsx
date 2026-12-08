import { createEffect, createSignal, on, onCleanup, Show, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { formatRuntime, type ItemSummary } from "@reel/ui";
import { api, invalidateLibrary } from "../api";
import { playHref } from "../lib/links";
import { EpisodeMark } from "./EpisodeMark";
import { EpisodeStill } from "./EpisodeStill";
import { episodeStill } from "../lib/episodeStill";
import { TcEpisodeStrip } from "./TitlePage";

/** Children are summaries without an overview: the focused episode's is fetched once it rests. */
const overviews = new Map<number, string>();
const OVERVIEW_DELAY_MS = 250;

/** How far into an episode the viewer is, 0 when it isn't started or is done. */
export function episodeProgress(p: number | null | undefined): number {
  return p && p > 0.005 && p < 0.995 ? p : 0;
}

/**
 * A library season's episodes on the title page (#481): a row of wide cards, the focused episode's
 * details and its Mark watched button (#460) under the row.
 */
export function EpisodeList(props: {
  episodes: ItemSummary[];
  nextId?: number;
  /** The show's wide picture, for episodes without a still (#444). */
  series?: string | null;
  /** An episode was marked watched or unwatched (#460): Play's episode may have changed. */
  onMarked?: () => void;
}): JSX.Element {
  const eps = props.episodes;
  // Marked here: the card keeps its place and focus; either way its progress is gone.
  const [marks, setMarks] = createStore<Record<string, boolean>>({});
  const played = (ep: ItemSummary) => marks[String(ep.id)] ?? !!ep.played;
  const progress = (ep: ItemSummary) => (String(ep.id) in marks ? 0 : episodeProgress(ep.progress));
  const mark = async (ep: ItemSummary, next: boolean) => {
    await api.setPlayed(ep.id, next);
    setMarks(String(ep.id), next);
    invalidateLibrary();
    props.onMarked?.();
  };
  const no = (ep: ItemSummary, i: number) => ep.episode_no ?? i + 1;

  const card = (i: number) => {
    const ep = eps[i]!;
    return (
      <a
        class="tpep__card"
        classList={{ "is-watched": played(ep), "is-next": ep.id === props.nextId }}
        href={playHref(ep)}
        data-fid={ep.id}
        data-nav-default={ep.id === props.nextId ? "" : undefined}
        aria-label={`Episode ${no(ep, i)}: ${ep.title}${played(ep) ? ", watched" : ""}`}
      >
        <EpisodeStill src={episodeStill(ep)} series={props.series} played={played(ep)} progress={progress(ep)} />
        <span class="tpep__title" dir="auto">{no(ep, i)}. {ep.title}</span>
        <Show when={ep.runtime_s}><span class="tpep__time">{formatRuntime(ep.runtime_s)}</span></Show>
      </a>
    );
  };

  const info = (i: number) => <EpisodeInfo ep={eps[i]!} index={no(eps[i]!, i)} played={played(eps[i]!)} progress={progress(eps[i]!)} onMark={mark} />;

  return (
    <TcEpisodeStrip
      count={eps.length}
      initial={Math.max(0, eps.findIndex((e) => e.id === props.nextId))}
      label="Episodes"
      card={card}
      info={info}
    />
  );
}

function EpisodeInfo(props: {
  ep: ItemSummary;
  index: number;
  played: boolean;
  progress: number;
  onMark: (ep: ItemSummary, next: boolean) => Promise<void>;
}): JSX.Element {
  const [overview, setOverview] = createSignal(overviews.get(props.ep.id) ?? "");
  createEffect(
    on(
      () => props.ep.id,
      (id) => {
        setOverview(overviews.get(id) ?? "");
        if (overviews.has(id)) return;
        let alive = true;
        const t = setTimeout(() => {
          api.item(id).then(
            (d) => {
              overviews.set(id, d.overview ?? "");
              if (alive) setOverview(d.overview ?? "");
            },
            () => undefined,
          );
        }, OVERVIEW_DELAY_MS);
        onCleanup(() => {
          alive = false;
          clearTimeout(t);
        });
      },
    ),
  );
  const left = () => (props.progress && props.ep.runtime_s ? Math.round(((1 - props.progress) * props.ep.runtime_s) / 60) : 0);
  return (
    <>
      <div class="tpeps__text">
        <p class="tpeps__line">
          <b dir="auto">
            {props.ep.season_no != null ? `S${props.ep.season_no} · ` : ""}E{props.index} · {props.ep.title}
          </b>
          <Show when={props.played}><span> · Watched</span></Show>
          <Show when={!props.played && left()}><span> · {left()} min left</span></Show>
        </p>
        <Show when={overview()}><p class="tpeps__syn" dir="auto">{overview()}</p></Show>
      </div>
      <EpisodeMark played={props.played} name={`Episode ${props.index}`} labelled onToggle={(next) => props.onMark(props.ep, next)} />
    </>
  );
}
