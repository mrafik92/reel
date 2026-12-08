/**
 * Picture-in-picture in Reel Web for Android (#480). WebView has no Picture-in-Picture API, so the
 * shell puts its whole window in PiP and this page shows only the video there. The shell still has
 * no bridge for this (the page can't ask for PiP): it calls `window.__reelPip` with
 * `evaluateJavascript` — `state()` about once a second while it's in front, `enter()`/`exit()` as its
 * window goes in and out of PiP, `toggle()` for the PiP window's play/pause button, and `stop()` when
 * the PiP window is closed.
 *
 * `state()` answers a short string the shell parses without a JSON library:
 * `<playing 0|1>:<videoWidth>:<videoHeight>`, or "" when the page has no video worth a PiP window.
 */
import { reelShell } from "@reel/ui";

/** The minimum a `<video>` needs to be the PiP picture. */
export interface VideoLike {
  paused: boolean;
  ended: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  clientWidth: number;
  clientHeight: number;
}

/** HTMLMediaElement.HAVE_CURRENT_DATA: a frame to show. */
const HAVE_CURRENT_DATA = 2;

const hasPicture = (v: VideoLike) => v.readyState >= HAVE_CURRENT_DATA && v.videoWidth > 0 && v.videoHeight > 0;
const area = (v: VideoLike) => v.clientWidth * v.clientHeight;

/**
 * The video PiP shows: the largest one that plays, else (in PiP, after a pause) the one already
 * chosen. Hidden or muted previews never count: a video must have a frame and be laid out.
 */
export function pickVideo<V extends VideoLike>(videos: readonly V[], current?: V | null): V | null {
  const playing = videos.filter((v) => !v.paused && !v.ended && hasPicture(v) && area(v) > 0);
  if (playing.length) return playing.reduce((a, b) => (area(b) > area(a) ? b : a));
  return current && videos.includes(current) && hasPicture(current) ? current : null;
}

/** The answer to `state()`: see the module comment. */
export function stateOf(v: VideoLike | null): string {
  if (!v) return "";
  return `${!v.paused && !v.ended ? 1 : 0}:${v.videoWidth}:${v.videoHeight}`;
}

/** Marks the PiP picture (CSS in features.css: `html.shell-pip`). */
const MARK = "data-shell-pip";
const ROOT_CLASS = "shell-pip";

export interface ShellPip {
  state(): string;
  enter(): string;
  exit(): void;
  toggle(): string;
  stop(): void;
}

declare global {
  interface Window {
    __reelPip?: ShellPip;
  }
}

export function createShellPip(doc: Document = document): ShellPip {
  const root = doc.documentElement;
  let chosen: HTMLVideoElement | null = null;
  const unmark = () => doc.querySelectorAll(`[${MARK}]`).forEach((el) => el.removeAttribute(MARK));
  /** Choose the picture again; in PiP, keep the mark on it (the next episode may bring a new element). */
  const pick = () => {
    const v = pickVideo(Array.from(doc.querySelectorAll("video")), chosen?.isConnected ? chosen : null);
    if (root.classList.contains(ROOT_CLASS) && v !== chosen) {
      unmark();
      v?.setAttribute(MARK, "");
    }
    return (chosen = v);
  };
  const exit = () => {
    root.classList.remove(ROOT_CLASS);
    unmark();
  };

  return {
    state: () => stateOf(pick()),
    enter() {
      root.classList.add(ROOT_CLASS);
      const v = pick();
      unmark();
      v?.setAttribute(MARK, "");
      return stateOf(v);
    },
    exit,
    toggle() {
      const v = pick();
      if (!v) return "";
      // play() clears `paused` at once, so the answer below is already the new state.
      if (v.paused || v.ended) void v.play().catch(() => undefined);
      else v.pause();
      return stateOf(v);
    },
    stop() {
      pick()?.pause();
      exit();
    },
  };
}

/** Phones only: Android TV keeps its behaviour, and browsers never get the hook. */
export function installShellPip(): void {
  const shell = reelShell();
  if (!shell || shell.tv) return;
  window.__reelPip = createShellPip();
}
