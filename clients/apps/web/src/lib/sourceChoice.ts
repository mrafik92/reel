/**
 * The Shows and Movies tabs' source switch, All · My library · IPTV (#434, A143): one choice per tab,
 * shared by the top bar, the tab pages, their category pages and the library / IPTV browsers at
 * `/shows/all` and `/movies/all`, so the two switches can never disagree.
 *
 * Stored in `localStorage` under the browsers' existing key (`reel.source.{movies|shows}`, which held
 * `library` or `iptv` before #434): one source of truth, no migration, it survives a reload, and a
 * remembered browser choice carries over. The browser has two states and the tab three; `browserSource`
 * maps All to what the browser showed by default before (the library, or IPTV with no library).
 */
import { createSignal, type Accessor, type Setter } from "solid-js";
import type { TabKind } from "./typeTabs";

export type SourceChoice = "all" | "library" | "iptv";
export type BrowserSource = Exclude<SourceChoice, "all">;

export const SOURCE_CHOICES: readonly { id: SourceChoice; label: string }[] = [
  { id: "all", label: "All" },
  { id: "library", label: "My library" },
  { id: "iptv", label: "IPTV" },
];

export const choiceLabel = (c: SourceChoice): string => SOURCE_CHOICES.find((s) => s.id === c)!.label;

const KEY = (k: TabKind) => `reel.source.${k}`;

export function parseChoice(v: string | null | undefined): SourceChoice | undefined {
  return v === "all" || v === "library" || v === "iptv" ? v : undefined;
}

function read(kind: TabKind): SourceChoice {
  try {
    return parseChoice(localStorage.getItem(KEY(kind))) ?? "all";
  } catch {
    return "all";
  }
}

const signals = new Map<TabKind, [Accessor<SourceChoice>, Setter<SourceChoice>]>();
function signalOf(kind: TabKind): [Accessor<SourceChoice>, Setter<SourceChoice>] {
  let s = signals.get(kind);
  if (!s) {
    s = createSignal<SourceChoice>(read(kind));
    signals.set(kind, s);
  }
  return s;
}

/** The tab's choice, reactive. */
export function sourceChoice(kind: TabKind): SourceChoice {
  return signalOf(kind)[0]();
}

/**
 * Store a choice. Use `chooseSource` (`components/SourceChoice.tsx`) from the UI: it also forgets the
 * tab's TV row positions, which mean nothing in another list.
 */
export function storeSourceChoice(kind: TabKind, c: SourceChoice): void {
  try {
    localStorage.setItem(KEY(kind), c);
  } catch {
    /* storage disabled: the choice lasts until the page is reloaded */
  }
  signalOf(kind)[1](c);
}

/**
 * What the tab's feed asks for. The switch is shown only to people with both sources (`available`);
 * without it a choice left from earlier must not hide the one source they have. While availability is
 * still loading the stored choice is used, so the page doesn't load twice.
 */
export function feedSource(choice: SourceChoice, available: boolean | undefined): SourceChoice {
  return available === false ? "all" : choice;
}

/**
 * What the browser at `/shows/all` shows for a choice: All is the browser's default, the library, or
 * IPTV when the person has no library of that kind.
 */
export function browserSource(choice: SourceChoice, hasLibrary: boolean): BrowserSource {
  if (choice !== "all") return choice;
  return hasLibrary ? "library" : "iptv";
}
