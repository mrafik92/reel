import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { focusElement } from "@reel/ui";
import { TV } from "../lib/mode";
import { api } from "../api";
import { vod } from "../api/vod";
import { forgetRowMemory } from "../lib/rowMemory";
import { TopMenu } from "./AccountMenu";
import { browserSource, choiceLabel, SOURCE_CHOICES, storeSourceChoice, sourceChoice, type SourceChoice } from "../lib/sourceChoice";
import { feedTypeOf, tabKindOf, type TabKind } from "../lib/typeTabs";
import { EmptyState } from "./States";

/**
 * The Shows and Movies tabs' All · My library · IPTV switch (#434, A143): in the top bar on desktop and
 * TV, at the top of the tab on phones. The choice lives in `lib/sourceChoice.ts`.
 */

/**
 * Change a tab's source. Every switch goes through here: the tab's TV row positions (and those of its
 * category pages) are forgotten, because positions in another list mean nothing.
 */
export function chooseSource(kind: TabKind, c: SourceChoice): void {
  if (sourceChoice(kind) === c) return;
  const type = feedTypeOf(kind);
  forgetRowMemory((key) => key === `tab:${type}` || key.indexOf(`category:${type}:`) === 0);
  storeSourceChoice(kind, c);
}

/**
 * Whether the person has both a library and IPTV titles of this kind: the switch is shown only then.
 * The same test as the browsers' own switch (a library of the kind, and a non-empty IPTV catalogue);
 * both lists are cached by the API layer. `undefined` while loading.
 */
export function useSourceAvailability(kind: Accessor<TabKind | null | undefined>): Accessor<boolean | undefined> {
  const [both] = createResource(kind, (k) =>
    Promise.all([
      api.libraries().then((ls) => ls.some((l) => l.kind === k), () => false),
      vod.categories(k === "movies" ? "movie" : "series").then((cs) => cs.some((c) => c.count > 0), () => false),
    ]).then(([lib, iptv]) => lib && iptv),
  );
  return () => (both.loading ? undefined : both());
}

/** The three segments; OK or a click selects, moving focus across them doesn't. */
export function SourceSegments(props: {
  value: SourceChoice;
  onChoose: (c: SourceChoice) => void;
  class: string;
  /** Out of the layout and the focus order: the top bar measures it while showing the menu. */
  hidden?: boolean;
  ref?: (el: HTMLDivElement) => void;
}): JSX.Element {
  return (
    <div
      ref={props.ref}
      class={`srcseg ${props.class}`}
      classList={{ "is-measuring": !!props.hidden }}
      role="group"
      aria-label="Source"
      aria-hidden={props.hidden ? "true" : undefined}
    >
      <For each={SOURCE_CHOICES}>
        {(s) => (
          <button
            type="button"
            class="srcseg__btn"
            aria-pressed={props.value === s.id}
            tabindex={props.hidden ? -1 : undefined}
            onClick={() => props.onChoose(s.id)}
          >
            {s.label}
          </button>
        )}
      </For>
    </div>
  );
}

/**
 * The switch in the top bar, between My Reel and the logo. Where its three segments don't fit (narrow
 * desktop windows) it is one button naming the choice that opens the three as a menu. On a browser page
 * (`/shows/all`) it shows what the browser shows, and All goes back to the tab, the only page that can
 * mix both sources.
 */
export function TopSourceSwitch(props: { kind: TabKind; browser: boolean; remeasure: unknown }): JSX.Element {
  const navigate = useNavigate();
  const value = (): SourceChoice => (props.browser ? browserSource(sourceChoice(props.kind), true) : sourceChoice(props.kind));
  const choose = (c: SourceChoice) => {
    chooseSource(props.kind, c);
    if (props.browser && c === "all") navigate(`/${props.kind}`);
  };

  // Fit: the segments' own width against the room between the centre and the logo, measured on mount,
  // on resize and when the centre changes (a category page's name replaces the tabs). Never on a key.
  const [compact, setCompact] = createSignal(false);
  let root!: HTMLDivElement;
  let pill: HTMLDivElement | undefined;
  const measure = () => {
    const side = root.parentElement;
    if (!side || !pill) return;
    const margins = (el: Element) => {
      const cs = getComputedStyle(el);
      return (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
    };
    let room = side.clientWidth - margins(root);
    for (let i = 0; i < side.children.length; i++) {
      const c = side.children[i] as HTMLElement;
      if (c !== root) room -= c.offsetWidth + margins(c);
    }
    setCompact(pill.offsetWidth > room);
  };
  onMount(() => {
    let raf = requestAnimationFrame(measure);
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    window.addEventListener("resize", onResize);
    const fonts = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
    if (fonts) void fonts.ready.then(onResize);
    onCleanup(() => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    });
  });
  // The centre changed (tabs ↔ a category's name): measure again once the bar has laid out.
  createEffect(on(() => props.remeasure, () => requestAnimationFrame(measure), { defer: true }));

  return (
    <div class="topsrc" ref={root}>
      <SourceSegments value={value()} onChoose={choose} class="srcseg--bar" hidden={compact()} ref={(el) => (pill = el)} />
      <Show when={compact()}>
        <TopMenu
          label={`Source: ${choiceLabel(value())}`}
          class="topsrc__menu"
          buttonClass="topbar__tab topsrc__btn"
          align="right"
          button={
            <>
              <span>{choiceLabel(value())}</span>
              <span class="topbar__caret" aria-hidden="true" />
            </>
          }
        >
          {(close) => (
            <For each={SOURCE_CHOICES}>
              {(s) => (
                <button
                  type="button"
                  class="topmenu__item"
                  classList={{ "is-current": value() === s.id }}
                  role="menuitemradio"
                  aria-checked={value() === s.id ? "true" : "false"}
                  onClick={() => {
                    close();
                    choose(s.id);
                  }}
                >
                  <span>{s.label}</span>
                </button>
              )}
            </For>
          )}
        </TopMenu>
      </Show>
    </div>
  );
}

/** Phones have no top bar: the three segments across the top of the Shows and Movies pages (#359). */
export function PhoneSourceSwitch(props: { kind: TabKind }): JSX.Element {
  return <SourceSegments value={sourceChoice(props.kind)} onChoose={(c) => chooseSource(props.kind, c)} class="srcseg--phone" />;
}

/**
 * A source with nothing of this type (#434): say so and offer the way back to All. On TV focus stays in
 * the top bar until the viewer comes down to the button.
 */
export function SourceEmpty(props: { type: "movie" | "show"; source: "library" | "iptv"; category?: string }): JSX.Element {
  const noun = () => (props.type === "show" ? "shows" : "movies");
  const where = () => (props.source === "iptv" ? "on IPTV" : "in your library");
  let btn!: HTMLButtonElement;
  // On TV the button takes focus, as the row engine would, unless the viewer is on the switch.
  onMount(() => {
    if (!TV) return;
    const raf = requestAnimationFrame(() => {
      if (!document.activeElement?.closest(".topsrc")) focusElement(btn, { smooth: false });
    });
    onCleanup(() => cancelAnimationFrame(raf));
  });
  return (
    <div class="nexthome__empty">
      <EmptyState
        title={props.category ? `No ${props.category} ${noun()} ${where()}` : `No ${noun()} ${where()}`}
        body="All puts your library and IPTV together."
      >
        <button ref={btn} type="button" class="btn btn--primary" onClick={() => chooseSource(tabKindOf(props.type), "all")}>
          <span>Show all {noun()}</span>
        </button>
      </EmptyState>
    </div>
  );
}
