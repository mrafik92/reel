import { For, Show, type JSX } from "solid-js";

/** Stroke icons on a 24px grid. Kept inline so the TV bundle has no icon font. */
const PATHS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  film: "M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4",
  tv: "M3 6h18v12H3zM8 21h8M12 18v3",
  search: "M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM21 21l-5.2-5.2",
  inbox: "M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6H3v-6z",
  live: "M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8",
  // YouTube's player play triangle (36px grid: 13×16, box 0.5 right of centre), scaled ×15/16 about
  // the centre: box centre x ≈ 12.47, an optical shift for the triangle's left-heavy mass. No CSS
  // nudges on top (#143).
  play: "M6.375 4.5v15L18.5625 12z",
  // The TV player's Play (#143): YouTube's triangle in its round play button, measured from the
  // owner's screenshot. At the player's 0.6 icon-to-disc ratio the disc is 40 units across: the
  // outline is 40 % × 42 % of it with its box 3.2 % right of the disc centre, like YouTube's. The
  // triangle (6.5,4.75)–(6.5,19.25)–(20.1,12) is grown by 1.1 with round corners, as YouTube's are.
  playDisc: "M5.4 4.75V19.25A1.1 1.1 0 0 0 7.02 20.22L20.62 12.97A1.1 1.1 0 0 0 20.62 11.03L7.02 3.78A1.1 1.1 0 0 0 5.4 4.75Z",
  pause: "M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z",
  // The TV player's Pause (#532): YouTube's pause bars (15.6 % of its disc wide, 12.5 % apart, 56 %
  // tall, rounded), scaled ×0.742 to `playDisc`'s height so the glyph keeps its size when toggling.
  // In the 40-unit disc: bars 4.64 wide, 3.71 apart, 16.7 tall, corner radius 1.48, centred.
  pauseDisc:
    "M6.99 3.65h1.68a1.48 1.48 0 0 1 1.48 1.48v13.74a1.48 1.48 0 0 1-1.48 1.48H6.99a1.48 1.48 0 0 1-1.48-1.48V5.13a1.48 1.48 0 0 1 1.48-1.48zM15.33 3.65h1.68a1.48 1.48 0 0 1 1.48 1.48v13.74a1.48 1.48 0 0 1-1.48 1.48h-1.68a1.48 1.48 0 0 1-1.48-1.48V5.13a1.48 1.48 0 0 1 1.48-1.48z",
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  down: "M5 9l7 7 7-7",
  replay: "M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4",
  skip: "M20 12a8 8 0 1 1-2.4-5.7M20 4v4h-4",
  restart: "M5 5v14M19 5 9 12l10 7z",
  cc: "M3 5h18v14H3zM10 10.5a2.5 2.5 0 1 0 0 3M17 10.5a2.5 2.5 0 1 0 0 3",
  // Audio & subtitles in the player (#293): a caption bubble.
  tracks: "M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-7.5L8 20.5V17H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM7 9.5h4M14 9.5h3M7 13h2M12 13h5",
  audio: "M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12",
  check: "M4.5 12.5l5 5L19.5 7",
  alert: "M12 8v5M12 16.5v.5M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  retry: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  x: "M6 6l12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.5",
  layers: "M12 3 2 8l10 5 10-5zM2 13l10 5 10-5",
  fullscreen: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  // Filled icons render with stroke-width 0, so the bar must be a shape, not a line (#143).
  next: "M5 5l10 7-10 7zM16.5 5H19v14h-2.5z",
  star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  list: "M4 6h16M4 12h16M4 18h10",
  // Three dots: the phone bottom bar's More tab (#180).
  more: "M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM19 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z",
  compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5z",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-1.7 1l-.3 2h-4l-.3-2a7 7 0 0 1-1.7-1l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-2L3 10.3l2-3.4 1.9.7a7 7 0 0 1 1.7-1l.3-2h4l.3 2a7 7 0 0 1 1.7 1l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 2z",
  logout: "M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h10",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  // Watch together (#376): two people.
  smile: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 14s1.5 2 4 2 4-2 4-2M9 9.5h.01M15 9.5h.01",
  users: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.3a6.5 6.5 0 0 1 3.5 5.7",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeoff: "M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.8M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 4.4-1M9.9 9.9a3 3 0 0 0 4.2 4.2",
  key: "M15 9a4 4 0 1 1-1.2-2.8L21 3M17 5l2 2M8.5 15.5 3 21",
  server: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  // A flag on a pole: "Report a problem" (#144).
  flag: "M5 21V4M5 4h12l-2.5 4 2.5 4H5",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  download: "M12 4v12M7 11l5 5 5-5M5 20h14",
  chip: "M7 7h10v10H7zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4",
  activity: "M3 12h4l3 8 4-16 3 8h4",
  folder: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  cast: "M3 7V5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-6M3 17.5A3.5 3.5 0 0 1 6.5 21M3 13.5a7.5 7.5 0 0 1 7.5 7.5M3 9.5A11.5 11.5 0 0 1 14.5 21",
  airplay: "M6 17H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-2M12 14.5l5 6.5H7z",
  volume: "M4 9v6h4l5 4V5L8 9zM16.5 9.5a3.5 3.5 0 0 1 0 5",
  // The volume button's loud state (#293): `volume` is the quiet one, `mute` is off.
  volumeHigh: "M4 9v6h4l5 4V5L8 9zM16.5 9.5a3.5 3.5 0 0 1 0 5M19.2 6.8a7.4 7.4 0 0 1 0 10.4",
  mute: "M4 9v6h4l5 4V5L8 9zM16.5 9.5l5 5M21.5 9.5l-5 5",
  stop: "M6.5 6.5h11v11h-11z",
  minus: "M5 12h14",
  up: "M5 15l7-7 7 7",
  quality: "M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM7.5 9.5v5M7.5 12h3M10.5 9.5v5M13.5 9.5h1.5a2.5 2.5 0 0 1 0 5h-1.5z",
  pip: "M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM12.5 12.5h6v4h-6z",
  speed: "M4.6 17.5A8.5 8.5 0 1 1 19.4 17.5M12 13.2l4-4.2M12 14.2a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  // TV search keyboard (#483).
  backspace: "M21 6H9l-6 6 6 6h12zM17 10l-4 4M13 10l4 4",
  space: "M4 10v4h16v-4",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z",
} as const;

export type IconName = keyof typeof PATHS;

/**
 * The player's solid set (#536), in the style of the TV Play/Pause (#143, #532): YouTube-like
 * filled shapes with round corners instead of thin outlines. Each glyph is a few parts on the same
 * 24px grid: `f` is filled and traced with a round-joined stroke (`w`, default 1.6) so its corners
 * come out round, `s` is a bold round-capped line (`w`, default 2.5), `e` is filled even-odd so
 * inner shapes are cut out. Only the player (and the cast remote, which shares its controls) asks
 * for these, with `solid`; everywhere else keeps the outline set.
 */
type Part = readonly ["f" | "s" | "e", string, number?];
const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const SPEAKER: Part = ["f", "M4 9.6v4.8a.9.9 0 0 0 .9.9h3.2l4.7 3.9V4.8L8.1 8.7H4.9a.9.9 0 0 0-.9.9z"];
const BUBBLE: Part = [
  "e",
  "M5 3.8h14a2.2 2.2 0 0 1 2.2 2.2v9.6a2.2 2.2 0 0 1-2.2 2.2h-6.4l-4.6 3.6v-3.6H5a2.2 2.2 0 0 1-2.2-2.2V6A2.2 2.2 0 0 1 5 3.8zM6.6 8.1a.9.9 0 0 0 0 1.8h4.2a.9.9 0 0 0 0-1.8zM13.7 8.1a.9.9 0 0 0 0 1.8h3.7a.9.9 0 0 0 0-1.8zM6.6 11.7a.9.9 0 0 0 0 1.8h2.2a.9.9 0 0 0 0-1.8zM11.7 11.7a.9.9 0 0 0 0 1.8h5.7a.9.9 0 0 0 0-1.8z",
];
const SOLID: Partial<Record<IconName, readonly Part[]>> = {
  // Play and Pause are the TV's measured glyphs, now on every screen.
  play: [["e", PATHS.playDisc]],
  pause: [["e", PATHS.pauseDisc]],
  playDisc: [["e", PATHS.playDisc]],
  pauseDisc: [["e", PATHS.pauseDisc]],
  // −10 / +30: the arc opens at the top-left (top-right), the arrowhead points into the gap, the
  // number sits in the middle (`.ptx__secs`).
  replay: [["s", "M11.4 4.4A7.6 7.6 0 1 1 4.4 12", 2.3], ["f", "M8.4 4.4 12 2.1v4.6z"]],
  skip: [["s", "M12.6 4.4A7.6 7.6 0 1 0 19.6 12", 2.3], ["f", "M15.6 4.4 12 2.1v4.6z"]],
  next: [["f", "M5.2 5.6v12.8L14.6 12z", 2.2], ["f", "M17.2 5.2h1.4v13.6h-1.4z", 1.8]],
  back: [["s", "M14.5 5.5 8 12l6.5 6.5", 2.6]],
  forward: [["s", "M9.5 5.5 16 12l-6.5 6.5", 2.6]],
  list: [["s", "M4 6.5h16M4 12h16M4 17.5h7", 2.6], ["f", "M15 14.6v5.8l4.6-2.9z"]],
  info: [
    [
      "e",
      circle(12, 12, 9.5) +
        "M12 6.4a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7zM10.85 11a.6.6 0 0 1 .6-.6h1.1a.6.6 0 0 1 .6.6v6a.6.6 0 0 1-.6.6h-1.1a.6.6 0 0 1-.6-.6z",
    ],
  ],
  tracks: [BUBBLE],
  cc: [BUBBLE],
  users: [
    ["e", circle(9, 7.6, 3.7)],
    ["f", "M2.8 19.4a6.2 6.2 0 0 1 12.4 0v.6H2.8z"],
    ["e", circle(16.8, 8.4, 2.9)],
    ["f", "M17.2 13.6a5.2 5.2 0 0 1 4.2 5.4v1h-3.6v-.6a7.6 7.6 0 0 0-2.1-5.4 5 5 0 0 1 1.5-.4z", 1.2],
  ],
  smile: [
    [
      "e",
      circle(12, 12, 9.5) +
        circle(9, 9.5, 1.4) +
        circle(15, 9.5, 1.4) +
        "M7.8 13.3h8.4a.6.6 0 0 1 .58.75 4.95 4.95 0 0 1-9.56 0 .6.6 0 0 1 .58-.75z",
    ],
  ],
  speed: [["s", "M4.6 17.6A8.5 8.5 0 1 1 19.4 17.6", 2.4], ["s", "M12 14l4.2-4.6", 2.6], ["e", circle(12, 14, 2.3)]],
  cast: [
    ["s", "M3 8.2V6.2a2.2 2.2 0 0 1 2.2-2.2h13.6A2.2 2.2 0 0 1 21 6.2v11.6a2.2 2.2 0 0 1-2.2 2.2H14.6", 2.3],
    ["s", "M3 12.6a7.4 7.4 0 0 1 7.4 7.4M3 16.4a3.6 3.6 0 0 1 3.6 3.6", 2.3],
    ["f", "M3 19v1h1a1 1 0 0 0-1-1z", 2],
  ],
  airplay: [
    ["s", "M7 17H5.2A2.2 2.2 0 0 1 3 14.8V6.2A2.2 2.2 0 0 1 5.2 4h13.6A2.2 2.2 0 0 1 21 6.2v8.6a2.2 2.2 0 0 1-2.2 2.2H17", 2.3],
    ["f", "M12 14.6l4.2 5.2H7.8z", 1.8],
  ],
  flag: [["s", "M5.5 21V4.2"], ["f", "M5.5 4.2h12.4l-3 4.3 3 4.3H5.5z", 1.8]],
  pip: [
    ["s", "M3 6.7a2.2 2.2 0 0 1 2.2-2.2h13.6A2.2 2.2 0 0 1 21 6.7v10.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.3z", 2.3],
    ["f", "M12.6 12.2h5v3.8h-5z"],
  ],
  fullscreen: [["s", "M4 9V5.6A1.6 1.6 0 0 1 5.6 4H9M15 4h3.4A1.6 1.6 0 0 1 20 5.6V9M20 15v3.4a1.6 1.6 0 0 1-1.6 1.6H15M9 20H5.6A1.6 1.6 0 0 1 4 18.4V15", 2.6]],
  quality: [
    ["s", "M3 7.2A2.2 2.2 0 0 1 5.2 5h13.6A2.2 2.2 0 0 1 21 7.2v9.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8z", 2.3],
    ["s", "M7.5 9.5v5M7.5 12h3M10.5 9.5v5M13.6 9.5h1.3a2.5 2.5 0 0 1 0 5h-1.3z", 2.1],
  ],
  volume: [SPEAKER, ["s", "M16.4 9.4a3.7 3.7 0 0 1 0 5.2", 2.3]],
  volumeHigh: [SPEAKER, ["s", "M16.4 9.4a3.7 3.7 0 0 1 0 5.2M19.1 6.7a7.5 7.5 0 0 1 0 10.6", 2.3]],
  audio: [SPEAKER, ["s", "M16.4 9.4a3.7 3.7 0 0 1 0 5.2M19.1 6.7a7.5 7.5 0 0 1 0 10.6", 2.3]],
  mute: [SPEAKER, ["s", "M16.4 9.6l4.8 4.8M21.2 9.6l-4.8 4.8", 2.4]],
};

export function Icon(props: {
  name: IconName;
  class?: string;
  size?: number | string;
  filled?: boolean;
  title?: string;
  /** The player's solid set (#536); names without a solid glyph fall back to the outline one. */
  solid?: boolean;
}): JSX.Element {
  const parts = () => (props.solid ? SOLID[props.name] : undefined);
  const filled = () => props.filled ?? (props.name === "play" || props.name === "playDisc" || props.name === "pause" || props.name === "pauseDisc" || props.name === "next" || props.name === "stop");
  const a11y = () => ({ "aria-hidden": props.title ? undefined : ("true" as const), role: props.title ? ("img" as const) : undefined });
  return (
    <Show
      when={parts()}
      fallback={
        <svg
          class={"icon" + (props.class ? " " + props.class : "")}
          viewBox="0 0 24 24"
          width={props.size ?? "1em"}
          height={props.size ?? "1em"}
          fill={filled() ? "currentColor" : "none"}
          stroke="currentColor"
          stroke-width={filled() ? 0 : 2}
          stroke-linecap="round"
          stroke-linejoin="round"
          {...a11y()}
        >
          {props.title && <title>{props.title}</title>}
          <path d={PATHS[props.name]} />
        </svg>
      }
    >
      {(list) => (
        <svg
          class={"icon icon--solid" + (props.class ? " " + props.class : "")}
          viewBox="0 0 24 24"
          width={props.size ?? "1em"}
          height={props.size ?? "1em"}
          fill="currentColor"
          {...a11y()}
        >
          {props.title && <title>{props.title}</title>}
          <For each={list()}>
            {([kind, d, w]) =>
              kind === "s" ? (
                <path d={d} fill="none" stroke="currentColor" stroke-width={w ?? 2.5} stroke-linecap="round" stroke-linejoin="round" />
              ) : kind === "f" ? (
                <path d={d} stroke="currentColor" stroke-width={w ?? 1.6} stroke-linejoin="round" />
              ) : (
                <path d={d} fill-rule="evenodd" />
              )
            }
          </For>
        </svg>
      )}
    </Show>
  );
}
