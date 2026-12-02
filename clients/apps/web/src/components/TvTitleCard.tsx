import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Backdrop } from "@reel/ui";
import { AMBIENT_W, useAmbientArt } from "../lib/ambient";
import { coverArtWidth } from "../lib/artWidth";
import { outsideClick } from "../lib/outsideClick";
import { useTitlePop } from "../lib/titlePop";
import { createStepLimiter } from "../lib/rowGeometry";
import { STEP_MS, forgetGlide, glide } from "../lib/glide";
import {
  TITLE_CARD, episodeListHeight, episodeTop, leftRows, leftStep, listWindow, revealOffset, titleSize,
  translatePx, type Direction, type Span,
} from "../lib/titleCard";
import { CastTile } from "./Cast";

/**
 * The title card on TV (#424, design doc §3.9, A141): picture left, information right. Desktop and
 * phones keep `TitleSheet`; the title pages pick this one when `TV` is set.
 *
 * The left column never moves: the picture, source and kind, the title, the meta line, the ratings,
 * Play across the column and the other actions in rows of three. The right column is everything else,
 * in one tall column that moves with a transform (`lib/titleCard.ts`) so the focused item is fully
 * visible; its first item always brings it back to the top.
 *
 * Focus is real DOM focus, but the card moves it itself (`data-nav-capture`), along a simple model the
 * pages describe with attributes, so the shared spatial navigation never scrolls anything here:
 * - `data-tc-line`: one row of focus stops (a button row, an episode, the cast strip, a text block that
 *   is itself focusable). Up / Down go from line to line, Left / Right along a line.
 * - `data-tc-strip`: a line wider than the column; its first child (the track) slides sideways.
 * - `data-tc-grid`: the left column's actions, in rows of `TITLE_CARD.perRow`.
 * - `data-tc-group`: lines entered as one (the episode list), on the one last focused or `[data-nav-default]`.
 */

const FOCUSABLE =
  'a[href],button,input,select,textarea,summary,[data-focusable],[tabindex]:not([tabindex="-1"])';
const DIRS: Record<string, Direction> = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Up: "up", Down: "down", Left: "left", Right: "right",
};
const CODES: Record<number, Direction> = { 37: "left", 38: "up", 39: "right", 40: "down" };

function usable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.closest("[data-nav-skip],[inert],[aria-hidden='true']")) return false;
  return el.offsetWidth > 0 || el.offsetHeight > 0;
}

/** A line's focus stops in DOM order: the line itself when it is focusable (a text block). */
function itemsOf(line: Element): HTMLElement[] {
  if (line.matches(FOCUSABLE)) return usable(line as HTMLElement) ? [line as HTMLElement] : [];
  const out: HTMLElement[] = [];
  const list = line.querySelectorAll<HTMLElement>(FOCUSABLE);
  for (let i = 0; i < list.length; i++) if (usable(list[i]!)) out.push(list[i]!);
  return out;
}

function linesOf(root: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  const list = root.querySelectorAll<HTMLElement>("[data-tc-line]");
  for (let i = 0; i < list.length; i++) if (itemsOf(list[i]!).length) out.push(list[i]!);
  return out;
}

/** `el`'s offset inside `root` along one axis, ignoring transforms (`root` must be positioned). */
function offsetIn(el: HTMLElement, root: HTMLElement, axis: "x" | "y"): number {
  let v = 0;
  let n: HTMLElement | null = el;
  while (n && n !== root) {
    v += axis === "y" ? n.offsetTop : n.offsetLeft;
    n = n.offsetParent as HTMLElement | null;
  }
  if (n === root) return v;
  // `root` isn't on the offsetParent chain: fall back to the boxes (transforms included).
  const a = el.getBoundingClientRect();
  const b = root.getBoundingClientRect();
  return axis === "y" ? a.top - b.top : a.left - b.left;
}

let preventScrollOk: boolean | undefined;
/** `focus({ preventScroll })` exists from Chromium 64; Tizen's 63 scrolls hidden overflow on focus. */
function supportsPreventScroll(): boolean {
  if (preventScrollOk === undefined) {
    preventScrollOk = false;
    try {
      const probe = document.createElement("div");
      probe.focus({
        get preventScroll() {
          preventScrollOk = true;
          return true;
        },
      } as FocusOptions);
    } catch {
      preventScrollOk = false;
    }
  }
  return preventScrollOk;
}

interface Layout {
  rem: number;
  view: number;
  content: number;
  lines: Map<Element, Span>;
  first: Element | null;
  strips: Map<Element, { view: number; content: number; items: Map<Element, Span> }>;
}

export interface TvTitleCardProps {
  backdrop?: string | null;
  /** Source and kind ("IPTV · Film"), over the title. */
  eyebrow: JSX.Element;
  title: string;
  /** The meta line (year, runtime, genres, badges). */
  meta?: JSX.Element;
  /** The rating chips; one line, the first that fit. */
  ratings?: JSX.Element;
  /** Play / Resume, across the column. */
  play: JSX.Element;
  /** Every other action, as labelled buttons. */
  actions?: JSX.Element;
  /** The right column, top to bottom. */
  children?: JSX.Element;
  /** Sheets and dialogs the page opens; they portal out of the card. */
  overlays?: JSX.Element;
}

export function TvTitleCard(props: TvTitleCardProps): JSX.Element {
  const navigate = useNavigate();
  const pop = useTitlePop();
  const ambient = useAmbientArt(() => (pop ? null : props.backdrop));
  const close = () => {
    if (pop) pop.close();
    else if (window.history.length > 1) window.history.back();
    else navigate("/");
  };
  const outside = outsideClick(close);
  const m = TITLE_CARD;
  // The picture's width (#429, A140): the image step that covers its box as drawn, in device pixels,
  // read once when the card opens (and on a resize); no source until then, so one request at the
  // right width. About 700 px at 1920×1080, so the 780 px step.
  const [artW, setArtW] = createSignal(0);
  const measureArt = () => {
    const art = left.querySelector<HTMLElement>(".tcard__art");
    setArtW(coverArtWidth({ boxW: art ? art.clientWidth : 0, boxH: art ? art.clientHeight : 0, viewportW: window.innerWidth, dpr: window.devicePixelRatio }));
  };

  let left!: HTMLDivElement;
  let right!: HTMLDivElement;
  let content!: HTMLDivElement;

  // ---- Layout: measured once after a change, never on a key press that changes nothing.
  let lay: Layout | null = null;
  const measure = (): Layout => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const lines = new Map<Element, Span>();
    const all = linesOf(content);
    for (const l of all) lines.set(l, { start: offsetIn(l, content, "y"), size: l.offsetHeight });
    const strips = new Map<Element, { view: number; content: number; items: Map<Element, Span> }>();
    const sl = content.querySelectorAll<HTMLElement>("[data-tc-strip]");
    for (let i = 0; i < sl.length; i++) {
      const line = sl[i]!;
      const track = line.firstElementChild as HTMLElement | null;
      if (!track) continue;
      const items = new Map<Element, Span>();
      let end = 0;
      for (const it of itemsOf(line)) {
        const s = { start: offsetIn(it, track, "x"), size: it.offsetWidth };
        items.set(it, s);
        end = Math.max(end, s.start + s.size);
      }
      // The strip's padding (room for focus rings) is on both sides of the track.
      strips.set(line, { view: line.clientWidth - 2 * track.offsetLeft, content: end, items });
    }
    lay = { rem, view: right.clientHeight, content: content.offsetHeight, lines, first: all[0] ?? null, strips };
    return lay;
  };
  const layout = (): Layout => lay ?? measure();
  const dirty = () => {
    lay = null;
  };

  let y = 0;
  /** Where the focused line of the right column starts, to land near it if it is re-rendered away. */
  let lastStart = 0;
  const stripX = new WeakMap<Element, number>();

  /** Move the right column (and a strip) so `el` is fully visible. Nothing moves for the left column. */
  const place = (el: HTMLElement, ms = STEP_MS) => {
    if (!content.contains(el)) return;
    const line = el.closest<HTMLElement>("[data-tc-line]");
    if (!line || !content.contains(line)) return;
    let L = layout();
    if (!L.lines.has(line)) L = measure();
    const span = L.lines.get(line);
    if (!span) return;
    lastStart = span.start;
    const ny = revealOffset(span, y, L.view, L.content, m.margin * L.rem, L.first === line);
    if (ny !== y) {
      y = ny;
      glide(content, translatePx(0, y), ms);
    }
    const strip = L.strips.get(line);
    const item = strip?.items.get(el);
    if (strip && item) {
      const track = line.firstElementChild as HTMLElement;
      const px = stripX.get(line) ?? 0;
      const first = itemsOf(line)[0] === el;
      const nx = revealOffset(item, px, strip.view, strip.content, m.margin * L.rem, first);
      if (nx !== px) {
        stripX.set(line, nx);
        glide(track, translatePx(nx, 0), ms);
      }
    }
  };

  // ---- Focus memory
  let lastLeft: HTMLElement | null = null;
  let lastFocused: HTMLElement | null = null;
  let lastRight: HTMLElement | null = null;
  const lineMemory = new WeakMap<Element, HTMLElement>();
  const groupMemory = new WeakMap<Element, HTMLElement>();
  const alive = (el: HTMLElement | null | undefined, scope: Element): el is HTMLElement =>
    !!el && el.isConnected && scope.contains(el) && usable(el);

  /** Where focus lands on entering `line`: the item it was left on, its default, or its first. */
  const entryOf = (line: HTMLElement): HTMLElement | null => {
    const items = itemsOf(line);
    const mem = lineMemory.get(line);
    if (mem && items.indexOf(mem) >= 0) return mem;
    const def = line.querySelector<HTMLElement>("[data-nav-default]");
    if (def && items.indexOf(def) >= 0) return def;
    return items[0] ?? null;
  };
  /** Entering a group (the episode list) from outside: its last line, else its default line. */
  const enterLine = (to: HTMLElement, from: HTMLElement | null, dir: Direction): HTMLElement => {
    const g = to.closest("[data-tc-group]");
    if (!g || (from && g.contains(from))) return to;
    const mem = groupMemory.get(g);
    if (alive(mem, g) && itemsOf(mem).length) return mem;
    if (dir === "down") {
      const def = g.querySelector<HTMLElement>("[data-nav-default]")?.closest<HTMLElement>("[data-tc-line]");
      if (def && itemsOf(def).length) return def;
    }
    return to;
  };
  const leftModel = () => {
    const lines = left.querySelectorAll<HTMLElement>("[data-tc-line]");
    const items: HTMLElement[] = [];
    const lead: number[] = [];
    let actions = 0;
    for (let i = 0; i < lines.length; i++) {
      const its = itemsOf(lines[i]!);
      items.push(...its);
      if (lines[i]!.hasAttribute("data-tc-grid")) actions += its.length;
      else lead.push(its.length);
    }
    return { items, rows: leftRows(lead, actions, m.perRow) };
  };
  const enterRight = (): HTMLElement | null => {
    if (alive(lastRight, content)) return lastRight;
    const first = linesOf(content)[0];
    return first ? entryOf(first) : null;
  };
  const backLeft = (): HTMLElement | null => {
    if (alive(lastLeft, left)) return lastLeft;
    return leftModel().items[0] ?? null;
  };

  const target = (cur: HTMLElement, dir: Direction): HTMLElement | null => {
    if (left.contains(cur)) {
      const { items, rows } = leftModel();
      const i = items.indexOf(cur);
      if (i < 0) return items[0] ?? null;
      const n = leftStep(rows, i, dir);
      if (n != null) return items[n] ?? null;
      return dir === "right" ? enterRight() : null;
    }
    const line = cur.closest<HTMLElement>("[data-tc-line]");
    if (!line) return enterRight();
    const items = itemsOf(line);
    const i = items.indexOf(cur);
    if (dir === "left") return i > 0 ? items[i - 1]! : backLeft();
    if (dir === "right") return i >= 0 && i < items.length - 1 ? items[i + 1]! : null;
    const lines = linesOf(content);
    const li = lines.indexOf(line);
    const next = li < 0 ? lines[0] : lines[li + (dir === "up" ? -1 : 1)];
    return next ? entryOf(enterLine(next, line, dir)) : null;
  };

  const focusOn = (el: HTMLElement) => {
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    if (!supportsPreventScroll()) {
      // Chromium 63 scrolled the hidden overflow to the element: undo it, the transforms place it.
      if (right.scrollTop) right.scrollTop = 0;
      if (right.scrollLeft) right.scrollLeft = 0;
      if (left.scrollTop) left.scrollTop = 0;
      const line = el.closest<HTMLElement>("[data-tc-strip]");
      if (line && line.scrollLeft) line.scrollLeft = 0;
    }
  };

  const limiter = createStepLimiter();
  const onKeyDown = (e: KeyboardEvent) => {
    const dir = DIRS[e.key] ?? CODES[e.keyCode];
    if (!dir || e.defaultPrevented) return;
    const cur = document.activeElement as HTMLElement | null;
    if (!cur || !(left.contains(cur) || right.contains(cur))) return;
    e.preventDefault();
    if (!limiter(Date.now(), e.repeat)) return;
    const next = target(cur, dir);
    if (next && next !== cur) focusOn(next);
  };

  const onFocusIn = (e: FocusEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    if (left.contains(t) || content.contains(t)) lastFocused = t;
    if (left.contains(t)) {
      lastLeft = t;
      return;
    }
    if (!content.contains(t)) return;
    lastRight = t;
    const line = t.closest<HTMLElement>("[data-tc-line]");
    if (line) {
      lineMemory.set(line, t);
      const g = line.closest("[data-tc-group]");
      if (g) groupMemory.set(g, line);
    }
    // A Magic Remote pointer focuses what it hovers: moving the column under it would make it hover
    // the next item, and so on. The wheel moves the column for the pointer instead.
    if (document.documentElement.getAttribute("data-input") === "pointer") return;
    place(t);
  };

  const onWheel = (e: WheelEvent) => {
    const L = layout();
    const max = Math.max(0, L.content - L.view);
    const ny = Math.max(0, Math.min(max, y + (e.deltaMode === 1 ? e.deltaY * 2 * L.rem : e.deltaY)));
    e.preventDefault();
    if (ny === y) return;
    y = ny;
    glide(content, translatePx(0, y), 0);
  };

  /**
   * The focused item was re-rendered away (a season's list replaced while focus was in it): focus
   * the line now nearest to where it was, or the left column's first button, instead of the page.
   */
  const recover = () => {
    const a = document.activeElement;
    if ((a && a !== document.body) || !content.isConnected) return;
    const lost = lastFocused;
    if (!lost || lost.isConnected) return;
    if (left.contains(lost) || !lastRight || lost !== lastRight) {
      const first = backLeft();
      if (first) focusOn(first);
      return;
    }
    const L = measure();
    let best: Element | null = null;
    let dist = Infinity;
    L.lines.forEach((span, line) => {
      const d = Math.abs(span.start - lastStart);
      if (d < dist) {
        dist = d;
        best = line;
      }
    });
    const to = best ? entryOf(best) : null;
    if (to) focusOn(to);
  };
  const onMutate = () => {
    dirty();
    recover();
  };

  onMount(() => {
    measureArt();
    glide(content, translatePx(0, 0), 0);
    const mo = typeof MutationObserver === "function" ? new MutationObserver(onMutate) : null;
    mo?.observe(content, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "aria-expanded", "hidden"] });
    const onResize = () => {
      dirty();
      measureArt();
      const a = document.activeElement as HTMLElement | null;
      if (a && content.contains(a)) place(a, 0);
    };
    window.addEventListener("resize", onResize);
    right.addEventListener("wheel", onWheel, { passive: false } as AddEventListenerOptions);
    // Text set in a web font changes height once the font arrives.
    try {
      void document.fonts?.ready.then(dirty);
    } catch {
      // No font loading API.
    }
    onCleanup(() => {
      mo?.disconnect();
      window.removeEventListener("resize", onResize);
      right.removeEventListener("wheel", onWheel);
      forgetGlide(content);
    });
  });

  return (
    <div
      class="tcard-layer"
      classList={{ "tcard-layer--page": !pop }}
      data-nav-fixed
      onMouseDown={outside.onMouseDown}
      onClick={outside.onClick}
    >
      <Show when={!pop}>
        <div class="title-ambient tcard-layer__ambient" aria-hidden="true">
          <Show when={props.backdrop}>
            <Backdrop src={ambient()} width={AMBIENT_W} class="title-ambient__art" />
          </Show>
          <div class="title-ambient__fade" />
        </div>
      </Show>
      <article
        class="tcard"
        onKeyDown={onKeyDown}
        onFocusIn={onFocusIn}
        style={{
          "--tc-w": `${m.cardW}rem`,
          "--tc-h": `${m.cardH}rem`,
          "--tc-left": `${m.leftW}rem`,
          "--tc-pad-x": `${m.padX}rem`,
          "--tc-pad-y": `${m.padY}rem`,
          "--tc-ep-h": `${m.episodeH}rem`,
          "--tc-ep-gap": `${m.episodeGap}rem`,
        }}
      >
        <div class="tcard__left" ref={left} data-nav-capture="up down left right" data-tc-col="left">
          <Backdrop src={artW() ? props.backdrop : null} width={artW()} class="tcard__art" />
          <div class="tcard__info">
            <div class="tcard__eyebrow">{props.eyebrow}</div>
            <h1 class={`tcard__title tcard__title--${titleSize(props.title)}`} dir="auto">{props.title}</h1>
            {/* Each JSX prop is read once: reading it again would build its elements again. */}
            <div class="tcard__meta">{props.meta}</div>
            <div class="tcard__ratings">{props.ratings}</div>
            <div class="tcard__play" data-tc-line>{props.play}</div>
            <div class="tcard__acts" data-tc-line data-tc-grid>{props.actions}</div>
          </div>
        </div>
        <div class="tcard__right" ref={right} data-nav-capture="up down left right" data-tc-col="right">
          <div class="tcard__content" ref={content}>{props.children}</div>
        </div>
      </article>
      {props.overlays}
    </div>
  );
}

/** A block of text the viewer can land on (the overview, the details), so none of it is out of reach. */
export function TcText(props: { class?: string; label?: string; children: JSX.Element }): JSX.Element {
  return (
    <section class={`tcard__text${props.class ? " " + props.class : ""}`} tabindex="0" data-focusable data-tc-line aria-label={props.label}>
      {props.children}
    </section>
  );
}

/** A titled section of the right column. */
export function TcSection(props: { title?: string; class?: string; children: JSX.Element }): JSX.Element {
  return (
    <section class={`tcard__section${props.class ? " " + props.class : ""}`}>
      <Show when={props.title}>
        <h2 class="tcard__heading">{props.title}</h2>
      </Show>
      {props.children}
    </section>
  );
}

/** A line wider than the column (cast, season chips): Left / Right slide its track. */
export function TcStrip(props: { class?: string; label?: string; children: JSX.Element }): JSX.Element {
  return (
    <div class={`tcard__strip${props.class ? " " + props.class : ""}`} data-tc-line data-tc-strip role="group" aria-label={props.label}>
      <div class="tcard__track">{props.children}</div>
    </div>
  );
}

type CastMember = Parameters<typeof CastTile>[0]["c"];

/** The cast as one sideways strip. */
export function TcCast(props: { cast: CastMember[] }): JSX.Element {
  return (
    <Show when={props.cast.length}>
      <TcSection title="Cast" class="tcard__cast">
        <TcStrip label="Cast">
          <For each={props.cast.slice(0, 20)}>{(c) => <CastTile c={c} />}</For>
        </TcStrip>
      </TcSection>
    </Show>
  );
}

/** The seasons as chips (the mockup's tabs); OK picks one. A single season is plain text. */
export function TcSeasons<V>(props: { seasons: { value: V; label: string }[]; selected: V; onSelect: (v: V) => void }): JSX.Element {
  return (
    <Show
      when={props.seasons.length > 1}
      fallback={<p class="tcard__season-single" dir="auto">{props.seasons[0]?.label}</p>}
    >
      <TcStrip class="tcard__seasons" label="Seasons">
        <For each={props.seasons}>
          {(s) => (
            <button
              type="button"
              class="chip tcard__season"
              aria-pressed={s.value === props.selected}
              data-nav-default={s.value === props.selected ? "" : undefined}
              onClick={() => props.onSelect(s.value)}
            >
              <span dir="auto">{s.label}</span>
            </button>
          )}
        </For>
      </TcStrip>
    </Show>
  );
}

/**
 * The episode list: fixed-height rows placed by index (`lib/titleCard.ts`), all mounted up to 30 and a
 * window of 40 around focus beyond that (design doc §8). Each row is a line; the list is entered on the
 * row last focused, else the next one to watch (`initial`, which carries `data-nav-default`).
 */
export function TcEpisodes(props: { count: number; initial: number; label: string; row: (i: number) => JSX.Element }): JSX.Element {
  const [win, setWin] = createSignal<[number, number]>(listWindow(props.initial, props.count));
  const rows = () => {
    const [lo, hi] = win();
    const out: number[] = [];
    for (let i = lo; i < hi; i++) out.push(i);
    return out;
  };
  const onFocusIn = (e: FocusEvent) => {
    const line = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-tc-index]");
    if (!line) return;
    const i = Number(line.getAttribute("data-tc-index"));
    const next = listWindow(i, props.count, win());
    if (next !== win()) setWin(next);
  };
  return (
    <div
      class="tcard__episodes"
      data-tc-group
      role="list"
      aria-label={props.label}
      onFocusIn={onFocusIn}
      style={{ height: `${episodeListHeight(props.count)}rem` }}
    >
      <For each={rows()}>
        {(i) => (
          <div class="tcard__eprow" data-tc-line data-tc-index={i} style={{ top: `${episodeTop(i)}rem` }}>
            {props.row(i)}
          </div>
        )}
      </For>
    </div>
  );
}

/** The card's shape while the title loads, so TV never shows the desktop sheet first. */
export function TvTitleSkeleton(): JSX.Element {
  const pop = useTitlePop();
  const m = TITLE_CARD;
  return (
    <div class="tcard-layer" classList={{ "tcard-layer--page": !pop }} aria-busy="true" aria-label="Loading">
      <div class="tcard" style={{ "--tc-w": `${m.cardW}rem`, "--tc-h": `${m.cardH}rem`, "--tc-left": `${m.leftW}rem`, "--tc-pad-x": `${m.padX}rem` }}>
        <div class="tcard__left">
          <div class="tcard__art" />
          <div class="tcard__info">
            <span class="skel skel--text" style={{ width: "8rem" }} />
            <span class="skel skel--title" />
            <span class="skel skel--text" style={{ width: "60%" }} />
            <span class="skel skel--text" style={{ width: "100%", height: "2.9rem" }} />
          </div>
        </div>
        <div class="tcard__right">
          <div class="tcard__content">
            <span class="skel skel--text" style={{ width: "90%" }} />
            <span class="skel skel--text" style={{ width: "80%" }} />
            <span class="skel skel--text" style={{ width: "70%" }} />
          </div>
        </div>
      </div>
    </div>
  );
}
