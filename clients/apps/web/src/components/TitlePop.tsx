import { lazy, Match, onCleanup, onMount, Suspense, Switch, untrack, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { useLocation, useNavigate } from "@solidjs/router";
import { focusElement, focusFirst, onBack, overlayMount } from "@reel/ui";
import { HASH_ROUTING, TV, href } from "../lib/mode";
import { previewTarget } from "../lib/preview";
import { POP_DEPTH, TitlePopContext, baseUrl, popOf, titlePath, type TitlePopApi, type TitleRef } from "../lib/titlePop";
import Item from "../pages/Item";

const VodMovie = lazy(() => import("../pages/VodMovie"));
const VodSeries = lazy(() => import("../pages/VodSeries"));

/** The card a pop-over was opened from, per page under it: closing focuses it again. */
interface Opener {
  el: HTMLElement | null;
  fid?: string;
  /** The first title opened from the page (a title inside the pop-over can open another). */
  title: TitleRef;
}
const openers = new Map<string, Opener>();

/** What had focus when the pop-over opened: the card, or the tile a preview card belongs to. */
function captureOpener(title: TitleRef): Opener | null {
  let el = document.activeElement as HTMLElement | null;
  if (el && el.closest && el.closest(".preview")) el = previewTarget()?.el ?? null;
  if (!el || el === document.body || !el.closest || el.closest("[data-title-pop]") || el.closest("[data-nav-trap]")) return null;
  const fid = el.closest("[data-fid]")?.getAttribute("data-fid") ?? undefined;
  return { el, fid, title };
}

/** The address the browser shows now. The router's location can still hold the old one while it disposes. */
function addressNow(): { pathname: string; search: string } {
  if (!HASH_ROUTING) return { pathname: window.location.pathname, search: window.location.search };
  const h = window.location.hash.slice(1).split("#")[0]!;
  const q = h.indexOf("?");
  return q < 0 ? { pathname: h || "/", search: "" } : { pathname: h.slice(0, q) || "/", search: h.slice(q) };
}

/** A focusable link to the title in the page (the TV rows draw unfocusable copies of it too). */
function linkTo(title: TitleRef, scope: ParentNode): HTMLElement | null {
  const links = scope.querySelectorAll<HTMLElement>(`a[href="${href(titlePath(title)).replace(/"/g, "")}"]`);
  for (let i = 0; i < links.length; i++) {
    const a = links[i]!;
    if (a.getAttribute("tabindex") !== "-1" && !a.closest("[aria-hidden='true']")) return a;
  }
  return null;
}

/**
 * Back to the card that opened the pop-over, without scrolling the page or moving its rows. Opened
 * from a link or a reload, nothing opened it: a card for the same title, brought into view, if any.
 */
function restoreFocus(o: Opener | undefined, title: TitleRef): void {
  const main = document.querySelector("main");
  if (!main) return;
  let el: HTMLElement | null = o?.el && o.el.isConnected ? o.el : null;
  if (!el && o?.fid) el = main.querySelector<HTMLElement>(`[data-fid="${o.fid.replace(/"/g, "")}"]`);
  if (!el) el = linkTo(o ? o.title : title, main);
  if (!el) {
    focusFirst(main);
    return;
  }
  if (!o) {
    focusElement(el, { smooth: false });
    return;
  }
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

/**
 * A title's details over the page it was opened from (#173, A118). The shell renders this while the
 * address is a browse page with `?title=`; the page under it stays mounted. The title pages render
 * inside unchanged, reading the title from `TitlePopContext` instead of the route.
 *
 * Focus is trapped: spatial navigation stays inside (`data-nav-trap`), and focus that lands on the
 * page behind (a page restoring its own focus, Tab) is put back. Back, Escape, ✕ and a click on the
 * empty space close it; closing returns focus to the card that opened it.
 */
export function TitlePop(props: { title: TitleRef }): JSX.Element {
  const loc = useLocation<Record<string, unknown> | undefined>();
  const navigate = useNavigate();
  const title = props.title;
  const base = untrack(() => baseUrl(loc));
  const basePath = untrack(() => loc.pathname);
  const opened = captureOpener(title);
  if (opened) openers.set(base, opened);

  let root!: HTMLDivElement;
  let panel!: HTMLDivElement;
  let last: HTMLElement | null = null;

  const close = () => {
    const depth = Number(loc.state?.[POP_DEPTH]) || 0;
    // Back past every pop-over entry over this page; a pop-over opened from a link or a reload has
    // nothing to go back to, so the page replaces it.
    if (depth > 0 && window.history.length > depth) window.history.go(-depth);
    else navigate(base, { replace: true, scroll: false });
  };

  const api: TitlePopApi = {
    ref: title,
    close,
    ready() {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!root.isConnected) return;
          const a = document.activeElement as HTMLElement | null;
          // The viewer already moved, or opened a sheet from the pop-over.
          if (a && a !== panel && a.closest && a.closest("[data-nav-trap]")) return;
          focusFirst(panel);
        }),
      );
    },
  };

  onMount(() => {
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || !t.closest) return;
      if (root.contains(t)) {
        last = t;
        return;
      }
      // Another dialog over this one (a picker, the trailer), or a toast.
      if (t.closest("[data-nav-trap]") || t.closest(".toaster")) return;
      const back = last && last.isConnected ? last : panel;
      try {
        back.focus({ preventScroll: true });
      } catch {
        back.focus();
      }
    };
    document.addEventListener("focusin", onFocusIn);
    const offBack = onBack(() => {
      close();
      return true;
    });
    try {
      panel.focus({ preventScroll: true });
    } catch {
      panel.focus();
    }
    onCleanup(() => {
      document.removeEventListener("focusin", onFocusIn);
      offBack();
      // Closed (the page is still here, with no title over it): focus the card again. Leaving for
      // another page or title needs nothing; a pop-over that is coming back keeps the opener. A frame
      // later, once the router has written the new address.
      requestAnimationFrame(() => {
        const now = addressNow();
        if (now.pathname !== basePath || popOf(now) || document.querySelector("[data-title-pop]")) return;
        const o = openers.get(base);
        openers.delete(base);
        restoreFocus(o, title);
      });
    });
  });

  return (
    <Portal mount={overlayMount()}>
      <div
        ref={root}
        class="tpop"
        data-title-pop
        data-nav-trap
        data-nav-fixed
        role="dialog"
        aria-modal="true"
        aria-label="Title details"
      >
        <div class="tpop__scrim" aria-hidden="true" />
        {/* On TV the title card fits the screen and moves its own right column (#424): nothing scrolls. */}
        <div
          ref={panel}
          class="tpop__scroll"
          tabindex="-1"
          data-nav-scroll={TV ? undefined : "y"}
          data-nav-anchors={TV ? undefined : ""}
        >
          <TitlePopContext.Provider value={api}>
            <Suspense>
              <Switch>
                <Match when={title.kind === "item"}>
                  <Item />
                </Match>
                <Match when={title.kind === "movie"}>
                  <VodMovie />
                </Match>
                <Match when={title.kind === "series"}>
                  <VodSeries />
                </Match>
              </Switch>
            </Suspense>
          </TitlePopContext.Provider>
        </div>
      </div>
    </Portal>
  );
}
