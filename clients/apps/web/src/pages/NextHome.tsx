import { createResource, Match, Show, Switch, type JSX } from "solid-js";
import { loadHomeFeed } from "../api/homeFeed";
import { homeStops } from "../lib/feed";
import { TV } from "../lib/mode";
import { usePageFocus } from "../lib/focus";
import { ErrorState, FirstRun, SkeletonRow } from "../components/States";
import { ScrollRows } from "../components/next/ScrollRows";
import { TvRows } from "../components/next/TvRows";
import "../styles/next.css";

/**
 * The streaming-style Home of epic #349, behind the `next` flag (`lib/mode.ts`). On TV every row
 * takes the screen (`TvRows`); desktop and phones scroll (`ScrollRows`). Later tickets add the
 * billboard (#171) and the category tiles (#356) as stops before the rows.
 */
export default function NextHome(): JSX.Element {
  const [feed, { refetch }] = createResource(loadHomeFeed);
  let el!: HTMLDivElement;
  // The TV engine restores its own row and title; scrolling pages restore focus and scroll as usual.
  if (!TV) usePageFocus(() => !!feed() || !!feed.error, () => el);

  return (
    <div class="nexthome" classList={{ "nexthome--tv": TV }} ref={el}>
      <div class="home__phonebar">
        <span class="logo">
          <span class="logo__mark" aria-hidden="true"><i /></span>
          <span class="logo__word">reel</span>
        </span>
      </div>
      <Switch>
        <Match when={feed.error}>
          <ErrorState error={feed.error} onRetry={refetch} />
        </Match>
        <Match when={!feed()}>
          <div class="nexthome__rows" aria-busy="true" aria-label="Loading">
            <SkeletonRow count={8} />
            <SkeletonRow count={8} />
          </div>
        </Match>
        <Match when={feed()}>
          {(f) => (
            <Show when={f().rows.some((r) => r.items.length)} fallback={<FirstRun />}>
              <Show when={TV} fallback={<div class="nexthome__rows"><ScrollRows rows={f().rows.filter((r) => r.items.length)} /></div>}>
                <TvRows stops={homeStops(f())} />
              </Show>
            </Show>
          )}
        </Match>
      </Switch>
    </div>
  );
}
