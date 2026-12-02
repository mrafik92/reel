import { createEffect, createSignal, For, onCleanup, Show, untrack, type Accessor, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon, mediaUrl } from "@reel/ui";
import { myListRefOf, type FeedBadge, type FeedTitle } from "../../lib/feed";
import {
  advanceDelay,
  BILLBOARD_SWIPE,
  billboardActions,
  billboardChips,
  holdEnds,
  holdRotation,
  MAX_BILLBOARD,
  MAX_PHONE_CHIPS,
  nextFeatured,
  rotationFill,
  shouldAdvance,
  startRotation,
  swipedFeatured,
  untilFull,
  type BillboardAction,
  type Rotation,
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
/** The backdrops' cross-fade (`.bb__art`, #442: 400 ms before). */
const FADE_MS = 250;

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
  /** By hand (#442): the previous (-1) or next (+1) title, wrapping round. Counts as a key press. */
  go(dir: -1 | 1): void;
  /** A press on the billboard: the rotation holds for a while (#442), until `holdUntil`. */
  poke(by?: "key" | "touch"): void;
  holdUntil: Accessor<number>;
}

export function createBillboard(all: FeedTitle[], navigate: (to: string) => void): BillboardState {
  const items = all.slice(0, MAX_BILLBOARD);
  const [index, setIndex] = createSignal(0);
  const [action, setAction] = createSignal(0);
  const [holdUntil, setHoldUntil] = createSignal(0);
  const poke = (by: "key" | "touch" = "key") => setHoldUntil(Math.max(untrack(holdUntil), holdEnds(Date.now(), by)));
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
    holdUntil,
    poke,
    go(dir) {
      poke("key");
      if (items.length > 1) setIndex(swipedFeatured(untrack(index), dir, items.length));
    },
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
 * dots. Desktop shows Play / More info / My List always; on TV they appear when the billboard has focus.
 *
 * Rotation (#442): every `ROTATE_MS` the next title comes on, and the dot of the title on screen fills
 * up as a progress bar until then; one clock (`Rotation`) drives both. It holds while the card is off
 * screen or hovered, and for a while after a key press or touch on it, not merely while it has focus
 * (on TV focus rests there when the page opens). Previous / next by hand: on TV Left from the first
 * button and Right from the last (`TvRows`), on desktop the dots, the arrows at the card's edges and
 * Left / Right on the dots, on phones the swipe. Each restarts the fill.
 *
 * Phones (#359, design doc §6) get a tall card: up to two chips under the metadata line, Play and a
 * labelled My List across its width (CSS drops More info and the arrows; the dots show but don't take
 * taps), a sideways swipe changes the title, and a tap on the artwork opens it.
 */
export function Billboard(props: BillboardProps): JSX.Element {
  const st = props.state;
  const focused = () => !!props.focused?.();
  const visible = () => (props.visible ? props.visible() : true);
  const [hover, setHover] = createSignal(false);
  const phone = () => !props.tv && isPhoneWidth();
  const count = st.items.length;
  // A tap also sends mouseenter, and no mouseleave until the next tap elsewhere: on touch screens
  // that would hold the rotation still, so pointer hover counts only when no finger touched lately.
  let touchedAt = 0;
  const swipe = createSwipe(BILLBOARD_SWIPE);
  const onTouchStart = (e: TouchEvent) => {
    touchedAt = Date.now();
    st.poke("touch");
    swipe.start(e.touches, e.timeStamp);
  };
  const onTouchEnd = (e: TouchEvent) => {
    touchedAt = Date.now();
    const dir = swipe.end(e.changedTouches, e.touches.length, e.timeStamp);
    if (dir && count > 1) {
      st.poke("touch");
      st.setIndex(swipedFeatured(st.index(), dir, count));
    }
  };

  // Held by a recent press, until `holdUntil`.
  const [pressed, setPressed] = createSignal(false);
  createEffect(() => {
    const left = st.holdUntil() - Date.now();
    setPressed(left > 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setPressed(false), left);
    onCleanup(() => clearTimeout(timer));
  });
  const held = () => !visible() || hover() || pressed();

  // The rotation clock (#442). A new title, by the clock or by hand, starts an empty bar; a hold stops
  // the fill where it is.
  const [rot, setRot] = createSignal<Rotation>(startRotation(Date.now(), true));
  createEffect(() => {
    st.index();
    setRot(startRotation(Date.now(), untrack(held)));
  });
  createEffect(() => {
    const h = held();
    setRot((r) => holdRotation(r, h, Date.now()));
  });
  // The next title's picture, decoded behind the shown one (`preKey`), so the change never shows a
  // half-loaded picture: when the bar is full and it isn't ready, the change waits for it.
  const [preKey, setPreKey] = createSignal<string | null>(null);
  const nextTitle = () => (count > 1 ? st.items[nextFeatured(st.index(), count)]! : null);
  const [tick, setTick] = createSignal(0);
  createEffect(() => {
    const r = rot();
    const next = nextTitle();
    tick();
    if (!next || r.held) return;
    const now = Date.now();
    if (shouldAdvance(r, now, preKey() === next.key)) {
      st.setIndex(nextFeatured(untrack(st.index), count));
      return;
    }
    const timer = setTimeout(() => setTick(untrack(tick) + 1), advanceDelay(r, now));
    onCleanup(() => clearTimeout(timer));
  });

  // The active dot's fill (#442): a bar scaled from where the clock is to full, as one transform
  // transition over the time left; held, it stops where the clock is. Reduced motion: no fill.
  const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fills: HTMLElement[] = [];
  const dots: HTMLButtonElement[] = [];
  createEffect(() => {
    const r = rot();
    const i = st.index();
    fills.forEach((f, j) => {
      if (j === i) return;
      f.style.transition = "none";
      f.style.transform = "scaleX(0)";
    });
    const el = fills[i];
    if (!el) return;
    const now = Date.now();
    el.style.transition = "none";
    el.style.transform = `scaleX(${reduced ? 1 : rotationFill(r, now)})`;
    if (reduced || r.held) return;
    // Two frames: the start is drawn before the transition to full begins.
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const left = untilFull(r, Date.now());
        el.style.transition = `transform ${Math.round(left)}ms linear`;
        el.style.transform = "scaleX(1)";
      });
    });
    onCleanup(() => cancelAnimationFrame(raf));
  });
  const pick = (i: number) => {
    st.poke("key");
    st.setIndex(i);
  };
  // Desktop: Left / Right on the dots step through the titles (they claim the arrows from the spatial
  // navigation, `data-nav-capture`), and focus follows the title's dot.
  const onDotsKey = (e: KeyboardEvent) => {
    const dir = e.key === "ArrowLeft" || e.keyCode === 37 ? -1 : e.key === "ArrowRight" || e.keyCode === 39 ? 1 : 0;
    if (!dir || props.tv) return;
    e.preventDefault();
    st.go(dir);
    dots[st.index()]?.focus();
  };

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
  // While a title is shown, the next one's picture loads into the hidden one (#442), so the change is
  // a swap; a title picked by hand that isn't loaded yet keeps the old picture until its own is ready.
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
    const ready = untrack(preKey) === t.key;
    setPreKey(null);
    const swap = () => {
      setFront(back);
      setArtFor(t.key);
    };
    if (ready) swap();
    else loadInto(arts[back], mediaUrl(t.backdrop_url, artW()), swap);
  });
  createEffect(() => {
    const shown = artFor();
    const next = nextTitle();
    if (!shown || !next || !visible() || shown !== st.current()?.key || next.key === shown) return;
    const back = 1 - untrack(front);
    // After the cross-fade: the hidden picture is the one fading out until then.
    const timer = setTimeout(() => {
      const url = mediaUrl(next.backdrop_url, artW());
      if (url) loadInto(arts[back], url, () => setPreKey(next.key));
      else setPreKey(next.key);
    }, FADE_MS + 50);
    onCleanup(() => clearTimeout(timer));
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
      onKeyDown={props.tv ? undefined : () => st.poke("key")}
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
      <Show when={count > 1}>
        <div class="bb__dots" role="group" aria-label="Featured titles" data-nav-capture="left right" onKeyDown={onDotsKey}>
          <For each={st.items}>
            {(it, i) => (
              <button
                ref={(el) => (dots[i()] = el)}
                type="button"
                class="bb__dot"
                classList={{ on: i() === st.index() }}
                tabindex={props.tv || i() !== st.index() ? -1 : undefined}
                aria-label={`${it.title}, ${i() + 1} of ${count}`}
                aria-current={i() === st.index() ? "true" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  pick(i());
                }}
              >
                <span class="bb__pip">
                  <i ref={(el) => (fills[i()] = el)} class="bb__fill" />
                </span>
              </button>
            )}
          </For>
        </div>
        <Show when={!props.tv}>
          <button type="button" class="bb__step bb__step--prev" tabindex={-1} aria-label="Previous title" onClick={(e) => { e.preventDefault(); st.go(-1); }}>
            <Icon name="back" />
          </button>
          <button type="button" class="bb__step bb__step--next" tabindex={-1} aria-label="Next title" onClick={(e) => { e.preventDefault(); st.go(1); }}>
            <Icon name="forward" />
          </button>
        </Show>
      </Show>
    </div>
  );
}
