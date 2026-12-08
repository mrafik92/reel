import { createSignal, For, Show, type JSX } from "solid-js";
import { Icon, focusElement } from "@reel/ui";
import { KB_KEYS, isRtl, type KbAction, type KbLang } from "../../lib/keyboard";

export interface TvKeyboardProps {
  text: string;
  lang: KbLang;
  onKey: (a: KbAction) => void;
  onLang: () => void;
}

/**
 * The on-screen keyboard of TV Search (#483): the query line, space · delete · language, then the
 * letters six to a row. The column is a side rail (`data-nav-lateral`): Up and Down in the results
 * never land here, and Up from its top row goes to the top bar. The key last used keeps an outline
 * while focus is in the results, and Left from the results returns to it (the rail is a nav group).
 */
export function TvKeyboard(props: TvKeyboardProps): JSX.Element {
  const [last, setLast] = createSignal("");
  const rtl = () => isRtl(props.text);
  // Up from the top row: the top bar (the rail would otherwise keep Up inside itself).
  const up = (e: KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "Up" && e.keyCode !== 38) return;
    const bar = document.querySelector<HTMLElement>(".topbar__search") ?? document.querySelector<HTMLElement>(".topbar__tab");
    if (!bar) return;
    e.preventDefault();
    focusElement(bar, { smooth: false });
  };
  // Built once: a key must never be re-created under focus (the language key switches the grid).
  const key = (id: string, label: JSX.Element, action: () => void, extra: { class?: string; aria?: () => string; autofocus?: boolean; top?: boolean } = {}) => (
    <button
      type="button"
      class={"tvkb__key" + (extra.class ? " " + extra.class : "")}
      classList={{ "is-last": last() === id }}
      data-fid={"kb:" + id}
      data-autofocus={extra.autofocus ? "" : undefined}
      data-nav-capture={extra.top ? "up" : undefined}
      aria-label={extra.aria ? extra.aria() : undefined}
      onFocus={() => setLast(id)}
      onKeyDown={extra.top ? up : undefined}
      onClick={action}
    >
      {label}
    </button>
  );
  return (
    <div class="tvkb">
      <div class="tvkb__query" dir={rtl() ? "rtl" : "ltr"} role="status" aria-live="polite">
        <Icon name="search" class="tvkb__icon" />
        <Show when={props.text} fallback={<span class="tvkb__ph">Search titles, people, genres</span>}>
          <span class="tvkb__text">{props.text}</span>
          <i class="tvkb__caret" aria-hidden="true" />
        </Show>
      </div>
      <div class="tvkb__fn">
        {key("space", <Icon name="space" />, () => props.onKey("space"), { class: "tvkb__key--fn tvkb__key--space", aria: () => "Space", top: true })}
        {key("del", <Icon name="backspace" />, () => props.onKey("delete"), { class: "tvkb__key--fn", aria: () => "Delete", top: true })}
        {key(
          "lang",
          <>
            <Icon name="globe" />
            <span lang={props.lang === "en" ? "ar" : "en"}>{props.lang === "en" ? "عربي" : "ABC"}</span>
          </>,
          props.onLang,
          { class: "tvkb__key--fn tvkb__key--lang", aria: () => (props.lang === "en" ? "Arabic keyboard" : "English keyboard"), top: true },
        )}
      </div>
      <div class="tvkb__grid" classList={{ "tvkb__grid--ar": props.lang === "ar" }} dir={props.lang === "ar" ? "rtl" : "ltr"} lang={props.lang}>
        <For each={KB_KEYS[props.lang]}>{(c, i) => key(c, c, () => props.onKey({ char: c }), { autofocus: i() === 0 })}</For>
      </div>
    </div>
  );
}
