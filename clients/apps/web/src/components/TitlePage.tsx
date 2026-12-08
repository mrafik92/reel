import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Backdrop, Icon, mediaUrl } from "@reel/ui";
import { coverArtWidth } from "../lib/artWidth";
import { TV } from "../lib/mode";
import { useTitlePop } from "../lib/titlePop";
import { createStepLimiter } from "../lib/rowGeometry";
import { STEP_MS, forgetGlide, glide } from "../lib/glide";
import { TITLE_PAGE, listWindow, revealOffset, titleSize, translatePx, type Direction, type Span } from "../lib/titleCard";
import { WHEEL_VISIBLE, wheelHidden, wheelScroll, wheelTop } from "../lib/titleWheel";
import { CastTile } from "./Cast";

/**
 * The title page (#481, A158): one full-screen page for every title (library, IPTV and Discover;
 * films and series), on TV, desktop and phone, as a pop-over and as a page. It replaces the TV
 * title card of #424 and the glass sheet: no card, no columns and no dividing line.
 *
 * - The picture fills the top right and fades into the page on the left and at the bottom.
 * - The header never moves: source and kind, the logo art (the title in text without one), the meta
 *   line and the ratings.
 * - Under it, the synopsis and the action wheel: four options at a time. Down / Up turn it, with
 *   the highlighted option in the second slot (`lib/titleWheel.ts`).
 * - The rows (episodes, cast, about, reviews) peek at the bottom.
 *
 * TV is a fixed stage moved by the remote: Down past the last option slides the rows up over the
 * synopsis and the wheel, and the rows column moves by transform so the focused item is fully
 * visible (`lib/titleCard.ts`); Up from the first row goes back to the wheel. Focus is real DOM focus
 * that the page moves itself (`data-nav-capture`), along a model the pages describe:
 * - `data-tc-line`: one row of focus stops (a strip, a text block that is itself focusable, a line
 *   of buttons). Up / Down go from line to line, Left / Right along a line.
 * - `data-tc-strip`: a line wider than the page; its first child (the track) slides sideways.
 *
 * Desktop and phones scroll the page the usual way. Desktop keeps the wheel (the mouse wheel over
 * it, or ▲ ▼, turns it); phones show Play full width and the other options as a row of icons
 * (CSS). A slim bar with the title stays at the top once the header has scrolled away.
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

function focusQuiet(el: HTMLElement): void {
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

interface Layout {
  rem: number;
  view: number;
  content: number;
  lines: Map<Element, Span>;
  first: Element | null;
  strips: Map<Element, { view: number; content: number; items: Map<Element, Span> }>;
}

export interface TitlePageProps {
  backdrop?: string | null;
  /** The title's logo art (TMDB); the title in text without it. */
  logo?: string | null;
  title: string;
  /** Source and kind ("IPTV · Film"), over the title. */
  eyebrow: JSX.Element;
  /** The meta line (year, runtime, genres, badges). */
  meta?: JSX.Element;
  /** The rating chips. */
  ratings?: JSX.Element;
  /** Short lines over the synopsis: a download in progress, "also in your library", a report. */
  notes?: JSX.Element;
  synopsis?: string | null;
  /** Play / Resume (and From the beginning): the wheel's first options; full width on phones. */
  play: JSX.Element;
  /** Every other option, as labelled buttons. */
  actions?: JSX.Element;
  /** Play in the slim bar once the header has scrolled away (desktop, phone). */
  barPlay?: string | null;
  /** Closes the page; without it, the pop-over closes or the browser goes back. */
  onClose?: () => void;
  /** The rows under the wheel, top to bottom. */
  children?: JSX.Element;
  /** Sheets and dialogs the page opens; they portal out of it. */
  overlays?: JSX.Element;
}

export function TitlePage(props: TitlePageProps): JSX.Element {
  const navigate = useNavigate();
  const pop = useTitlePop();
  const close = () => {
    if (props.onClose) props.onClose();
    else if (pop) pop.close();
    else if (window.history.length > 1) window.history.back();
    else navigate("/");
  };
  const m = TITLE_PAGE;

  let layer!: HTMLDivElement;
  let head!: HTMLDivElement;
  let win!: HTMLDivElement;
  let track!: HTMLDivElement;
  let rows!: HTMLDivElement;
  let content!: HTMLDivElement;

  // ---- The picture's width (#429): the image step that covers its box as drawn, in device pixels,
  // read once when the page opens (and on a resize); no source until then, so one request.
  const [artW, setArtW] = createSignal(0);
  const measureArt = () => {
    const art = layer.querySelector<HTMLElement>(".tpage__art");
    setArtW(coverArtWidth({ boxW: art ? art.clientWidth : 0, boxH: art ? art.clientHeight : 0, viewportW: window.innerWidth, dpr: window.devicePixelRatio }));
  };
  const [logoOk, setLogoOk] = createSignal(false);
  const [logoFailed, setLogoFailed] = createSignal(false);

  // ---- The wheel
  const [top, setTop] = createSignal(0);
  const [count, setCount] = createSignal(0);
  let wheelOffsets: number[] | null = null;
  const wheelItems = (): HTMLElement[] => itemsOf(track);
  const placeWheel = (t: number, focus: number, ms = STEP_MS) => {
    const items = wheelItems();
    setCount(items.length);
    if (!wheelOffsets || wheelOffsets.length !== items.length) wheelOffsets = items.map((el) => offsetIn(el, track, "y"));
    const y = wheelOffsets[t] ?? 0;
    for (let i = 0; i < items.length; i++) items[i]!.classList.toggle("is-dim", i === t && focus > t);
    if (t !== top() || ms === 0) {
      setTop(t);
      glide(track, translatePx(0, y), ms);
    }
  };
  const turnTo = (el: HTMLElement, ms = STEP_MS) => {
    const items = wheelItems();
    const i = items.indexOf(el);
    if (i < 0) return;
    placeWheel(wheelTop(i, items.length), i, ms);
  };
  const turnBy = (steps: number) => {
    const n = wheelItems().length;
    const t = wheelScroll(top(), steps, n);
    if (t === top()) return false;
    placeWheel(t, -1);
    return true;
  };
  const hidden = () => wheelHidden(top(), count());

  // ---- TV: the rows column. Measured once after a change, never on a key press that changes nothing.
  const [rowsMode, setRowsMode] = createSignal(false);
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
      const tr = line.firstElementChild as HTMLElement | null;
      if (!tr) continue;
      const items = new Map<Element, Span>();
      let end = 0;
      for (const it of itemsOf(line)) {
        const s = { start: offsetIn(it, tr, "x"), size: it.offsetWidth };
        items.set(it, s);
        end = Math.max(end, s.start + s.size);
      }
      // A windowed strip (episodes) is as wide as all of its items, mounted or not.
      end = Math.max(end, tr.scrollWidth);
      strips.set(line, { view: line.clientWidth - 2 * tr.offsetLeft, content: end, items });
    }
    lay = { rem, view: rows.clientHeight, content: content.offsetHeight, lines, first: all[0] ?? null, strips };
    return lay;
  };
  const layout = (): Layout => lay ?? measure();
  const dirty = () => {
    lay = null;
    wheelOffsets = null;
  };

  let y = 0;
  let lastStart = 0;
  const stripX = new WeakMap<Element, number>();
  /** Move the rows column (and a strip) so `el` is fully visible. */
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
    let item = strip?.items.get(el);
    if (strip && !item) {
      // Mounted after the last measure (a windowed strip moved on).
      item = { start: offsetIn(el, line.firstElementChild as HTMLElement, "x"), size: el.offsetWidth };
      strip.items.set(el, item);
    }
    if (strip && item) {
      const tr = line.firstElementChild as HTMLElement;
      const px = stripX.get(line) ?? 0;
      const first = itemsOf(line)[0] === el && item.start < 1;
      const nx = revealOffset(item, px, strip.view, strip.content, m.margin * L.rem, first);
      if (nx !== px) {
        stripX.set(line, nx);
        glide(tr, translatePx(nx, 0), ms);
      }
    }
  };
  const resetRows = (ms = STEP_MS) => {
    if (y !== 0) {
      y = 0;
      glide(content, translatePx(0, 0), ms);
    }
  };

  // ---- Focus memory (TV)
  let lastWheel: HTMLElement | null = null;
  let lastRow: HTMLElement | null = null;
  let lastFocused: HTMLElement | null = null;
  const lineMemory = new WeakMap<Element, HTMLElement>();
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
  const enterRows = (): HTMLElement | null => {
    const first = linesOf(content)[0];
    if (alive(lastRow, content) && first && first.contains(lastRow)) return lastRow;
    return first ? entryOf(first) : null;
  };
  const backToWheel = (): HTMLElement | null => {
    if (alive(lastWheel, track)) return lastWheel;
    return wheelItems()[0] ?? null;
  };

  const target = (cur: HTMLElement, dir: Direction): HTMLElement | null => {
    if (track.contains(cur)) {
      const items = wheelItems();
      const i = items.indexOf(cur);
      if (dir === "left" || dir === "right") return null;
      if (dir === "up") return i > 0 ? items[i - 1]! : null;
      return i >= 0 && i < items.length - 1 ? items[i + 1]! : enterRows();
    }
    const line = cur.closest<HTMLElement>("[data-tc-line]");
    if (!line) return enterRows();
    const items = itemsOf(line);
    const i = items.indexOf(cur);
    if (dir === "left") return i > 0 ? items[i - 1]! : null;
    if (dir === "right") return i >= 0 && i < items.length - 1 ? items[i + 1]! : null;
    const lines = linesOf(content);
    const li = lines.indexOf(line);
    if (dir === "up" && li <= 0) return backToWheel();
    const next = li < 0 ? lines[0] : lines[li + (dir === "up" ? -1 : 1)];
    return next ? entryOf(next) : null;
  };

  const focusOn = (el: HTMLElement) => {
    focusQuiet(el);
    if (!supportsPreventScroll()) {
      // Chromium 63 scrolled the hidden overflow to the element: undo it, the transforms place it.
      if (rows.scrollTop) rows.scrollTop = 0;
      if (win.scrollTop) win.scrollTop = 0;
      if (layer.scrollTop) layer.scrollTop = 0;
      const line = el.closest<HTMLElement>("[data-tc-strip]");
      if (line && line.scrollLeft) line.scrollLeft = 0;
    }
  };

  const limiter = createStepLimiter();
  const onKeyDown = (e: KeyboardEvent) => {
    const dir = DIRS[e.key] ?? CODES[e.keyCode];
    if (!dir || e.defaultPrevented) return;
    const cur = document.activeElement as HTMLElement | null;
    if (!cur) return;
    if (!TV) {
      // Desktop: Up / Down inside the wheel turn it; at its ends and everywhere else the shared
      // navigation moves on, and the page scrolls as usual.
      if (!track.contains(cur) || (dir !== "up" && dir !== "down")) return;
      const items = wheelItems();
      const i = items.indexOf(cur);
      const next = items[i + (dir === "up" ? -1 : 1)];
      if (!next) return;
      e.preventDefault();
      focusQuiet(next);
      return;
    }
    if (!layer.contains(cur)) return;
    e.preventDefault();
    if (!limiter(Date.now(), e.repeat)) return;
    const next = target(cur, dir);
    if (next && next !== cur) focusOn(next);
  };

  const onFocusIn = (e: FocusEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    if (track.contains(t)) {
      lastWheel = t;
      lastFocused = t;
      turnTo(t);
      if (TV && rowsMode()) {
        setRowsMode(false);
        resetRows();
      }
      return;
    }
    if (!TV || !content.contains(t)) return;
    lastFocused = t;
    lastRow = t;
    if (!rowsMode()) {
      // Measured again on the way in: a pop-over mounts its page before it is in the document.
      placeRows();
      lay = null;
      setRowsMode(true);
    }
    const line = t.closest<HTMLElement>("[data-tc-line]");
    if (line) lineMemory.set(line, t);
    // A Magic Remote pointer focuses what it hovers: moving the column under it would make it hover
    // the next item. The wheel moves the column for the pointer instead.
    if (document.documentElement.getAttribute("data-input") === "pointer") return;
    place(t);
  };

  const onWheelTurn = (e: WheelEvent) => {
    // Phones lay every option out (no window to turn): the page scrolls.
    if (!e.deltaY || win.scrollHeight <= win.clientHeight + 1) return;
    if (turnBy(e.deltaY > 0 ? 1 : -1)) e.preventDefault();
  };
  const onRowsWheel = (e: WheelEvent) => {
    const L = layout();
    const max = Math.max(0, L.content - L.view);
    e.preventDefault();
    if (!rowsMode() && e.deltaY > 0) {
      placeRows();
      setRowsMode(true);
      return;
    }
    const ny = Math.max(0, Math.min(max, y + (e.deltaMode === 1 ? e.deltaY * 2 * L.rem : e.deltaY)));
    if (ny === y) {
      if (e.deltaY < 0 && y === 0) setRowsMode(false);
      return;
    }
    y = ny;
    glide(content, translatePx(0, y), 0);
  };

  /** The focused item was re-rendered away (a season's episodes replaced): focus the nearest line. */
  const recover = () => {
    const a = document.activeElement;
    if ((a && a !== document.body) || !content.isConnected) return;
    const lost = lastFocused;
    if (!lost || lost.isConnected) return;
    if (!lastRow || lost !== lastRow) {
      const first = backToWheel();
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

  // ---- Desktop and phones: the slim bar once the header has scrolled away.
  const [scrolled, setScrolled] = createSignal(false);
  const onScroll = () => {
    const past = layer.scrollTop > head.offsetTop + head.offsetHeight * 0.6;
    if (past !== scrolled()) setScrolled(past);
  };

  /**
   * Where the rows sit (TV): under the header, and pushed down to peek at the bottom until entered.
   * Skipped while the page has no size (a pop-over or a loading title builds it before it is in the
   * document): measured then, the rows would cover the header (#492). False when skipped.
   */
  const placeRows = (): boolean => {
    if (!TV) return true;
    const h = layer.clientHeight;
    if (!layer.isConnected || !h || !head.offsetHeight) return false;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const rowsTop = head.offsetTop + head.offsetHeight + m.rowsGap * rem;
    const peek = Math.max(0, h - rowsTop - m.peek * rem);
    layer.style.setProperty("--tp-rows-top", `${Math.round(rowsTop)}px`);
    layer.style.setProperty("--tp-peek", `${Math.round(peek)}px`);
    return true;
  };
  /** Measure everything again: the art, the rows' place, the wheel. */
  // The rows stay hidden until placed once, so a page never shows them over the header (#492).
  const [placed, setPlaced] = createSignal(false);
  const relayout = () => {
    dirty();
    if (!placeRows()) return false;
    if (!placed()) requestAnimationFrame(() => setPlaced(true));
    measureArt();
    placeWheel(top(), wheelItems().indexOf(document.activeElement as HTMLElement), 0);
    return true;
  };

  onMount(() => {
    // Until the page has a size, try again each frame (at most two seconds' worth).
    let frames = 0;
    const settle = () => {
      if (!layer.isConnected && frames > 0) return;
      if (relayout() || ++frames > 120) return;
      requestAnimationFrame(settle);
    };
    settle();
    // Any later change of size (attached after a loading state, the logo or ratings arriving, a
    // font) moves the rows and the wheel again. ResizeObserver exists from Chromium 64.
    const RO = (window as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    const ro = RO ? new RO(() => relayout()) : null;
    ro?.observe(layer);
    ro?.observe(head);
    ro?.observe(track);
    if (TV) glide(content, translatePx(0, 0), 0);
    const onMutate = () => {
      dirty();
      setCount(wheelItems().length);
      if (TV) recover();
    };
    const mo = typeof MutationObserver === "function" ? new MutationObserver(onMutate) : null;
    const opts = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "aria-expanded", "hidden", "disabled"] };
    mo?.observe(content, opts);
    mo?.observe(track, opts);
    // The ratings (and the logo) arrive after the header: the rows sit under it.
    const ho = typeof MutationObserver === "function" ? new MutationObserver(() => relayout()) : null;
    ho?.observe(head, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    const onResize = () => {
      relayout();
      const a = document.activeElement as HTMLElement | null;
      if (a && TV && content.contains(a)) place(a, 0);
    };
    window.addEventListener("resize", onResize);
    const wheelOpts = { passive: false } as AddEventListenerOptions;
    win.addEventListener("wheel", onWheelTurn, wheelOpts);
    if (TV) rows.addEventListener("wheel", onRowsWheel, wheelOpts);
    try {
      // Text set in a web font changes height once the font arrives.
      void document.fonts?.ready.then(() => relayout());
    } catch {
      // No font loading API.
    }
    onCleanup(() => {
      mo?.disconnect();
      ho?.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
      win.removeEventListener("wheel", onWheelTurn);
      rows.removeEventListener("wheel", onRowsWheel);
      forgetGlide(content);
      forgetGlide(track);
    });
  });

  return (
    <div
      ref={layer}
      class="tpage"
      classList={{ "tpage--stage": TV, "tpage--flow": !TV, "is-rows": rowsMode(), "is-scrolled": scrolled(), "is-placed": placed() }}
      data-nav-fixed
      data-nav-scroll={TV ? undefined : "y"}
      onKeyDown={onKeyDown}
      onFocusIn={onFocusIn}
      onScroll={TV ? undefined : onScroll}
    >
      <div class="tpage__art" aria-hidden="true">
        <Backdrop src={artW() ? props.backdrop : null} width={artW()} class="tpage__img" />
        <i class="tpage__fade" />
      </div>
      <Show when={!TV}>
        <div class="tpage__bar" aria-hidden={scrolled() ? undefined : "true"}>
          <button type="button" class="iconbtn tpage__back" aria-label="Close" tabindex={scrolled() ? undefined : -1} onClick={close}>
            <Icon name="back" />
          </button>
          <b class="tpage__bar-title" dir="auto">{props.title}</b>
          <Show when={props.barPlay}>
            {(h) => (
              <a class="iconbtn tpage__bar-play" href={h()} aria-label="Play" tabindex={scrolled() ? undefined : -1}>
                <Icon name="play" />
              </a>
            )}
          </Show>
        </div>
        <button type="button" class="iconbtn tpage__close glass" aria-label="Close" title="Close" onClick={close}>
          <Icon name="x" />
        </button>
      </Show>

      <div class="tpage__head" ref={head}>
        <div class="tpage__eyebrow">{props.eyebrow}</div>
        <h1 class="tpage__mark" classList={{ "has-logo": !!props.logo && !logoFailed() }}>
          <span class={`tpage__name tpage__name--${titleSize(props.title)}`} classList={{ "is-hidden": logoOk() }} dir="auto">
            {props.title}
          </span>
          <Show when={props.logo && !logoFailed() ? props.logo : null}>
            {(src) => (
              <img
                class="tpage__logo"
                classList={{ "is-on": logoOk() }}
                src={mediaUrl(src(), 500) ?? undefined}
                alt=""
                decoding="async"
                onLoad={() => setLogoOk(true)}
                onError={() => setLogoFailed(true)}
              />
            )}
          </Show>
        </h1>
        {/* Each JSX prop is read once: reading it again would build its elements again. */}
        <div class="tpage__meta">{props.meta}</div>
        <div class="tpage__ratings">{props.ratings}</div>
      </div>

      <div class="tpage__hero">
        <div class="tpage__notes">{props.notes}</div>
        <Show when={props.synopsis}>
          <p class="tpage__syn" dir="auto">{props.synopsis}</p>
        </Show>
        <div class="tpage__wheel" data-tc-col="wheel" data-nav-capture={TV ? "up down left right" : undefined}>
          <Show when={hidden().above}>
            <button type="button" class="tpage__turn tpage__turn--up" tabindex="-1" data-nav-skip aria-label="Earlier options" onClick={() => turnBy(-1)}>
              <Icon name="up" />
            </button>
          </Show>
          <div class="tpage__window" ref={win} style={{ "--tp-visible": String(WHEEL_VISIBLE) }}>
            <div class="tpage__track" ref={track}>
              <div class="tpage__play">{props.play}</div>
              <div class="tpage__acts">{props.actions}</div>
            </div>
          </div>
          <Show when={hidden().below}>
            <button type="button" class="tpage__turn tpage__turn--down" tabindex="-1" data-nav-skip aria-label="More options" onClick={() => turnBy(1)}>
              <Icon name="down" />
              <span>{hidden().below} more</span>
            </button>
          </Show>
        </div>
      </div>

      <div class="tpage__rows" ref={rows} data-tc-col="rows" data-nav-capture={TV ? "up down left right" : undefined}>
        <div class="tpage__content" ref={content}>{props.children}</div>
      </div>
      {props.overlays}
    </div>
  );
}

/** A block of text the viewer can land on (the details), so none of it is out of reach. */
export function TcText(props: { class?: string; label?: string; children: JSX.Element }): JSX.Element {
  return (
    <section class={`tcard__text${props.class ? " " + props.class : ""}`} tabindex="0" data-focusable data-tc-line aria-label={props.label}>
      {props.children}
    </section>
  );
}

/** A titled row of the page. */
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

/** A line wider than the page (cast, season chips): Left / Right slide its track (TV) or scroll it. */
export function TcStrip(props: { class?: string; label?: string; children: JSX.Element }): JSX.Element {
  return (
    <div
      class={`tcard__strip${props.class ? " " + props.class : ""}`}
      data-tc-line
      data-tc-strip
      data-nav-scroll={TV ? undefined : "x"}
      data-nav-group
      role="group"
      aria-label={props.label}
    >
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

/** The seasons as chips; OK picks one. A single season is plain text. */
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
 * A season's episodes as a row of wide cards (#481), with the focused episode's details and its
 * Mark watched button on the line under the row. On TV the cards are placed by index and only a
 * window of 40 around focus is mounted for a long season (design doc §8); desktop and phones mount
 * them all and scroll the row. The row is entered on the episode Play would start (`initial`).
 */
export function TcEpisodeStrip(props: {
  count: number;
  initial: number;
  label: string;
  card: (i: number) => JSX.Element;
  info: (i: number) => JSX.Element;
}): JSX.Element {
  const m = TITLE_PAGE;
  const [cur, setCur] = createSignal(Math.min(Math.max(0, props.initial), Math.max(0, props.count - 1)));
  const [win, setWin] = createSignal<[number, number]>(TV ? listWindow(cur(), props.count) : [0, props.count]);
  const shown = () => {
    const [lo, hi] = win();
    const out: number[] = [];
    for (let i = lo; i < hi; i++) out.push(i);
    return out;
  };
  const onFocusIn = (e: FocusEvent) => {
    const card = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-tc-index]");
    if (!card) return;
    const i = Number(card.getAttribute("data-tc-index"));
    if (i !== cur()) setCur(i);
    if (!TV) return;
    const next = listWindow(i, props.count, win());
    if (next !== win()) setWin(next);
  };
  const step = m.episodeW + m.episodeGap;
  return (
    <div class="tpeps" onFocusIn={onFocusIn}>
      <div
        class="tcard__strip tpeps__strip"
        data-tc-line
        data-tc-strip
        data-nav-scroll={TV ? undefined : "x"}
        data-nav-group
        role="list"
        aria-label={props.label}
      >
        <div class="tcard__track tpeps__track" style={TV ? { width: `${props.count * step - m.episodeGap}rem` } : undefined}>
          <For each={shown()}>
            {(i) => (
              <div
                class="tpep"
                classList={{ "is-cur": i === cur() }}
                role="listitem"
                data-tc-index={i}
                style={TV ? { left: `${i * step}rem` } : undefined}
              >
                {props.card(i)}
              </div>
            )}
          </For>
        </div>
      </div>
      <div class="tpeps__info" data-tc-line aria-live="polite">
        {props.info(cur())}
      </div>
    </div>
  );
}

/** The page's shape while the title loads, so a title never shows another layout first. */
export function TitlePageSkeleton(): JSX.Element {
  return (
    <div class="tpage" classList={{ "tpage--stage": TV, "tpage--flow": !TV }} aria-busy="true" aria-label="Loading">
      <div class="tpage__art" aria-hidden="true"><i class="tpage__fade" /></div>
      <div class="tpage__head">
        <span class="skel skel--text" style={{ width: "8rem" }} />
        <span class="skel skel--title tpage__skel-title" />
        <span class="skel skel--text" style={{ width: "60%" }} />
      </div>
      <div class="tpage__hero">
        <span class="skel skel--text" style={{ width: "90%" }} />
        <span class="skel skel--text" style={{ width: "80%" }} />
        <span class="skel skel--text tpage__skel-btn" />
      </div>
    </div>
  );
}
