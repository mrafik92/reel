import { For, onCleanup, onMount, type JSX } from "solid-js";
import { REACTIONS, focusElement, onBack, type ReactionKind } from "@reel/ui";
import { TV } from "../../lib/mode";
import { onRoomReaction, sendReaction, type ShownReaction } from "../../lib/watch";
import { avatarColor } from "../../lib/watchText";
import { balloonPath } from "./balloonPath";
import heart from "./emoji/heart.svg";
import laugh from "./emoji/laugh.svg";
import thumbsUp from "./emoji/thumbs_up.svg";
import fire from "./emoji/fire.svg";
import party from "./emoji/party.svg";
import wow from "./emoji/wow.svg";
import shock from "./emoji/shock.svg";
import sad from "./emoji/sad.svg";
import angry from "./emoji/angry.svg";

// Watch together reactions (#524): anyone in a room sends an emoji, and it rises over the picture on
// every screen in the room like a balloon on a string. The pictures are Noto Emoji SVGs shipped with
// Reel (emoji/README.md), so the LG TV shows the same colour emoji as a phone.

export const REACTION_ART: Record<ReactionKind, { src: string; label: string }> = {
  heart: { src: heart, label: "Love" },
  laugh: { src: laugh, label: "Haha" },
  thumbs_up: { src: thumbsUp, label: "Nice" },
  fire: { src: fire, label: "Fire" },
  party: { src: party, label: "Party" },
  wow: { src: wow, label: "Wow" },
  shock: { src: shock, label: "Shock" },
  sad: { src: sad, label: "Sad" },
  angry: { src: angry, label: "Angry" },
};

/** Balloons on screen at once; the oldest goes when another comes. */
export const MAX_BALLOONS = 25;

function reducedMotion(): boolean {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * The balloons, over the picture (or over the phone's upright picture). Plain DOM nodes animated
 * with the Web Animations API (Chromium 68 has it): no reactive state per balloon, and nothing here
 * takes focus or clicks.
 */
export function ReactionSky(props: { compact?: boolean }): JSX.Element {
  let sky!: HTMLDivElement;
  const size = () => (props.compact ? 34 : TV ? 84 : 64);
  const launch = (r: ShownReaction) => {
    if (!sky || !sky.isConnected) return;
    const live = sky.children;
    while (live.length >= MAX_BALLOONS) live[0]!.remove();
    const w = sky.clientWidth || window.innerWidth;
    const h = sky.clientHeight || window.innerHeight;
    const s = size();
    const p = balloonPath(w, h, s);

    const el = document.createElement("div");
    el.className = "wt-balloon";
    el.style.left = `${p.x - s / 2}px`;
    const sway = document.createElement("div");
    sway.className = "wt-balloon__sway";
    const img = document.createElement("img");
    img.className = "wt-balloon__face";
    img.src = REACTION_ART[r.e].src;
    img.alt = "";
    img.width = s;
    img.height = s;
    img.draggable = false;
    const string = document.createElement("i");
    string.className = "wt-balloon__string";
    string.style.height = `${Math.round(s * 0.5)}px`;
    sway.appendChild(img);
    sway.appendChild(string);
    if (r.tag) {
      const tag = document.createElement("span");
      tag.className = "wt-balloon__tag";
      const dot = document.createElement("i");
      dot.style.backgroundColor = avatarColor(r.userId);
      tag.appendChild(dot);
      tag.appendChild(document.createTextNode(r.name));
      sway.appendChild(tag);
    }
    el.appendChild(sway);
    sky.appendChild(el);

    const done = () => el.remove();
    if (typeof el.animate !== "function") {
      setTimeout(done, 2500);
      return;
    }
    if (reducedMotion()) {
      el.style.bottom = `${Math.round(h * 0.18)}px`;
      el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: 2200, fill: "forwards" }).onfinish = done;
      return;
    }
    el.animate(
      [
        { transform: "translate3d(0, 40%, 0) scale(0.4)", opacity: 0 },
        { transform: "translate3d(0, 0, 0) scale(1.08)", opacity: 1, offset: 0.08 },
        { transform: "translate3d(0, -4%, 0) scale(1)", opacity: 1, offset: 0.14 },
        { opacity: 1, offset: 0.75 },
        { transform: `translate3d(${p.drift}px, ${-p.rise}px, 0) scale(0.9)`, opacity: 0 },
      ],
      { duration: p.ms, easing: "cubic-bezier(.33, 0, .4, 1)", fill: "forwards" },
    ).onfinish = done;
    sway.animate(
      [
        { transform: `translate3d(${-p.sway}px, 0, 0) rotate(-6deg)` },
        { transform: `translate3d(${p.sway}px, 0, 0) rotate(6deg)` },
      ],
      { duration: p.swayMs, direction: "alternate", iterations: Infinity, easing: "ease-in-out" },
    );
  };
  onMount(() => onCleanup(onRoomReaction(launch)));
  return <div ref={sky} class="wt-sky" classList={{ "wt-sky--compact": !!props.compact }} aria-hidden="true" />;
}

/** One emoji button; it pops when pressed. */
function EmojiButton(props: { e: ReactionKind; onSend: (e: ReactionKind, el: HTMLButtonElement) => void }): JSX.Element {
  const art = REACTION_ART[props.e];
  return (
    <button
      type="button"
      class="wt-react"
      data-reaction={props.e}
      aria-label={`React: ${art.label}`}
      title={TV ? undefined : art.label}
      onClick={(ev) => props.onSend(props.e, ev.currentTarget)}
    >
      <img src={art.src} alt="" width={32} height={32} draggable={false} />
    </button>
  );
}

function send(e: ReactionKind, el: HTMLButtonElement): void {
  sendReaction(e);
  el.classList.remove("is-pop");
  void el.offsetWidth; // restart the pop
  el.classList.add("is-pop");
}

/** A tray closes itself this long after it opened or the last reaction (TV, #524). */
export const TRAY_IDLE_MS = 4000;

/**
 * The row of nine above the control row (desktop, phones on their side, TV). It stays open for
 * several in a row. On TV it takes the remote: ← → pick, OK sends, Back closes, and it closes itself
 * 4 s after the last press; focus then goes back to React.
 */
export function ReactionTray(props: { onClose: () => void; returnTo?: () => HTMLElement | undefined }): JSX.Element {
  let tray!: HTMLDivElement;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (!TV) return;
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => props.onClose(), TRAY_IDLE_MS);
  };
  onMount(() => {
    if (TV) {
      const first = tray.querySelector<HTMLElement>(".wt-react");
      if (first) focusElement(first, { smooth: false });
    }
    arm();
    const off = onBack(() => {
      props.onClose();
      return true;
    });
    onCleanup(() => {
      off();
      if (idle) clearTimeout(idle);
      if (TV) {
        const back = props.returnTo?.();
        if (back && back.isConnected) focusElement(back, { smooth: false });
      }
    });
  });
  return (
    <div
      ref={tray}
      class="wt-tray"
      role="toolbar"
      aria-label="Send a reaction"
      data-nav-trap={TV ? "" : undefined}
      data-nav-group
      onKeyDown={(ev) => {
        arm();
        if (ev.key === "Escape" || ev.key === "Esc") {
          ev.preventDefault();
          ev.stopPropagation();
          props.onClose();
        }
      }}
    >
      <For each={REACTIONS}>
        {(e) => (
          <EmojiButton
            e={e}
            onSend={(x, el) => {
              send(x, el);
              arm();
            }}
          />
        )}
      </For>
      <span class="wt-tray__hint" aria-hidden="true">← → pick · OK send · Back close</span>
    </div>
  );
}

/** Phones held upright: the nine in a strip under the picture, one tap each. */
export function ReactionStrip(): JSX.Element {
  return (
    <div class="wt-strip" role="toolbar" aria-label="Send a reaction" data-nav-group>
      <For each={REACTIONS}>{(e) => <EmojiButton e={e} onSend={send} />}</For>
    </div>
  );
}
