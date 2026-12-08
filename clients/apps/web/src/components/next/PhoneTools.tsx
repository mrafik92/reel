import { type JSX } from "solid-js";
import { Icon } from "@reel/ui";
import { href } from "../../lib/mode";

/**
 * The right end of a phone page's top bar (#359, #514): Search, one tap from every main page now that it
 * left the bottom bar for Discover. The account lives in the bar's More sheet. Hidden on desktop and TV
 * with the bar itself.
 */
export function PhoneTools(): JSX.Element {
  return (
    <div class="phonetools">
      <a class="phonetools__btn" href={href("/search")} aria-label="Search" aria-keyshortcuts="/ Control+K Meta+K">
        <Icon name="search" />
      </a>
    </div>
  );
}

/**
 * The phone top bar of a main page without Home's logo bar (Discover, Live TV, #514): the page's name on
 * the left, Search on the right. Phones only; desktop and TV have the top navigation instead.
 */
export function PhoneBar(props: { title: string }): JSX.Element {
  return (
    <div class="phonebar">
      <span class="phonebar__title">{props.title}</span>
      <PhoneTools />
    </div>
  );
}
