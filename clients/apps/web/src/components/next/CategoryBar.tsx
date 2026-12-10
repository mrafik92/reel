import { createEffect, For, onCleanup, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { moveFocus } from "@reel/ui";
import { CATBAR_SETTLE_MS, type BarChip } from "../../lib/categoryBar";
import { href, TV } from "../../lib/mode";

export interface CategoryBarProps {
  chips: BarChip[];
  /** The slug of the category on screen. */
  current: string;
}

/**
 * The genre bar of a category page (#544): one chip per category, the current one marked, pinned at the
 * top (the top bar on desktop and TV, the page header on phones). A switch replaces the history entry,
 * so Back still returns to Home or the tab, not through every genre tried.
 *
 * TV: Up from the first row lands on the current chip (`aria-current` in `data-nav-top`), Left / Right
 * move along the bar and the rows follow once focus rests (`CATBAR_SETTLE_MS`); OK switches at once, and
 * OK on the current chip goes down into the rows.
 */
export function CategoryBar(props: CategoryBarProps): JSX.Element {
  const navigate = useNavigate();
  let scroller!: HTMLDivElement;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (settle) clearTimeout(settle);
    settle = undefined;
  };
  onCleanup(cancel);

  const go = (c: BarChip) => {
    cancel();
    if (c.slug !== props.current) navigate(c.path, { replace: true });
  };

  // Keep the current chip in view when the page opens or switches (focus does it for key moves).
  createEffect(() => {
    const slug = props.current;
    props.chips.length;
    const el = scroller?.querySelector<HTMLElement>(`[data-slug="${cssEscape(slug)}"]`);
    if (!el) return;
    // Clear of the faded right edge (CSS: 2.5rem); a chip outside that comes to the middle.
    const pad = 64;
    const left = el.offsetLeft - pad;
    const right = el.offsetLeft + el.offsetWidth + pad - scroller.clientWidth;
    if (scroller.scrollLeft > left || scroller.scrollLeft < right) scroller.scrollLeft = el.offsetLeft - (scroller.clientWidth - el.offsetWidth) / 2;
  });

  return (
    <nav
      class="catbar"
      aria-label="Categories"
      onFocusOut={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !(e.currentTarget as HTMLElement).contains(to)) cancel();
      }}
    >
      <div class="catbar__scroller" ref={scroller} data-nav-scroll="x">
        <div class="catbar__track">
          <For each={props.chips}>
            {(c, i) => (
              <>
                <Show when={c.collection && i() > 0 && !props.chips[i() - 1]!.collection}>
                  <span class="catbar__sep" aria-hidden="true" />
                </Show>
                <a
                  class="catchip"
                  href={href(c.path)}
                  data-slug={c.slug}
                  aria-current={c.slug === props.current ? "page" : undefined}
                  onFocus={() => {
                    if (!TV) return;
                    cancel();
                    if (c.slug !== props.current) settle = setTimeout(() => go(c), CATBAR_SETTLE_MS);
                  }}
                  onClick={(e) => {
                    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    if (TV && c.slug === props.current) moveFocus("down");
                    else go(c);
                  }}
                >
                  {c.label}
                </a>
              </>
            )}
          </For>
        </div>
      </div>
    </nav>
  );
}

/** `CSS.escape` for a slug in an attribute selector (Chromium 68 has it; this keeps the mock safe). */
function cssEscape(s: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
}
