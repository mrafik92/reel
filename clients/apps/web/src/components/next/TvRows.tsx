import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Accessor, type JSX, type Signal } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { focusElement, moveFocus, onBack, onMediaKey } from "@reel/ui";
import { episodeLine, myListRefOf, resumeLabel, type FeedRow, type FeedStop, type FeedTitle } from "../../lib/feed";
import {
  TV_METRICS, cardLocalX, cardWindow, clampIndex, createStepLimiter, pageY, recallIndex, step, stopLocalY, stopWindow,
  trackX, translate, type StopKind, type TvRowMetrics,
} from "../../lib/rowGeometry";
import { SNAP_MS, STEP_MS, forgetGlide, glide } from "../../lib/glide";
import { rowMemoryOf } from "../../lib/rowMemory";

/** Focus must rest this long before the focus card requests artwork (design doc §4). */
const REST_MS = 150;
/** A key that went down and never came up (a dropped keyup) counts as released after this. */
const LOST_KEYUP_MS = 1000;
import { toPath } from "../../lib/links";
import { isMyListKey, toggleMyList } from "../../lib/mylist";
import { useColorKeys } from "../../lib/colorKeys";
import { stepAction } from "../../lib/billboard";
import { categoryHref } from "../../lib/feedWire";
import { PosterArt, PosterMarks, ProgressEdge, SeeAllArt } from "./parts";
import { FocusCard, FocusDetail } from "./FocusCard";
import { Billboard, createBillboard } from "./Billboard";
import { TvTiles } from "./Tiles";

/**
 * The TV row engine (#354, design doc §4): every row takes the screen. A page is a list of stops; Up /
 * Down snap from one to the next, and inside a row the focused title is always in the first slot while
 * the row slides under it. No scroll containers and no layout reads while moving: positions come from
 * `lib/rowGeometry.ts` and are applied as transforms (`lib/glide.ts`).
 *
 * One element takes DOM focus: the frame over the first slot of the focused row. It never moves. The
 * arrow keys it receives are handled here (`data-nav-capture`), and Up from the first stop focuses
 * the top bar's current tab (`data-nav-top`).
 */


/** What a row's slots hold: its titles, then "See all" when it has a destination. */
type Slot = { kind: "title"; title: FeedTitle } | { kind: "see_all"; href: string; row: FeedRow };

function slotCount(row: FeedRow): number {
  return row.items.length + (row.see_all ? 1 : 0);
}
function slotAt(row: FeedRow, i: number): Slot | null {
  const t = row.items[i];
  if (t) return { kind: "title", title: t };
  return i === row.items.length && row.see_all ? { kind: "see_all", href: row.see_all, row } : null;
}

const DIRS: Record<string, "up" | "down" | "left" | "right"> = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Up: "up", Down: "down", Left: "left", Right: "right",
};
const CODES: Record<number, "up" | "down" | "left" | "right"> = { 37: "left", 38: "up", 39: "right", 40: "down" };

function range(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let i = lo; i < hi; i++) out.push(i);
  return out;
}
const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Screen size in rem, read once at mount and on resize, never while moving. */
function viewport(): { w: number; h: number } {
  const root = document.documentElement;
  const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
  const bar = parseFloat(getComputedStyle(root).getPropertyValue("--topbar-h")) || 4.25;
  return { w: root.clientWidth / rem, h: window.innerHeight / rem - bar };
}

export interface TvRowsProps {
  /** The page's stops. Later pages of a feed append rows; stops already shown never change. */
  stops: FeedStop[];
  metrics?: TvRowMetrics;
  /** Called when focus gets within two stops of the last one, to load the next page of rows. */
  onNearEnd?: () => void;
  /** Which page's position to remember (default `home`). */
  memoryKey?: string;
  /**
   * Back from a lower stop jumps to the first one (Home). `false`: Back always does what it does
   * elsewhere (a category page returns to Home).
   */
  backToTop?: boolean;
  /**
   * OK on a title opens this instead of following the title's link (Discover's menu, #504). The frame
   * is the anchor to place it by; while `holding()` the row stays expanded although focus left it.
   */
  onOpen?: (t: FeedTitle, frame: HTMLElement) => void;
  holding?: () => boolean;
}

export function TvRows(props: TvRowsProps): JSX.Element {
  const m = props.metrics ?? TV_METRICS;
  const stops = () => props.stops;
  const kinds = createMemo<StopKind[]>(() => stops().map((s) => s.kind), [], { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const navigate = useNavigate();

  const memory = rowMemoryOf(props.memoryKey ?? "home");
  const [f, setF] = createSignal(clampIndex(memory.stop, stops().length));
  const stopKind = (): StopKind | undefined => kinds()[f()];

  // The billboard (#171) is a stop like a row; this engine owns its keys (Left / Right along its
  // buttons, OK presses the selected one), so its buttons are never focused themselves.
  const bbStop = stops().find((s) => s.kind === "billboard");
  const bb = bbStop && bbStop.kind === "billboard" ? createBillboard(bbStop.items, (to) => navigate(to)) : null;
  const onBillboard = () => !!bb && stopKind() === "billboard";

  // The category tiles (#356): Left / Right slide the row under the first slot, OK opens the category.
  const tilesStop = stops().find((s) => s.kind === "tiles");
  const tiles = tilesStop && tilesStop.kind === "tiles" ? tilesStop.tiles : [];
  const [tile, setTile] = createSignal(clampIndex(memory.tile, tiles.length));
  const onTiles = () => tiles.length > 0 && stopKind() === "tiles";
  const [inside, setInside] = createSignal(false);
  const [view, setView] = createSignal(viewport());

  const indices = new Map<string, Signal<number>>();
  const indexSignal = (row: FeedRow): Signal<number> => {
    let s = indices.get(row.id);
    if (!s) {
      s = createSignal(recallIndex(memory.rows, row.id, slotCount(row)));
      indices.set(row.id, s);
    }
    return s;
  };

  const focusedRow = (): FeedRow | null => {
    const s = stops()[f()];
    return s && s.kind === "row" ? s.row : null;
  };
  const current = createMemo<Slot | null>(() => {
    const row = focusedRow();
    return row ? slotAt(row, indexSignal(row)[0]()) : null;
  });

  // Moving: an arrow is down, or focus moved less than REST_MS ago. The focus card loads no artwork
  // while it is. A held key keeps it moving until the key comes up (a step every 120 ms is too close
  // to the rest time to tell a hold from a pause); LOST_KEYUP_MS covers a remote that drops the keyup.
  const [moving, setMoving] = createSignal(false);
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let held = false;
  const restAfter = (ms: number) => {
    if (restTimer) clearTimeout(restTimer);
    restTimer = setTimeout(() => {
      held = false;
      setMoving(false);
    }, ms);
  };
  const moved = () => {
    setMoving(true);
    restAfter(held ? LOST_KEYUP_MS : REST_MS);
  };
  const keyDown = () => {
    held = true;
    setMoving(true);
    restAfter(LOST_KEYUP_MS);
  };
  const keyUp = () => {
    if (!held) return;
    held = false;
    restAfter(REST_MS);
  };
  onCleanup(() => restTimer && clearTimeout(restTimer));

  const mounted = createMemo(() => {
    const [lo, hi] = stopWindow(kinds(), f(), m, view().h, inside());
    return range(lo, hi + 1);
  }, [], { equals: sameList });

  const limiter = createStepLimiter();
  let frame!: HTMLAnchorElement;
  let page!: HTMLDivElement;

  // A snap hides the detail slot until the page has landed; then it fades in.
  const [landing, setLanding] = createSignal(false);
  let landTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => landTimer && clearTimeout(landTimer));

  const snapTo = (n: number) => {
    // Entering the billboard selects Play.
    if (bb && kinds()[n] === "billboard" && f() !== n) bb.setAction(0);
    setF(n);
    memory.stop = n;
    moved();
    setLanding(true);
    if (landTimer) clearTimeout(landTimer);
    landTimer = setTimeout(() => setLanding(false), SNAP_MS);
  };

  const focusedTitle = (): FeedTitle | null => {
    if (onBillboard()) return bb!.current();
    const c = current();
    return c && c.kind === "title" ? c.title : null;
  };
  // Yellow: add to or remove from My List (A104), listed in the colour-key legend (A93).
  useColorKeys([
    // Continue watching: OK opens the title, the Play key resumes (#456).
    { key: "play", label: () => resumeLabel(focusedTitle()!), when: () => inside() && !onBillboard() && !!focusedTitle()?.resumes },
    { key: "yellow", label: "My List", when: () => inside() && !!focusedTitle() && !!myListRefOf(focusedTitle()!) },
  ]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (isMyListKey(e)) {
      if (onBillboard()) {
        e.preventDefault();
        bb!.poke();
        bb!.run("list");
        return;
      }
      const t = focusedTitle();
      const ref = t && myListRefOf(t);
      if (t && ref) {
        e.preventDefault();
        void toggleMyList(ref, t.title);
      }
      return;
    }
    if (onBillboard() && (e.key === "Enter" || e.keyCode === 13)) {
      e.preventDefault();
      bb!.poke();
      const a = bb!.actions()[bb!.action()];
      if (a) bb!.run(a.id);
      return;
    }
    if (props.onOpen && (e.key === "Enter" || e.keyCode === 13)) {
      const c = current();
      if (c?.kind === "title") {
        e.preventDefault();
        props.onOpen(c.title, frame);
        return;
      }
    }
    const dir = DIRS[e.key] ?? CODES[e.keyCode];
    if (!dir) return;
    e.preventDefault();
    keyDown();
    if (!limiter(Date.now(), e.repeat)) return;
    if (dir === "up" || dir === "down") {
      const n = step(f(), dir === "up" ? -1 : 1, stops().length);
      if (n != null) snapTo(n);
      // Up from the first stop: the top bar, on the current page's tab (else wherever the shared
      // navigation goes up to).
      else if (dir === "up") {
        const tab = document.querySelector<HTMLElement>('[data-nav-top] [aria-current="page"]');
        if (tab) focusElement(tab, { smooth: false });
        else moveFocus("up");
      }
      return;
    }
    if (onBillboard()) {
      // A press holds the rotation for a while (#442); Left from the first button and Right from the
      // last change the title, and the selected button stays where it is.
      bb!.poke();
      const a = bb!.action();
      if (dir === "left" && a === 0) bb!.go(-1);
      else if (dir === "right" && a >= bb!.actions().length - 1) bb!.go(1);
      else bb!.setAction(stepAction(a, dir === "left" ? -1 : 1, bb!.actions().length));
      return;
    }
    if (onTiles()) {
      const n = step(tile(), dir === "left" ? -1 : 1, tiles.length);
      if (n == null) return;
      setTile(n);
      memory.tile = n;
      moved();
      return;
    }
    const row = focusedRow();
    if (!row) return;
    const [idx, setIdx] = indexSignal(row);
    const n = step(idx(), dir === "left" ? -1 : 1, slotCount(row));
    if (n == null) return;
    setIdx(n);
    memory.rows.set(row.id, n);
    moved();
  };

  createEffect(() => glide(page, translate(0, pageY(kinds(), f(), m)), SNAP_MS));
  // The next page of rows loads while the viewer is still two rows away from the end.
  createEffect(() => {
    if (props.onNearEnd && f() >= stops().length - 3) props.onNearEnd();
  });

  onMount(() => {
    const onResize = () => setView(viewport());
    window.addEventListener("resize", onResize);
    // Back from a row: the top of the page. At the top: whatever Back does there today.
    const offBack = onBack(() => {
      if (props.backToTop === false || !inside() || f() === 0) return false;
      snapTo(0);
      return true;
    });
    // The Play key plays the focused title from any row.
    const offMedia = onMediaKey((k) => {
      if (!inside() || (k !== "play" && k !== "playpause")) return;
      if (onBillboard()) {
        const t = bb!.current();
        if (t) navigate(toPath(t.play_href));
        return;
      }
      const c = current();
      if (c?.kind === "title") navigate(toPath(c.title.play_href));
    });
    // Focus the page, unless the viewer is on the top bar's source switch (#434) or a category page's
    // genre bar (#544): the page reloaded under it, and focus comes down when they leave the bar.
    const raf = requestAnimationFrame(() => {
      if (!document.activeElement?.closest(".topsrc, .catbar")) focusElement(frame, { smooth: false });
    });
    onCleanup(() => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      offBack();
      offMedia();
    });
  });

  const label = () => {
    if (onTiles()) return tiles[tile()]?.browser ? tiles[tile()]!.label : `${tiles[tile()]?.label ?? ""}, category`;
    if (onBillboard()) {
      const t = bb!.current();
      const a = bb!.actions()[bb!.action()];
      return t ? `${t.title}, ${a ? (a.id === "list" ? (bb!.inList(t) ? "Remove from My List" : "Add to My List") : a.label) : ""}, featured` : "";
    }
    const c = current();
    if (!c) return "";
    const row = focusedRow();
    const name = c.kind === "title" ? [c.title.title, episodeLine(c.title)].filter(Boolean).join(", ") : `See all ${c.row.title}`;
    return `${name}${row ? `, ${row.title}` : ""}`;
  };

  return (
    <div
      class="tvhome"
      classList={{ "is-inside": inside(), "is-row": !!focusedRow(), "is-bb": onBillboard() }}
      data-nav-fixed
      style={{
        "--tv-gutter": `${m.gutter}rem`,
        "--tv-pw": `${m.posterW}rem`,
        "--tv-ph": `${m.posterH}rem`,
        "--tv-cw": `${m.cardW}rem`,
        "--tv-head": `${m.head}rem`,
        "--tv-anchor": `${m.anchor.row}rem`,
        "--tv-detail": `${m.detailH}rem`,
      }}
    >
      <div class="tvhome__page" ref={page}>
        <For each={mounted()}>
          {(s) => {
            const stop = stops()[s]!;
            if (stop.kind === "billboard" && bb)
              return (
                <TvPlaced class="tvstop tvstop--bb" s={s} f={f} inside={inside} kinds={kinds} m={m}>
                  <Billboard state={bb} tv focused={() => inside() && onBillboard()} visible={() => stopKind() === "billboard"} />
                </TvPlaced>
              );
            if (stop.kind === "tiles")
              return (
                <TvPlaced class="tvstop tvstop--tiles" s={s} f={f} inside={inside} kinds={kinds} m={m}>
                  <TvTiles tiles={stop.tiles} index={tile} focused={() => inside() && onTiles()} />
                </TvPlaced>
              );
            return stop.kind === "row" ? (
              <TvRow row={stop.row} s={s} f={f} inside={inside} index={indexSignal(stop.row)[0]} kinds={kinds} m={m} viewW={() => view().w} />
            ) : null;
          }}
        </For>
      </div>
      {/* `tabindex`: the frame stays focusable when its slot has no link (the billboard's My List,
          #442); an `<a>` without `href` isn't, and Chromium would drop focus to the page. */}
      <a
        ref={frame}
        class="tvfocus"
        tabindex={0}
        href={(() => {
          if (onBillboard()) return bb!.actions()[bb!.action()]?.href;
          if (onTiles()) return tiles[tile()] ? tiles[tile()]!.href ?? categoryHref(tiles[tile()]!.slug) : undefined;
          const c = current();
          return c ? (c.kind === "title" ? c.title.href : c.href) : undefined;
        })()}
        aria-label={label()}
        data-nav-capture="up down left right"
        onKeyDown={onKeyDown}
        onKeyUp={keyUp}
        onFocus={() => setInside(true)}
        onClick={(e) => {
          const c = current();
          if (!props.onOpen || c?.kind !== "title") return;
          e.preventDefault();
          props.onOpen(c.title, frame);
        }}
        onBlur={() => {
          if (!props.holding?.()) setInside(false);
          keyUp();
        }}
      >
        <FocusCard slot={current} moving={moving} />
      </a>
      <Show when={focusedRow()}>
        <FocusDetail slot={current} landing={landing} />
      </Show>
    </div>
  );
}

/** A stop that isn't a row (billboard, tiles), placed and snapped like one. */
function TvPlaced(p: { class: string; s: number; f: Accessor<number>; inside: Accessor<boolean>; kinds: Accessor<StopKind[]>; m: TvRowMetrics; children: JSX.Element }): JSX.Element {
  let el!: HTMLElement;
  createEffect(() => glide(el, translate(0, stopLocalY(p.kinds(), p.s, p.f(), p.m, p.inside())), SNAP_MS));
  onCleanup(() => forgetGlide(el));
  return (
    <section ref={el} class={p.class}>
      {p.children}
    </section>
  );
}

interface TvRowProps {
  row: FeedRow;
  s: number;
  f: Accessor<number>;
  inside: Accessor<boolean>;
  index: Accessor<number>;
  kinds: Accessor<StopKind[]>;
  m: TvRowMetrics;
  viewW: Accessor<number>;
}

function TvRow(p: TvRowProps): JSX.Element {
  let section!: HTMLElement;
  let track!: HTMLDivElement;
  const count = slotCount(p.row);
  // The first slot is the focus card's only while this row has focus.
  const expanded = () => p.inside() && p.f() === p.s;
  const cards = createMemo(() => {
    const [lo, hi] = cardWindow(p.index(), count, p.m, p.viewW(), expanded());
    return range(lo, hi);
  }, [], { equals: sameList });

  createEffect(() => glide(section, translate(0, stopLocalY(p.kinds(), p.s, p.f(), p.m, p.inside())), SNAP_MS));
  createEffect(() => glide(track, translate(trackX(p.index(), p.m), 0), STEP_MS));
  onCleanup(() => {
    forgetGlide(section);
    forgetGlide(track);
  });

  return (
    <section ref={section} class="tvrow" classList={{ "is-dim": p.inside() && p.s === p.f() + 1 && p.kinds()[p.f()] === "row", "is-focused": expanded() }} aria-label={p.row.title}>
      <h2 class="tvrow__title">{p.row.title}</h2>
      <div ref={track} class="tvrow__track">
        <For each={cards()}>{(i) => <TvCard row={p.row} i={i} index={p.index} expanded={expanded} m={p.m} />}</For>
      </div>
    </section>
  );
}

function TvCard(p: { row: FeedRow; i: number; index: Accessor<number>; expanded: Accessor<boolean>; m: TvRowMetrics }): JSX.Element {
  let el!: HTMLAnchorElement;
  const slot = slotAt(p.row, p.i);
  createEffect(() => glide(el, translate(cardLocalX(p.i, p.index(), p.m, p.expanded()), 0), STEP_MS));
  onCleanup(() => forgetGlide(el));
  return (
    <a
      ref={el}
      class="tvcard"
      classList={{ "is-prev": p.expanded() && p.i < p.index(), "tvcard--seeall": slot?.kind === "see_all" }}
      href={slot ? (slot.kind === "title" ? slot.title.href : slot.href) : undefined}
      tabindex="-1"
      aria-hidden="true"
    >
      <Show when={slot?.kind === "title" && slot.title} fallback={<SeeAllArt title={p.row.title} />}>
        {(t) => (
          <>
            <PosterArt title={t()} />
            <PosterMarks title={t()} />
            <ProgressEdge title={t()} />
          </>
        )}
      </Show>
    </a>
  );
}

export type { Slot as TvSlot };
