import { createEffect, createMemo, createSignal, For, on, Show, type Accessor, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon, ProgressRing, RING_LABEL } from "@reel/ui";
import { api, type DiscoverDetail, type MediaType } from "../api";
import { currentUser, canAutoAdd } from "../lib/auth";
import { canRequest } from "../lib/myReel";
import { primeFromCards, progressFor } from "../lib/downloads";
import { findLibraryItem, isBusy, useRequestActions } from "../lib/requests";
import { itemHref, toPath } from "../lib/links";
import { toast } from "../lib/toast";
import { addLabel, libraryButton, requestedAside, toggleSeason, type LibraryButton } from "../lib/addToLibrary";

/** The title an IPTV page asks about: its TMDB id, and its library copy if the catalog knows one. */
export interface LibraryTitle {
  media: MediaType;
  tmdbId?: number | null;
  title: string;
  year?: number | null;
  libraryItemId?: number | null;
}

export interface SeasonPick {
  /** TMDB's season numbers (specials excluded). */
  seasons: Accessor<number[]>;
  /** `null` = all seasons. */
  picked: Accessor<number[] | null>;
  toggle(n: number): void;
}

export interface LibraryRequest {
  state: Accessor<LibraryButton>;
  /** Series only: which seasons a press asks for, as in Discover's sheet. */
  pick: SeasonPick;
  media: MediaType;
  press(): void;
}

/**
 * Add to library for an IPTV film or series (#420): Discover's request, by TMDB id. The request's
 * state comes from where Discover gets it: the TMDB card (`GET /discover/{media}/{id}`: in library,
 * requested) and the app-wide download store (live progress).
 */
export function useLibraryRequest(src: Accessor<LibraryTitle>): LibraryRequest {
  const navigate = useNavigate();
  const actions = useRequestActions();
  const allowed = () => canRequest(currentUser());
  // Only asked when the button could show something other than In library. A plain signal, not a
  // resource: the title pop-over renders under <Suspense>, and a resource would hold the whole
  // title back while TMDB answers, and blank it (losing focus) when asked again after an import.
  const key = createMemo(
    () => {
      const s = src();
      return s.tmdbId && allowed() && !s.libraryItemId ? `${s.media}:${s.tmdbId}` : "";
    },
  );
  const [detail, setDetail] = createSignal<DiscoverDetail | null | undefined>(undefined);
  let asked = 0;
  const load = () => {
    const k = key();
    const n = ++asked;
    if (!k) return;
    const s = src();
    api.discoverDetail(s.media, s.tmdbId!).then(
      (d) => {
        if (n !== asked) return;
        primeFromCards([d.card]);
        setDetail(d);
      },
      () => n === asked && setDetail(null),
    );
  };
  createEffect(
    on(key, () => {
      setDetail(undefined);
      load();
    }),
  );
  const dl = () => {
    const id = src().tmdbId;
    return id ? progressFor(id) : undefined;
  };
  const media = src().media;
  const state = createMemo(() =>
    libraryButton({
      libraryItemId: src().libraryItemId,
      tmdbId: src().tmdbId,
      canRequest: allowed(),
      card: detail()?.card,
      progress: dl(),
      busy: src().tmdbId ? isBusy(src().media, src().tmdbId!) : false,
    }),
  );
  // Imported while open: ask again for the library copy (the store already says available).
  createEffect(
    on(
      () => dl()?.state,
      (s) => {
        if (s === "available" && !src().libraryItemId && !detail()?.card.library_item_id) load();
      },
      { defer: true },
    ),
  );

  const [picked, setPicked] = createSignal<number[] | null>(null);
  const seasons = () => (media === "tv" ? detail()?.seasons ?? [] : []);

  const openLibrary = async (itemId: number | null) => {
    const s = src();
    let id = itemId;
    if (!id && s.tmdbId) {
      const it = await findLibraryItem({ title: detail()?.card.title ?? s.title, year: detail()?.card.year ?? s.year, media_type: s.media, tmdb_id: s.tmdbId }).catch(() => undefined);
      id = it?.id ?? null;
    }
    if (!id) {
      toast(`“${s.title}” is still being added to your library — try again in a moment`);
      return;
    }
    navigate(toPath(itemHref({ id, kind: s.media === "tv" ? "show" : "movie" })));
  };

  const press = () => {
    const st = state();
    const s = src();
    switch (st.kind) {
      case "library":
        void openLibrary(st.itemId);
        return;
      case "requested":
        // Already asked for: pressing again files nothing and stays here (a double press on a
        // remote shouldn't leave the title); it says where to follow the request.
        toast(`“${s.title}” is already requested (${requestedAside(st.state, st.progress, RING_LABEL[st.state])}). Follow it in My Reel → Requests.`);
        return;
      case "retry":
        void actions.retry(st.requestId, s.title);
        return;
      case "add": {
        if (st.busy || !s.tmdbId) return;
        const p = picked();
        if (p != null && p.length === 0) return;
        void actions.add({ media_type: s.media, tmdb_id: s.tmdbId, title: detail()?.card.title ?? s.title }, media === "tv" ? p ?? undefined : undefined);
        return;
      }
    }
  };

  return {
    state,
    media,
    press,
    pick: { seasons, picked, toggle: (n) => setPicked(toggleSeason(seasons(), picked(), n)) },
  };
}

/**
 * The button in the title's action row. One element for every state, so focus stays on it when a
 * press turns Add to library into Requested (TV: the remote keeps its place).
 */
export function LibraryRequestButton(props: { r: LibraryRequest }): JSX.Element {
  const st = () => props.r.state();
  const noSeasons = () => {
    const p = props.r.pick.picked();
    return p != null && p.length === 0;
  };
  const label = (): string => {
    const s = st();
    switch (s.kind) {
      case "library": return "In library";
      case "requested": return "Requested";
      case "retry": return "Try again";
      case "add": return addLabel({ autoAdd: canAutoAdd(), busy: s.busy, media: props.r.media, picked: props.r.pick.picked() });
      default: return "";
    }
  };
  const aside = (): string => {
    const s = st();
    if (s.kind === "requested") return requestedAside(s.state, s.progress, RING_LABEL[s.state]);
    if (s.kind === "retry") return RING_LABEL[s.state].toLowerCase();
    return "";
  };
  return (
    <Show when={st().kind !== "none"}>
      <button
        type="button"
        class="btn libreq"
        classList={{ [`libreq--${st().kind}`]: true }}
        data-libreq={st().kind}
        aria-disabled={(st().kind === "add" && ((st() as { busy: boolean }).busy || noSeasons())) ? "true" : undefined}
        aria-label={`${label()}${aside() ? `, ${aside()}` : ""}`}
        onClick={() => props.r.press()}
      >
        <Show
          when={st().kind === "requested" ? (st() as Extract<LibraryButton, { kind: "requested" }>) : undefined}
          fallback={<Icon name={st().kind === "library" ? "check" : st().kind === "retry" ? "retry" : "download"} />}
        >
          {(s) => <ProgressRing state={s().state} progress={s().progress} size="1.6rem" class="libreq__ring" />}
        </Show>
        <span>{label()}</span>
        <Show when={aside()}>
          <small class="btn__aside">{aside()}</small>
        </Show>
      </button>
    </Show>
  );
}

/** Discover's season chips: every season picked to start with; a press asks for the picked ones. */
export function SeasonChips(props: { pick: SeasonPick; class?: string }): JSX.Element {
  const isPicked = (n: number) => {
    const p = props.pick.picked();
    return p == null || p.indexOf(n) >= 0;
  };
  return (
    <div class={`dsheet__seasons${props.class ? " " + props.class : ""}`}>
      <p class="eyebrow">Seasons{props.pick.picked() == null ? " · all" : ` · ${props.pick.picked()!.length} selected`}</p>
      <div class="chips" data-nav-group>
        <For each={props.pick.seasons()}>
          {(n) => (
            <button type="button" class="chip chip--toggle" aria-pressed={isPicked(n)} onClick={() => props.pick.toggle(n)}>
              <Show when={isPicked(n)}><Icon name="check" /></Show> Season {n}
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
