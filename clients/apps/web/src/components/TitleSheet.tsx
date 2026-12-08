import { createEffect, For, Show, type JSX } from "solid-js";
import { useParams } from "@solidjs/router";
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
