import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js";
import { PosterCard, episodeCode, focusElement, formatRuntime, onBack, type ItemSummary } from "@reel/ui";
import type { DiscoverCard, PersonHit } from "../../api";
import type { VodCard as VodHit } from "../../api/vod";
import { feedApi } from "../../api/feed";
import { fromWireFeed } from "../../lib/feedWire";
import type { FeedTitle } from "../../lib/feed";
import { itemHref } from "../../lib/links";
import { href, NEXT } from "../../lib/mode";
import { browserPath } from "../../lib/typeTabs";
import { itemActivity } from "../../lib/downloads";
import { recentSearches } from "../../lib/recent";
import { applyKey, loadKbLang, saveKbLang, type KbAction, type KbLang } from "../../lib/keyboard";
import { EmptyState, ErrorState } from "../States";
import { DiscoverTile } from "../Discover";
import { VodCard } from "../vod/VodCard";
import { PosterArt } from "../next/parts";
import { TvKeyboard } from "./TvKeyboard";

/** What the Search page knows, shared by its TV layout and the phone/desktop one. */
export interface SearchModel {
  q: Accessor<string>;
  typed: Accessor<string>;
  /** Replace the text and search for it as you type. */
  setText: (v: string) => void;
  /** Search for this text straight away (a recent search). */
  commit: (s: string) => void;
  lib: Accessor<ItemSummary[]>;
  eps: Accessor<ItemSummary[]>;
  people: Accessor<PersonHit[]>;
  disc: Accessor<DiscoverCard[]>;
  vodHits: Accessor<VodHit[]>;
  peopleFirst: Accessor<boolean>;
  settled: Accessor<boolean>;
  anything: Accessor<boolean>;
  stale: Accessor<boolean>;
  error: Accessor<unknown>;
  tmdbOff: Accessor<boolean>;
  retry: () => void;
  genres: Accessor<{ name: string; count: number }[] | undefined>;
  openDiscover: (c: DiscoverCard) => void;
  onResultsClick: (e: MouseEvent) => void;
  personTile: (p: PersonHit) => JSX.Element;
}

interface Info {
  title: string;
  bits: string[];
}

const kindLabel = (k: string) => (k === "show" || k === "series" || k === "tv" ? "Show" : k === "episode" ? "Episode" : "Movie");
const clean = (bits: (string | number | null | undefined)[]) => bits.filter((b) => b != null && b !== "").map(String);

const itemInfo = (it: ItemSummary): Info =>
  it.kind === "episode"
    ? { title: it.title, bits: clean([it.series ? it.series.title : null, episodeCode(it), formatRuntime(it.runtime_s)]) }
    : {
        title: it.title,
        bits: clean([kindLabel(it.kind), (it.genres || [])[0], it.year, it.kind === "movie" ? formatRuntime(it.runtime_s) : null, "In your library"]),
      };
const vodInfo = (v: VodHit): Info => ({ title: v.title, bits: clean([kindLabel(v.kind), (v.genres || [])[0], v.year, "On IPTV"]) });
const discInfo = (c: DiscoverCard): Info => ({
  title: c.title,
  bits: clean([kindLabel(c.media_type), c.year, c.vote_average ? `TMDB ${c.vote_average.toFixed(1)}` : null, c.status === "available" ? "In your library" : "Not in your library"]),
});
const feedInfo = (t: FeedTitle): Info => ({
  title: t.title,
  bits: clean([kindLabel(t.kind), t.genres[0], t.year, t.kind === "movie" ? formatRuntime(t.runtime_s) : null, t.source === "iptv" ? "On IPTV" : null]),
});

/**
 * Search on TV (#483): the on-screen keyboard on the left with recent searches and genres under it,
 * the results on the right in a grid that scrolls on its own. No real text box is ever focused, so
 * the TV's keyboard never opens. Right/Left cross between the two; Up/Down stay on their side; Back
 * from the results returns to the keyboard. Phone and desktop keep the text box (pages/Search.tsx).
 */
export function TvSearch(props: { m: SearchModel; ref: (el: HTMLDivElement) => void }): JSX.Element {
  const m = props.m;
  const [lang, setLang] = createSignal<KbLang>(loadKbLang());
  const [info, setInfo] = createSignal<Info | null>(null);
  let left!: HTMLDivElement;
  let results!: HTMLDivElement;

  const press = (a: KbAction) => m.setText(applyKey(m.q(), a));
  const toggleLang = () => {
    const l: KbLang = lang() === "en" ? "ar" : "en";
    setLang(l);
    saveKbLang(l);
  };
  const focusKeyboard = () => {
    const k = left.querySelector<HTMLElement>(".tvkb__key.is-last") ?? left.querySelector<HTMLElement>("[data-autofocus]");
    if (k) focusElement(k, { smooth: false });
  };
  // A new search starts at the top of the results, with nothing described under them.
  createEffect(() => {
    m.typed();
    setInfo(null);
    if (results) results.scrollTop = 0;
  });

  onMount(() => {
    const mine = (el: Element | null) => !!el && (left.contains(el) || results.contains(el));
    // Back: from the results to the keyboard. A real keyboard's Backspace (which the remote layer
    // reads as Back) deletes a letter instead while there is text.
    const offBack = onBack(() => {
      const a = document.activeElement;
      if (!mine(a)) return false;
      const ev = (window as unknown as { event?: KeyboardEvent }).event;
      if (ev && ev.key === "Backspace" && m.q()) {
        press("delete");
        return true;
      }
      if (results.contains(a)) {
        focusKeyboard();
        return true;
      }
      return false;
    });
    // Typing on a real keyboard, or the remote's number keys, goes into the search too.
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || !e.key || e.key.length !== 1) return;
      if (!mine(document.activeElement) && document.activeElement !== document.body) return;
      e.preventDefault();
      press(e.key === " " ? "space" : { char: e.key.toLowerCase() });
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => {
      offBack();
      document.removeEventListener("keydown", onKey);
    });
  });

  const cell = (i: Info, child: JSX.Element) => (
    <div class="tvs__cell" onFocusIn={() => setInfo(i)}>
      {child}
    </div>
  );
  const titleCount = () => {
    const bits: string[] = [];
    if (m.lib().length) bits.push(`${m.lib().length} in your library`);
    if (m.vodHits().length) bits.push(`${m.vodHits().length} on IPTV`);
    return bits.join(" · ");
  };
  const peopleSection = () => (
    <Show when={m.people().length}>
      <Section title="People" class="tvs__section--people">
        <For each={m.people()}>{(p) => cell({ title: p.name, bits: clean([p.in_library_count ? `${p.in_library_count} in your library` : p.known_for_department]) }, m.personTile(p))}</For>
      </Section>
    </Show>
  );

  return (
    <div class="page search tvs" ref={props.ref}>
      <div class="tvs__left" ref={left} data-nav-lateral data-nav-group>
        <TvKeyboard text={m.q()} lang={lang()} onKey={press} onLang={toggleLang} />
        <div class="tvs__side" data-nav-scroll="y">
          <Show when={!m.typed() && recentSearches().length}>
            <p class="tvs__eyebrow">Recent searches</p>
            <For each={recentSearches().slice(0, 4)}>
              {(s) => (
                <button type="button" class="tvs__link" onClick={() => m.commit(s)}>
                  <span class="tvs__clock" aria-hidden="true" />
                  {s}
                </button>
              )}
            </For>
          </Show>
          <Show when={(m.genres() || []).length}>
            <p class="tvs__eyebrow">Genres</p>
            <For each={(m.genres() || []).slice(0, 14)}>
              {(g) => (
                <a class="tvs__link" href={href(browserPath("movies", `genre=${encodeURIComponent(g.name)}`, NEXT))}>
                  {g.name}
                </a>
              )}
            </For>
          </Show>
        </div>
      </div>

      <div class="tvs__right">
        <div class="tvs__scroll" ref={results} data-nav-scroll="y" data-nav-group onClick={m.onResultsClick}>
          <Show when={!m.typed()}>
            <Recommended onInfo={setInfo} />
          </Show>
          <Show when={m.error() && m.typed()}>
            <ErrorState error={m.error()} onRetry={m.retry} />
          </Show>
          <Show when={m.typed() && !m.error()}>
            <div class="tvs__results" classList={{ "is-stale": m.stale() }}>
              <Show when={m.lib().length || m.vodHits().length}>
                <Section title="Titles" sub={titleCount()}>
                  <For each={m.lib()}>{(it) => cell(itemInfo(it), <PosterCard item={it} href={itemHref(it)} activity={itemActivity(it.id)} />)}</For>
                  <For each={m.vodHits()}>{(v) => cell(vodInfo(v), <VodCard card={v} />)}</For>
                </Section>
              </Show>
              <Show when={m.peopleFirst()}>{peopleSection()}</Show>
              <Show when={m.eps().length}>
                <Section title="Episodes" class="tvs__section--episodes">
                  <For each={m.eps()}>{(it) => cell(itemInfo(it), <PosterCard item={it} variant="landscape" href={itemHref(it)} subtitle={episodeCode(it)} />)}</For>
                </Section>
              </Show>
              <Show when={m.disc().length}>
                <Section title="Not in your library" sub="Open one to add it">
                  <For each={m.disc()}>{(c) => cell(discInfo(c), <DiscoverTile card={c} onOpen={m.openDiscover} />)}</For>
                </Section>
              </Show>
              <Show when={!m.peopleFirst()}>{peopleSection()}</Show>
              <Show when={m.settled() && !m.anything()}>
                <EmptyState title="Nothing matches that" body="Check the spelling, or try a shorter part of the title or name." />
              </Show>
              <Show when={m.settled() && m.tmdbOff() && !m.disc().length && m.anything()}>
                <p class="search__fine">Titles you could add aren’t shown — the server isn’t connected to TMDB.</p>
              </Show>
            </div>
          </Show>
        </div>
        <div class="tvs__info" aria-hidden="true">
          <Show when={info()}>
            {(i) => (
              <>
                <p class="tvs__info-title">{i().title}</p>
                <p class="tvs__info-meta">
                  <For each={i().bits}>{(b) => <span>{b}</span>}</For>
                </p>
              </>
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}

function Section(props: { title: string; sub?: string; class?: string; children: JSX.Element }): JSX.Element {
  return (
    <section class={"tvs__section" + (props.class ? " " + props.class : "")}>
      <h2 class="tvs__heading">
        {props.title}
        <Show when={props.sub}>
          <span class="tvs__sub">{props.sub}</span>
        </Show>
      </h2>
      <div class="tvs__grid">{props.children}</div>
    </section>
  );
}

/** With nothing typed: titles from the Home feed, Continue watching and My List left out. */
function Recommended(props: { onInfo: (i: Info) => void }): JSX.Element {
  const [feed] = createResource(() => feedApi.home("all").then((f) => fromWireFeed(f), () => null));
  const titles = () => {
    const f = feed();
    if (!f) return [];
    const seen = new Set<string>();
    const out: FeedTitle[] = [];
    const add = (t: FeedTitle) => {
      if (!seen.has(t.key) && out.length < 15) {
        seen.add(t.key);
        out.push(t);
      }
    };
    f.billboard.forEach(add);
    f.rows.filter((r) => r.kind !== "continue" && r.kind !== "my_list").forEach((r) => r.items.forEach(add));
    return out;
  };
  return (
    <Show when={titles().length}>
      <Section title="Recommended for you">
        <For each={titles()}>
          {(t) => (
            <div class="tvs__cell" onFocusIn={() => props.onInfo(feedInfo(t))}>
              <a class="card card--poster card--feed" href={t.href} data-fid={"rec:" + t.key} aria-label={t.title}>
                <div class="card__frame">
                  <PosterArt title={t} />
                </div>
              </a>
            </div>
          )}
        </For>
      </Section>
    </Show>
  );
}
