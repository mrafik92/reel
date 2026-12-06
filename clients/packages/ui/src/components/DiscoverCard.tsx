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
  /** "Add" for admins/auto-approve, "Request" otherwise. */
  addLabel?: string;
  /** Request in flight. */
  busy?: boolean;
  onOpen: () => void;
  onAdd: () => void;
  /** Navigate to the library item (available titles). */
  onPlay: () => void;
  onRetry?: () => void;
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
 * Discover/TMDB card (SPEC §7.1): one-click Add, and a status chip in the poster's
 * top-right corner (#473) that follows the download (mini ring + bottom progress line)
 * and flips to In library while the button turns into Play. The poster is never covered.
 */
export function DiscoverCard(props: DiscoverCardProps): JSX.Element {
  const c = () => props.card;
  const dl = () => props.download;
  const state = () => dl()?.state;
  const available = () => state() === "available" || (!dl() && c().status === "available");
  const ringOn = () => !!state() && (state()! in ACTIVE || state() === "available");
  const failed = () => state() === "failed" || state() === "not_found";
  const action = (): { kind: "play" | "retry" | "add" | "status"; label: string; icon: "play" | "retry" | "plus" | "clock" | "info" } => {
    if (available()) return { kind: "play", label: "Play", icon: "play" };
    if (failed() && props.onRetry) return { kind: "retry", label: "Retry", icon: "retry" };
    if (props.busy) return { kind: "add", label: "Adding…", icon: "clock" };
    if (ringOn()) {
      const d = dl()!;
      const pct = d.state === "downloading" || d.state === "stalled" ? ` ${Math.floor(d.progress * 100)}%` : "";
      return { kind: "status", label: RING_LABEL[d.state] + pct, icon: "info" };
    }
    if (c().status === "requested") return { kind: "status", label: "Requested", icon: "clock" };
    return { kind: "add", label: c().status === "partially" ? "Add more" : props.addLabel ?? "Add", icon: "plus" };
  };
  const label = () =>
    `${c().title}${c().year ? ", " + c().year : ""}${c().media_type === "tv" ? ", series" : ""}` +
    (state() ? `, ${RING_LABEL[state()!]}` : available() ? ", in your library" : c().status === "requested" ? ", requested" : "");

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
    <div class="dcard" classList={{ "has-download": ringOn(), "is-ready": available() }} data-fid={`t:${c().media_type}:${c().tmdb_id}`}>
      <button
        type="button"
        class="card card--poster dcard__poster"
        onClick={() => props.onOpen()}
        aria-label={label()}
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
      <div class="dcard__action">
        {/* One persistent button whose role changes (Add → status → Play) so focus never drops on TV. */}
        <button
          type="button"
          class={`pill pill--${action().kind}`}
          aria-disabled={props.busy ? "true" : undefined}
          aria-label={`${action().label}: ${c().title}`}
          onClick={() => {
            // Never `disabled`: Chrome drops focus from disabled buttons, stranding the remote.
            if (props.busy) return;
            const k = action().kind;
            if (k === "play") props.onPlay();
            else if (k === "retry") props.onRetry?.();
            else if (k === "add") props.onAdd();
            else props.onOpen();
          }}
        >
          <Icon name={action().icon} />
          <span>{action().label}</span>
        </button>
      </div>
    </div>
  );
}
