import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { useNavigate } from "@solidjs/router";
import { DiscoverCard as Card, focusElement, focusFirst, Icon, onBack, RING_LABEL, type IconName } from "@reel/ui";
import type { DiscoverCard, MediaType } from "../api";
import { progressFor } from "../lib/downloads";
import { canAutoAdd } from "../lib/auth";
import { toPath } from "../lib/links";
import { isBusy, useRequestActions } from "../lib/requests";
import { discoverChoices, type Choice, type ChoiceKind } from "../lib/discoverChoices";
import { DiscoverSheet } from "./DiscoverSheet";
import { vodTwin } from "./vod/links";

/**
 * One sheet per page; tiles call `open(card)`. `from` is where focus returns on close, when focus may
 * not be there yet as the sheet opens (a card's menu inside a TV title page, #397).
 */
export function useDiscoverSheet() {
  const [open, setOpen] = createSignal<{ card: DiscoverCard; from?: HTMLElement | null }>();
  const view = (): JSX.Element => (
    <Show when={open()}>
      {(o) => (
        <DiscoverSheet
          media={o().card.media_type as MediaType}
          tmdbId={o().card.tmdb_id}
          seed={o().card}
          returnTo={o().from}
          onClose={() => setOpen(undefined)}
        />
      )}
    </Show>
  );
  return { open: (card: DiscoverCard, from?: HTMLElement | null) => setOpen({ card, from }), view };
}

const CHOICE_ICON: Record<ChoiceKind, IconName> = { play: "play", iptv: "live", retry: "retry", add: "plus", info: "info" };

/**
 * The Discover menu for one title (#496), with its live state: what to offer, the status line, and what
 * each choice does. Opened by a card's poster, or by the TV focus card (#504). `onOpen` shows the title page.
 */
export function DiscoverCardMenu(props: { card: DiscoverCard; anchor: HTMLElement; onOpen: (c: DiscoverCard) => void; onClose: () => void }): JSX.Element {
  const actions = useRequestActions();
  const navigate = useNavigate();
  // Reel request progress, else raw Radarr/Sonarr queue activity for this title.
  const dl = () => progressFor(props.card.tmdb_id);
  const twin = () => vodTwin(props.card);
  const busy = () => isBusy(props.card.media_type, props.card.tmdb_id);

  const choices = () =>
    discoverChoices({
      status: props.card.status,
      dlState: dl()?.state,
      inLibrary: !!props.card.library_item_id,
      onIptv: !!twin(),
      canRetry: !!dl()?.request_id,
      autoAdd: canAutoAdd(),
      busy: busy(),
    });

  const pick = (k: ChoiceKind) => {
    // Read everything first: closing unmounts the menu, and the card may come from the opener's state.
    const c = props.card;
    const iptv = twin();
    const requestId = dl()?.request_id;
    const onOpen = props.onOpen;
    if (k === "add" && busy()) return;
    // Close first: the menu hands focus back to the card, and a sheet opened next returns there.
    props.onClose();
    if (k === "play") void actions.play(c);
    else if (k === "iptv" && iptv) navigate(toPath(iptv));
    else if (k === "retry" && requestId) void actions.retry(requestId, c.title);
    // Partly-available series open the sheet to pick the missing seasons.
    else if (k === "add") c.media_type === "tv" && c.status === "partially" ? onOpen(c) : void actions.add(c);
    else onOpen(c);
  };

  return <DiscoverMenu card={props.card} anchor={props.anchor} choices={choices()} note={discoverNote(props.card)} onPick={pick} onClose={props.onClose} />;
}

/** What the request is doing, or the title's availability: the menu's status line and the TV poster chip. */
export function discoverNote(card: DiscoverCard): string | undefined {
  const d = progressFor(card.tmdb_id);
  if (d && d.state !== "available") {
    const pct = d.state === "downloading" || d.state === "stalled" ? ` ${Math.floor(d.progress * 100)}%` : "";
    return RING_LABEL[d.state] + pct;
  }
  if (d?.state === "available" || card.status === "available") return "In your library";
  if (card.status === "partially") return "Partly in your library";
  if (card.status === "requested") return "Requested";
  return undefined;
}

/**
 * A TMDB card wired to the global progress store and request actions. One focus stop (#496):
 * OK opens a small menu with Play now on IPTV, Request/Add, Play, Retry and More info.
 */
export function DiscoverTile(props: { card: DiscoverCard; onOpen: (c: DiscoverCard) => void; autofocus?: boolean; subtitle?: string }): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  return (
    <>
      <Card
        card={props.card}
        download={progressFor(props.card.tmdb_id)}
        busy={isBusy(props.card.media_type, props.card.tmdb_id)}
        iptv={!!vodTwin(props.card)}
        menuOpen={!!anchor()}
        autofocus={props.autofocus}
        subtitle={props.subtitle}
        onOpen={(el) => setAnchor(el)}
      />
      <Show when={anchor()}>
        {(a) => <DiscoverCardMenu card={props.card} anchor={a()} onOpen={props.onOpen} onClose={() => setAnchor(undefined)} />}
      </Show>
    </>
  );
}

const GAP = 16;
const EDGE = 16;

/**
 * The card's OK menu (#496): beside the poster on TV and desktop, a bottom sheet on phones.
 * A nav trap while open; Back, Escape, a click outside or scrolling closes it, and focus
 * returns to the poster.
 */
function DiscoverMenu(props: {
  card: DiscoverCard;
  anchor: HTMLElement;
  choices: Choice[];
  note?: string;
  onPick: (k: ChoiceKind) => void;
  onClose: () => void;
}): JSX.Element {
  let panel!: HTMLDivElement;
  // Read once: the anchor accessor is gone by the time the menu's cleanup runs.
  const anchor = props.anchor;
  const [pos, setPos] = createSignal<{ left: number; top: number }>();
  const c = () => props.card;
  const kinds = () => props.choices.map((ch) => ch.kind);
  const label = (k: ChoiceKind) => props.choices.find((ch) => ch.kind === k)?.label ?? "";
  const meta = () =>
    [c().year, c().media_type === "tv" ? "Series" : "Film", c().vote_average ? `★ ${c().vote_average!.toFixed(1)}` : ""].filter(Boolean).join(" · ");

  const place = () => {
    const frame = anchor.querySelector(".card__frame, .fcard") ?? anchor;
    const r = frame.getBoundingClientRect();
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    let left = r.right + GAP;
    if (left + w > window.innerWidth - EDGE) left = r.left - GAP - w;
    left = Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - w));
    const top = Math.max(EDGE, Math.min(r.top, window.innerHeight - EDGE - h));
    setPos({ left, top });
  };

  onMount(() => {
    place();
    requestAnimationFrame(() => focusFirst(panel));
    const offBack = onBack(() => {
      props.onClose();
      return true;
    });
    // The user scrolling the page moves the card away from its menu.
    const onScroll = (e: Event) => {
      if (!panel.contains(e.target as Node)) props.onClose();
    };
    window.addEventListener("wheel", onScroll, { passive: true });
    window.addEventListener("touchmove", onScroll, { passive: true });
    window.addEventListener("resize", place);
    onCleanup(() => {
      offBack();
      window.removeEventListener("wheel", onScroll);
      window.removeEventListener("touchmove", onScroll);
      window.removeEventListener("resize", place);
      if (anchor.isConnected) focusElement(anchor, { smooth: false });
    });
  });

  return (
    <Portal>
      <div
        class="dmenu-host"
        onPointerDown={(e) => {
          if (!panel.contains(e.target as Node)) props.onClose();
        }}
      >
        <div
          ref={panel}
          class="dmenu glass"
          classList={{ "is-placed": !!pos() }}
          style={pos() ? { left: `${pos()!.left}px`, top: `${pos()!.top}px` } : undefined}
          role="menu"
          aria-label={c().title}
          data-nav-trap
          data-nav-fixed
        >
          <p class="dmenu__title">{c().title}</p>
          <p class="dmenu__meta">{meta()}</p>
          <Show when={props.note}>
            <p class="dmenu__note">{props.note}</p>
          </Show>
          <div class="dmenu__items">
            {/* Keyed by kind, not by object: progress updates rebuild the list, and a rebuilt
                button would take the remote's focus with it. */}
            <For each={kinds()}>
              {(kind) => (
                <button
                  type="button"
                  role="menuitem"
                  class={`dmenu__item dmenu__item--${kind}`}
                  aria-label={kind === "iptv" ? `Play now on IPTV: ${c().title}` : `${label(kind)}: ${c().title}`}
                  onClick={() => props.onPick(kind)}
                >
                  <Icon name={CHOICE_ICON[kind]} />
                  <span>{label(kind)}</span>
                  <Show when={kind === "iptv"}>
                    <small>IPTV</small>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </div>
      </div>
    </Portal>
  );
}
