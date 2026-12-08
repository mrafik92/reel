import { Match, Show, Switch, type JSX } from "solid-js";
import type { DownloadProgress } from "../progress";
import { formatEta, formatSpeed } from "../format";
import { Img } from "./Img";
import { RING_LABEL } from "./ProgressRing";
import { Icon, type IconName } from "./Icon";

export type Availability = "available" | "partially" | "requested" | "none";

/** The subset of `DiscoverCardDto` the card needs. */
export interface DiscoverCardData {
  tmdb_id: number;
  media_type: "movie" | "tv";
  title: string;
  year?: number | null;
  poster_url?: string | null;
  status: Availability;
}

export interface DiscoverCardProps {
  card: DiscoverCardData;
  /** Live download state for this tmdb id (from the progress store). */
  download?: DownloadProgress;
  /** Request in flight. */
  busy?: boolean;
  /** The IPTV provider has this title (and the library doesn't): the IPTV badge (#496). */
  iptv?: boolean;
  /** The card's OK menu is open: the card keeps its focus look. */
  menuOpen?: boolean;
  /** OK / click: opens the card's menu (#496). */
  onOpen: (poster: HTMLElement) => void;
  autofocus?: boolean;
  /** Replaces "year · Series" under the title (e.g. the character played). */
  subtitle?: string;
}

const ACTIVE = { searching: 1, queued: 1, downloading: 1, stalled: 1, importing: 1, approved: 1, requested: 1, failed: 1, not_found: 1 };
/** Request states that get a corner chip (everything a live download can report). */
const ACTIVE_OR_DONE = { ...ACTIVE, import_blocked: 1, declined: 1, available: 1 };

/** "12 min · 8 MB/s" for a focused or hovered downloading card. */
function downloadDetail(d?: DownloadProgress): string | undefined {
  if (!d) return undefined;
  const parts = [d.eta_seconds ? formatEta(d.eta_seconds).replace(/ left$/, "") : "", d.speed_bps ? formatSpeed(d.speed_bps) : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

/** A small determinate ring for the corner chip. */
function MiniRing(props: { progress: number }): JSX.Element {
  const r = 7;
  const c = 2 * Math.PI * r;
  const pct = () => Math.max(0, Math.min(1, props.progress));
  return (
    <svg class="dstat__ring" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r={r} class="dstat__ring-track" />
      <circle cx="9" cy="9" r={r} class="dstat__ring-arc" stroke-dasharray={`${c} ${c}`} stroke-dashoffset={c * (1 - pct())} transform="rotate(-90 9 9)" />
    </svg>
  );
}

/**
 * Discover/TMDB card (SPEC §7.1): one focus stop, the poster (#496). A status chip in the
 * top-right corner (#473) follows the download (mini ring + bottom progress line) and flips
 * to In library; an IPTV badge sits top-left. OK opens the card's menu (Play now, Request,
 * More info), which the app draws. The poster is never covered.
 */
export function DiscoverCard(props: DiscoverCardProps): JSX.Element {
  const c = () => props.card;
  const dl = () => props.download;
  const state = () => dl()?.state;
  const available = () => state() === "available" || (!dl() && c().status === "available");
  const ringOn = () => !!state() && (state()! in ACTIVE || state() === "available");
  const label = () =>
    `${c().title}${c().year ? ", " + c().year : ""}${c().media_type === "tv" ? ", series" : ""}` +
    (state() ? `, ${RING_LABEL[state()!]}` : available() ? ", in your library" : c().status === "requested" ? ", requested" : "") +
    (props.iptv ? ", on IPTV" : "");

  /** The corner chip: what the request is doing, else the title's availability. */
  const chip = (): { tone: "ok" | "warn" | "bad" | "muted" | "info"; glyph?: IconName | "ring" | "spin"; label: string; more?: string } | undefined => {
    const d = dl();
    const st = state();
    if (st && st !== "available" && st in ACTIVE_OR_DONE) {
      const pct = `${Math.floor((d?.progress ?? 0) * 100)}%`;
      switch (st) {
        case "downloading":
          return { tone: "info", glyph: "ring", label: pct, more: downloadDetail(d) };
        case "stalled":
          return { tone: "warn", glyph: "alert", label: `Stalled ${pct}` };
        case "searching":
        case "queued":
        case "importing":
          return { tone: "info", glyph: "spin", label: RING_LABEL[st] };
        case "requested":
        case "approved":
          return { tone: "warn", glyph: "clock", label: RING_LABEL[st] };
        case "failed":
        case "not_found":
          return { tone: "bad", glyph: "alert", label: RING_LABEL[st] };
        case "import_blocked":
          return { tone: "warn", glyph: "alert", label: "Needs import" };
        case "declined":
          return { tone: "muted", glyph: "x", label: RING_LABEL[st] };
      }
    }
    if (props.busy) return { tone: "info", glyph: "spin", label: "Adding…" };
    if (available()) return { tone: "ok", glyph: "check", label: "In library" };
    if (ringOn()) return undefined;
    if (c().status === "partially") return { tone: "ok", label: "Partly in library" };
    if (c().status === "requested") return { tone: "warn", glyph: "clock", label: "Requested" };
    return undefined;
  };
  /** Thin progress line on the poster's bottom edge while bytes move. */
  const barPct = () => {
    const d = dl();
    return d && (d.state === "downloading" || d.state === "stalled") ? Math.max(0, Math.min(100, d.progress * 100)) : undefined;
  };

  return (
    <div class="dcard" classList={{ "has-download": ringOn(), "is-ready": available(), "is-menu-open": !!props.menuOpen }} data-fid={`t:${c().media_type}:${c().tmdb_id}`}>
      <button
        type="button"
        class="card card--poster dcard__poster"
        onClick={(e) => props.onOpen(e.currentTarget)}
        aria-label={label()}
        aria-haspopup="menu"
        aria-expanded={props.menuOpen ? "true" : "false"}
        data-autofocus={props.autofocus ? "" : undefined}
      >
        <div class="card__frame">
          <Img
            class="card__img"
            src={c().poster_url}
            width={342}
            fallback={
              <div class="card__fallback" aria-hidden="true">
                <span>{c().title}</span>
              </div>
            }
          />
          {/* On IPTV (#496): top-left, opposite the status chip. */}
          <Show when={props.iptv}>
            <span class="dbadge" classList={{ "dbadge--low": !!chip() || state() === "available" }} aria-hidden="true">
              <i /> IPTV
            </span>
          </Show>
          {/* Status lives in a corner chip (#473): the poster stays fully visible. */}
          <Show when={state() === "available"}>
            {/* Fresh arrival: "Ready" flashes, then hands over to the In library chip below. */}
            <span class="dstat dstat--ok dstat--ready" aria-hidden="true">
              <Icon name="check" /> <span class="dstat__label">Ready</span>
            </span>
          </Show>
          <Show when={chip()}>
            {(s) => (
              <span class={`dstat dstat--${s().tone}`} classList={{ "dstat--late": state() === "available", "dstat--has-more": !!s().more }} aria-hidden="true">
                <Switch>
                  <Match when={s().glyph === "ring"}>
                    <MiniRing progress={dl()?.progress ?? 0} />
                  </Match>
                  <Match when={s().glyph === "spin"}>
                    <span class="dstat__spin" />
                  </Match>
                  <Match when={s().glyph}>{(g) => <Icon name={g() as IconName} />}</Match>
                </Switch>
                <span class="dstat__label">{s().label}</span>
                <Show when={s().more}>
                  <span class="dstat__more">{s().more}</span>
                </Show>
              </span>
            )}
          </Show>
          <Show when={barPct() !== undefined}>
            <span class="dcard__bar" classList={{ "dcard__bar--warn": state() === "stalled" }} aria-hidden="true">
              <i style={{ width: `${barPct()}%` }} />
            </span>
          </Show>
        </div>
        <div class="card__caption">
          <span class="card__title">{c().title}</span>
          <span class="card__sub">
            {props.subtitle ?? `${c().year ?? ""}${c().media_type === "tv" ? (c().year ? " · Series" : "Series") : ""}`}
          </span>
        </div>
      </button>
    </div>
  );
}
