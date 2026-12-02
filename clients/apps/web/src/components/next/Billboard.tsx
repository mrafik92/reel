import { createEffect, createSignal, For, onCleanup, Show, untrack, type Accessor, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon, mediaUrl } from "@reel/ui";
import { myListRefOf, type FeedBadge, type FeedTitle } from "../../lib/feed";
import {
  BILLBOARD_SWIPE,
  billboardActions,
  billboardChips,
  MAX_BILLBOARD,
  MAX_PHONE_CHIPS,
  nextFeatured,
  ROTATE_MS,
  swipedFeatured,
  type BillboardAction,
} from "../../lib/billboard";
import { billboardArtWidth } from "../../lib/artWidth";
import { toPath } from "../../lib/links";
import { createSwipe } from "../../lib/swipe";
import { isPhoneWidth } from "../../lib/viewport";
import { myList } from "../../api/mylist";
import { toggleMyList } from "../../lib/mylist";
import { loadInto, MetaLine, TitleMark } from "./FocusCard";

/** Logo art width (design doc §8 budget). */
const LOGO_W = 500;

/**
 * What the billboard shows and does, shared by the component and, on TV, the row engine, which owns
 * the keys: the featured title, the selected button, and My List state.
 */
export interface BillboardState {
  items: FeedTitle[];
  index: Accessor<number>;
  setIndex(i: number): void;
  current: Accessor<FeedTitle | null>;
  /** TV: the selected button (Left / Right). */
  action: Accessor<number>;
  setAction(i: number): void;
  actions: Accessor<BillboardAction[]>;
  inList(t: FeedTitle): boolean;
  /** Press a button: navigate, or toggle My List. */
  run(id: BillboardAction["id"]): void;
}

export function createBillboard(all: FeedTitle[], navigate: (to: string) => void): BillboardState {
  const items = all.slice(0, MAX_BILLBOARD);
  const [index, setIndex] = createSignal(0);
  const [action, setAction] = createSignal(0);
  // My List state after a toggle here (the feed's `in_list` until then).
  const [listed, setListed] = createSignal<Record<string, boolean>>({});
  const current = () => items[index()] ?? null;
  const inList = (t: FeedTitle) => listed()[t.key] ?? !!t.in_list;
  return {
    items,
    index,
    setIndex,
    current,
    action,
    setAction,
    actions: () => {
      const t = current();
      return t ? billboardActions(t) : [];
    },
    inList,
    run(id) {
      const t = current();
      if (!t) return;
      if (id === "list") {
        const ref = myListRefOf(t);
        if (!ref) return;
        void toggleMyList(ref, t.title).then(() =>
          myList.status(ref).then((r) => setListed({ ...listed(), [t.key]: r.in_list }), () => undefined),
        );
        return;
      }
      const a = billboardActions(t).find((x) => x.id === id);
      if (a?.href) navigate(toPath(a.href));
    },
  };
}

/** The glyph in front of a chip's label. */
function ChipGlyph(props: { badge: FeedBadge }): JSX.Element {
  switch (props.badge.kind) {
    case "rank":
      return <span class="bbchip__g bbchip__g--rank" aria-hidden="true">10</span>;
    case "new":
    case "new_episodes":
      return <span class="bbchip__g bbchip__g--new" aria-hidden="true"><Icon name="plus" /></span>;
    case "because":
      return <span class="bbchip__g bbchip__g--match" aria-hidden="true" />;
    default:
      return <Icon name="star" filled class="bbchip__star" />;
  }
}

/** The badge chips: bottom-right of the card, or under the metadata line on phones. */
function Chips(props: { title: FeedTitle; max?: number }): JSX.Element {
  return (
    <div class="bb__chips">
      <For each={billboardChips(props.title, props.max)}>
        {(b) => (
          <span class="bbchip">
            <ChipGlyph badge={b} />
            <span>{b.label}</span>
          </span>
        )}
      </For>
    </div>
  );
}

export interface BillboardProps {
  state: BillboardState;
  /** TV: the buttons show only while focused, and they aren't focusable (the row engine owns the keys). */
  tv: boolean;
  /** TV: key focus is on the billboard. */
  focused?: Accessor<boolean>;
  /** On screen. Rotation and art loading wait while it isn't. */
  visible?: Accessor<boolean>;
}

/**
 * The Home billboard (#171, design doc §3.2): a rounded card with the featured title's backdrop, its
 * logo art (the title in text when there is none), one metadata line, up to three badge chips and pager
 * dots. It advances every 10 s while it isn't focused or hovered. Desktop shows Play / More info / My
 * List always; on TV they appear when the billboard has focus.
 *
 * Phones (#359, design doc §6) get a tall card: up to two chips under the metadata line, Play and a
 * labelled My List across its width (CSS drops More info and the dots), a sideways swipe changes the
 * title, and a tap on the artwork opens it.
 */
export function Billboard(props: BillboardProps): JSX.Element {
  const st = props.state;
  const focused = () => !!props.focused?.();
  const visible = () => (props.visible ? props.visible() : true);
  const [hover, setHover] = createSignal(false);
  const [within, setWithin] = createSignal(false);
  const phone = () => !props.tv && isPhoneWidth();
  // A tap also sends mouseenter, and no mouseleave until the next tap elsewhere: on touch screens
  // that would hold the rotation still, so pointer hover counts only when no finger touched lately.
  let touchedAt = 0;
  const swipe = createSwipe(BILLBOARD_SWIPE);
  const onTouchStart = (e: TouchEvent) => {
    touchedAt = Date.now();
    swipe.start(e.touches, e.timeStamp);
  };
  const onTouchEnd = (e: TouchEvent) => {
    touchedAt = Date.now();
    const dir = swipe.end(e.changedTouches, e.touches.length, e.timeStamp);
    if (dir && st.items.length > 1) st.setIndex(swipedFeatured(st.index(), dir, st.items.length));
  };

  // Rotation: one timer, re-armed by every change of title, and none while held still.
  createEffect(() => {
    const i = st.index();
    if (st.items.length < 2 || !visible() || focused() || hover() || within()) return;
    const timer = setTimeout(() => st.setIndex(nextFeatured(i, st.items.length)), ROTATE_MS);
    onCleanup(() => clearTimeout(timer));
  });

  // Backdrop width (#416, design doc §8): the step that covers the card in device pixels. On TV it comes
  // from the layout, once; desktop and phones measure the card when a picture loads (every 10 s at most).
  let card: HTMLDivElement | undefined;
  const tvArtW = props.tv ? billboardArtWidth({ tv: true, viewportW: window.innerWidth, dpr: window.devicePixelRatio }) : 0;
  const artW = () =>
    tvArtW ||
    billboardArtWidth({
      tv: false,
      boxW: card ? card.clientWidth : 0,
      boxH: card ? card.clientHeight : 0,
      viewportW: window.innerWidth,
      dpr: window.devicePixelRatio,
    });

  // Two backdrops cross-fade: the next one loads and decodes behind the shown one, then they swap.
  let arts: HTMLImageElement[] = [];
  let logo!: HTMLImageElement;
  const [front, setFront] = createSignal(0);
  const [artFor, setArtFor] = createSignal<string | null>(null);
  const [logoFor, setLogoFor] = createSignal<string | null>(null);
  createEffect(() => {
    const t = st.current();
    if (!t || !visible()) return;
    setLogoFor(null);
    loadInto(logo, mediaUrl(t.logo_url, LOGO_W), () => setLogoFor(t.key));
    if (untrack(artFor) === t.key) return;
    const back = 1 - untrack(front);
    loadInto(arts[back], mediaUrl(t.backdrop_url, artW()), () => {
      setFront(back);
      setArtFor(t.key);
    });
  });

  const navigate = useNavigate();
  // Phones: More info isn't there; a tap on the artwork (not on a button) opens the title instead.
  const onCardClick = (e: MouseEvent) => {
    const t = st.current();
    if (!phone() || !t || (e.target as Element).closest("a, button")) return;
    navigate(toPath(t.href));
  };
  const onAction = (e: MouseEvent, a: BillboardAction) => {
    if (a.id !== "list" && a.href) {
      e.preventDefault();
      navigate(toPath(a.href));
      return;
    }
    e.preventDefault();
    st.run(a.id);
  };

  return (
    <div
      ref={card}
      class="bb"
      classList={{ "bb--tv": props.tv, "is-focus": focused() }}
      onMouseEnter={() => setHover(Date.now() - touchedAt > 1000)}
      onMouseLeave={() => setHover(false)}
      onTouchStart={props.tv ? undefined : onTouchStart}
      onTouchMove={props.tv ? undefined : (e) => swipe.move(e.touches)}
      onTouchEnd={props.tv ? undefined : onTouchEnd}
      onTouchCancel={props.tv ? undefined : () => swipe.cancel()}
      onClick={props.tv ? undefined : onCardClick}
      onFocusIn={() => setWithin(true)}
      onFocusOut={() => setWithin(false)}
      role="group"
      aria-roledescription="featured"
      aria-label={st.current()?.title ?? "Featured"}
    >
      <div class="bb__clip">
        <img ref={(el) => (arts[0] = el)} class="bb__art" classList={{ "is-on": !!artFor() && front() === 0 }} alt="" decoding="async" />
        <img ref={(el) => (arts[1] = el)} class="bb__art" classList={{ "is-on": !!artFor() && front() === 1 }} alt="" decoding="async" />
        <span class="bb__scrim" aria-hidden="true" />
      </div>
      <Show when={st.current()}>
        {(t) => (
          <>
            <div class="bb__body">
              <TitleMark title={t()} logoShown={logoFor() === t().key} logo={(el) => (logo = el)} class="bb__mark" />
              <MetaLine title={t()} class="bb__meta" />
              <Show when={phone()}>
                <Chips title={t()} max={MAX_PHONE_CHIPS} />
              </Show>
              <div class="bb__actions" classList={{ "is-shown": !props.tv || focused() }}>
                <For each={st.actions()}>
                  {(a, i) => {
                    const sel = () => props.tv && focused() && st.action() === i();
                    return a.id === "list" ? (
                      <button
                        type="button"
                        class="bbbtn bbbtn--list"
                        classList={{ "is-sel": sel() }}
                        tabindex={props.tv ? -1 : undefined}
                        onClick={(e) => onAction(e, a)}
                        aria-label={st.inList(t()) ? "Remove from My List" : "Add to My List"}
                        aria-pressed={st.inList(t())}
                      >
                        <Icon name={st.inList(t()) ? "check" : "plus"} />
                        <Show when={phone()}>
                          <span>{a.label}</span>
                        </Show>
                      </button>
                    ) : (
                      <a
                        href={a.href}
                        class={`bbbtn bbbtn--${a.id}`}
                        classList={{ "is-sel": sel() }}
                        tabindex={props.tv ? -1 : undefined}
                        onClick={(e) => onAction(e, a)}
                      >
                        <Icon name={a.id === "play" ? "play" : "info"} filled={a.id === "play"} />
                        <span>{a.label}</span>
                        <Show when={a.sub}>
                          <small>{a.sub}</small>
                        </Show>
                      </a>
                    );
                  }}
                </For>
              </div>
            </div>
            <Show when={!phone()}>
              <Chips title={t()} />
            </Show>
          </>
        )}
      </Show>
      <Show when={st.items.length > 1}>
        <span class="bb__dots" aria-hidden="true">
          <For each={st.items}>{(_, i) => <i classList={{ on: i() === st.index() }} />}</For>
        </span>
      </Show>
    </div>
  );
}
