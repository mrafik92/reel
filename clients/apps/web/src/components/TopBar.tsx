import { createEffect, createSignal, Index, onCleanup, onMount, Show, type JSX } from "solid-js";
import { useLocation } from "@solidjs/router";
import { Icon } from "@reel/ui";
import { MOCK, NEXT, TV, href } from "../lib/mode";
import { switchTab } from "../lib/typeTabs";
import { AccountMenu, TopMenu } from "./AccountMenu";
import { TopSourceSwitch, useSourceAvailability } from "./SourceChoice";
import { CategoryBar, type CategoryBarProps } from "./next/CategoryBar";

export interface TopBarTab {
  path: string;
  label: string;
  current: boolean;
  /** Small badge after the label (My Reel: active requests and downloads, or "!"). */
  badge?: string;
  /** Aggregate download progress drawn around the badge. */
  ring?: { progress: number; state: string };
}

export interface TopBarProps {
  tabs: TopBarTab[];
  /** Only the Home billboard runs under a see-through bar; every other page has the glass on. */
  overHero: boolean;
  searchCurrent: boolean;
  username?: string;
  settingsPath: string;
  onSignOut: () => void;
}

// A page can replace the search icon and tabs with its own name (category pages, #356): the accent bar
// and the name on the left, the logo stays on the right.
const [barTitle, setBarTitle] = createSignal<string | undefined>();

/** Show `title()` in the top bar instead of the tabs while the calling component is mounted. */
export function useTopBarTitle(title: () => string | undefined): void {
  createEffect(() => setBarTitle(title()));
  onCleanup(() => setBarTitle(undefined));
}

// A category page's genre bar (#544) in place of its name: the chips, with the name kept as the heading
// for screen readers.
const [barCats, setBarCats] = createSignal<CategoryBarProps | undefined>();

/** Show a category page's genre bar in the top bar (with `useTopBarTitle`) while the caller is mounted. */
export function useTopBarCategories(bar: () => CategoryBarProps | undefined): void {
  createEffect(() => setBarCats(bar()));
  onCleanup(() => setBarCats(undefined));
}

/**
 * The main navigation on desktop and TV (#353, A111): profile on the left, search and pill tabs in the
 * centre, the logo on the right. Phones use the bottom bar instead (CSS hides this one).
 */
export function TopBar(props: TopBarProps): JSX.Element {
  const [scrolled, setScrolled] = createSignal(false);
  onMount(() => {
    const onScroll = () => setScrolled(window.pageYOffset > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    onCleanup(() => window.removeEventListener("scroll", onScroll));
  });

  const current = () => props.tabs.find((t) => t.current);

  // The Shows and Movies tabs' source switch (#434), for people with both a library and IPTV titles.
  const loc = useLocation();
  const tab = () => switchTab(loc.pathname, NEXT);
  const available = useSourceAvailability(() => tab()?.kind);
  const sourceTab = () => (available() ? tab() : null);

  return (
    <header
      class="topbar"
      classList={{ "is-solid": !props.overHero || scrolled(), "has-title": !!barTitle(), "has-cats": !!barTitle() && !!barCats()?.chips.length }}
      data-nav-group
      data-nav-fixed
      data-nav-top
    >
      <div class="topbar__side topbar__side--start">
        <Show
          when={barTitle()}
          fallback={<AccountMenu username={props.username} settingsPath={props.settingsPath} onSignOut={props.onSignOut} />}
        >
          {(t) => (
            <>
              {/* TV has the Back key; with a mouse the page needs a way back. */}
              <Show when={!TV}>
                <button type="button" class="topbar__back" aria-label="Back" onClick={() => window.history.back()}>
                  <Icon name="back" />
                </button>
              </Show>
              <Show when={barCats()?.chips.length ? barCats() : undefined} fallback={<h1 class="topbar__title">{t()}</h1>}>
                {(c) => (
                  <>
                    <h1 class="vh">{t()}</h1>
                    <CategoryBar chips={c().chips} current={c().current} />
                  </>
                )}
              </Show>
            </>
          )}
        </Show>
      </div>

      <Show when={!barTitle()}>
        <div class="topbar__centre">
          <a
            class="topbar__search"
            href={href("/search")}
            aria-label="Search"
            aria-current={props.searchCurrent ? "page" : undefined}
            aria-keyshortcuts={TV ? undefined : "/ Control+K Meta+K"}
          >
            <Icon name="search" />
          </a>

          {/* Index, not For: the tab objects are rebuilt on every download tick, and replacing the focused
              tab's element would drop key focus to the page body. */}
          <nav class="topbar__tabs" aria-label="Main">
            <Index each={props.tabs}>
              {(t) => (
                <a class="topbar__tab" href={href(t().path)} aria-current={t().current ? "page" : undefined}>
                  {t().label}
                  <TabBadge tab={t()} />
                </a>
              )}
            </Index>
          </nav>

          {/* Narrow desktop windows only: the same tabs behind one button. Never on TV. */}
          <Show when={!TV}>
            <TopMenu
              label="Browse"
              class="topbar__browse"
              buttonClass="topbar__tab topbar__browse-btn"
              align="left"
              button={
                <>
                  <span>{current()?.label ?? "Browse"}</span>
                  <span class="topbar__caret" aria-hidden="true" />
                </>
              }
            >
              {(close) => (
                <Index each={props.tabs}>
                  {(t) => (
                    <a
                      class="topmenu__item"
                      classList={{ "is-current": t().current }}
                      role="menuitem"
                      href={href(t().path)}
                      aria-current={t().current ? "page" : undefined}
                      onClick={close}
                    >
                      <span>{t().label}</span>
                      <Show when={t().badge}>
                        <span class="topbar__badge topbar__badge--menu">{t().badge}</span>
                      </Show>
                    </a>
                  )}
                </Index>
              )}
            </TopMenu>
          </Show>
        </div>
      </Show>

      <div class="topbar__side topbar__side--end">
        {/* The sample-data tag gives its place to the source switch, which needs it at 1920 px. */}
        <Show when={MOCK && !sourceTab()}>
          <span class="topbar__tag" title="Showing built-in sample data (?mock=0 to turn off)">Sample data</span>
        </Show>
        {/* Between My Reel and the logo; Right from My Reel reaches it on TV. */}
        {/* Not keyed: moving between the tab, its categories and its browser keeps the element, and
            with it key focus after All is chosen on a browser page. */}
        <Show when={sourceTab()}>
          {(t) => <TopSourceSwitch kind={t().kind} browser={t().browser} remeasure={!!barTitle()} />}
        </Show>
        {/* Not a focus stop: Home is the first tab. */}
        <a class="topbar__brand" href={href("/")} tabindex="-1" data-nav-skip aria-label="Reel home">
          <span class="logo">
            <span class="logo__mark" aria-hidden="true"><i /></span>
            <span class="logo__word">reel</span>
          </span>
        </a>
      </div>
    </header>
  );
}

function TabBadge(props: { tab: TopBarTab }): JSX.Element {
  return (
    <Show when={props.tab.badge}>
      {(b) => (
        <span class="topbar__badge-wrap">
          <Show when={props.tab.ring}>{(r) => <MiniRing progress={r().progress} state={r().state} />}</Show>
          <span
            class="topbar__badge"
            classList={{ "topbar__badge--bad": b() === "!" }}
            aria-label={b() === "!" ? "a download failed" : `${b()} active`}
          >
            {b()}
          </span>
        </span>
      )}
    </Show>
  );
}

/** Aggregate download progress drawn around My Reel's badge. */
function MiniRing(props: { progress: number; state: string }): JSX.Element {
  const C = 2 * Math.PI * 21;
  return (
    <svg class={`topbar__ring topbar__ring--${props.state}`} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="21" class="topbar__ring-track" />
      <circle
        cx="24"
        cy="24"
        r="21"
        class="topbar__ring-arc"
        stroke-dasharray={`${C} ${C}`}
        stroke-dashoffset={C * (1 - props.progress)}
        transform="rotate(-90 24 24)"
      />
    </svg>
  );
}
