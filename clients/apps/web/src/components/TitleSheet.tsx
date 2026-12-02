import { createEffect, createSignal, For, onMount, Show, type JSX } from "solid-js";
import { useNavigate, useParams } from "@solidjs/router";
import { Backdrop, Icon, Sheet } from "@reel/ui";
import { AMBIENT_W, useAmbientArt } from "../lib/ambient";
import { coverArtWidth } from "../lib/artWidth";
import { TV } from "../lib/mode";
import { outsideClick } from "../lib/outsideClick";
import { usePageFocus } from "../lib/focus";
import { useTitlePop } from "../lib/titlePop";

/** The title's id: from the pop-over when it draws this page (#173), else from the route. */
export function useTitleId(): () => string {
  const pop = useTitlePop();
  const params = useParams<{ id: string }>();
  return () => (pop ? pop.ref.id : params.id);
}

/**
 * Focus once the title has its data. As a page: restore or focus the first control (`usePageFocus`).
 * In the pop-over: tell it, and it focuses Play inside itself; the page under it keeps its own focus.
 */
export function useTitleFocus(ready: () => boolean, container: () => HTMLElement | undefined): void {
  const pop = useTitlePop();
  if (!pop) {
    usePageFocus(ready, container);
    return;
  }
  let done = false;
  createEffect(() => {
    let ok: boolean;
    try {
      ok = ready();
    } catch {
      // An errored resource throws; the error state is showing.
      ok = true;
    }
    if (done || !ok) return;
    done = true;
    pop.ready();
  });
}

/**
 * The title's frame: one glass sheet, with `head` over the lower part of its backdrop. As a page, the
 * title's art, stretched and dimmed, fills the screen behind it and ✕ goes back. In the pop-over
 * (#173) the dimmed page it was opened from is behind it instead, and ✕ closes the pop-over. TV has no
 * ✕: Back on the remote does the same. A click on the empty space around the sheet closes it too
 * (#373); phones have no such space, the sheet is full width.
 */
export function TitleSheet(props: { backdrop?: string | null; head: JSX.Element; children?: JSX.Element }): JSX.Element {
  const navigate = useNavigate();
  const pop = useTitlePop();
  const ambient = useAmbientArt(() => (pop ? null : props.backdrop));
  const close = () => {
    if (pop) pop.close();
    else if (window.history.length > 1) window.history.back();
    else navigate("/");
  };
  // The backdrop's width (#429): the image step that covers the card's art as drawn, in device pixels.
  // The art's box is read once when the sheet opens (never on a key press), so it follows the card's
  // CSS on every form factor; the art has no source until then: one request at the right width.
  let top: HTMLDivElement | undefined;
  const [artW, setArtW] = createSignal(0);
  onMount(() => {
    const art = top && top.querySelector<HTMLElement>(".tsheet__art");
    setArtW(
      coverArtWidth({
        boxW: art ? art.clientWidth : 0,
        boxH: art ? art.clientHeight : 0,
        viewportW: window.innerWidth,
        dpr: window.devicePixelRatio,
      }),
    );
  });
  // The phone layout (≤ 760 px) is full width: a tap under a short sheet must not leave the page.
  const outside = outsideClick(close, () => !window.matchMedia || !window.matchMedia("(max-width: 760px)").matches);
  return (
    <>
      <Show when={!pop}>
        <div class="title-ambient" aria-hidden="true">
          <Show when={props.backdrop}>
            <Backdrop src={ambient()} width={AMBIENT_W} class="title-ambient__art" />
          </Show>
          <div class="title-ambient__fade" />
        </div>
      </Show>
      <div class="tsheet-wrap" onMouseDown={outside.onMouseDown} onClick={outside.onClick}>
      <article class="tsheet glass">
        <Show when={!TV}>
          <button type="button" class="iconbtn tsheet__close glass" aria-label="Close" title="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </Show>
        <div ref={top} class="tsheet__top" data-nav-anchor style={{ "--nav-anchor-top": "0px" }}>
          <Backdrop src={artW() ? props.backdrop : null} width={artW()} class="tsheet__art" />
          <div class="tsheet__head">{props.head}</div>
        </div>
        {props.children}
      </article>
      </div>
    </>
  );
}

/**
 * A round action with a tooltip; on phones the label shows under it. Links when `href` is set.
 */
export function RoundAction(props: {
  icon: JSX.Element;
  label: string;
  href?: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}): JSX.Element {
  const inner = () => (
    <>
      <span class="iconbtn iconbtn--ring" aria-hidden="true">{props.icon}</span>
      <span class="tact__label">{props.label}</span>
    </>
  );
  return (
    <Show
      when={props.href}
      fallback={
        <button
          type="button"
          class="tact"
          title={props.label}
          aria-label={props.label}
          aria-pressed={props.pressed === undefined ? undefined : props.pressed}
          aria-disabled={props.disabled ? "true" : undefined}
          onClick={() => props.onClick?.()}
        >
          {inner()}
        </button>
      }
    >
      <a class="tact" href={props.href} title={props.label} aria-label={props.label}>
        {inner()}
      </a>
    </Show>
  );
}

/** The season dropdown of the episode list. A single season is plain text. */
export function SeasonPicker<V>(props: {
  seasons: { value: V; label: string }[];
  selected: V;
  onSelect: (v: V) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const current = () => props.seasons.find((s) => s.value === props.selected) ?? props.seasons[0];
  return (
    <Show when={props.seasons.length > 1} fallback={<span class="season-single" dir="auto">{current()?.label}</span>}>
      <button type="button" class="btn btn--dropdown" aria-haspopup="dialog" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(true)}>
        <span dir="auto">{current()?.label}</span>
        <Icon name="down" />
      </button>
      <Show when={open()}>
        <Sheet
          title="Seasons"
          selected={props.selected}
          options={props.seasons.map((s) => ({ value: s.value, title: s.label }))}
          onSelect={(v) => props.onSelect(v)}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
}

/** "Label: a, b, c" in the title page's side column. */
export function InfoLine(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <p class="tinfo__line">
      <span class="tinfo__key">{props.label}: </span>
      {props.children}
    </p>
  );
}

/** The full cast as text, for the About section. */
export function CastText(props: { names: string[] }): JSX.Element {
  return (
    <For each={props.names}>
      {(n, i) => (
        <>
          {i() > 0 ? ", " : ""}
          {n}
        </>
      )}
    </For>
  );
}
