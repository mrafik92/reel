/**
 * Stream info (#450): the live debugging panel over the player. The server's snapshot
 * (`GET /playback/{id}/debug`, every 2 s) and this player's own stats, with one health verdict on
 * top, the pipeline as it really runs, and a debug report to copy or save on the server.
 *
 * Desktop: scrolls like a page (wheel, PgUp/PgDn); Copy + Save. TV: ▲▼ scroll, the one button
 * (Save) keeps focus, OK saves, Back closes; the code it gets back is shown large.
 */
import { createMemo, createSignal, For, Index, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { PlayerDiag } from "@reel/ui";
import { api, ApiError, type DecideResponse, type SessionDebug, type VariantDebug } from "../../api";
import {
  SlowTracker, clock, copyText, fullReport, healthOf, marked, otherVariantLine, playerReport, playerRows, serverRows, sourceRows,
  statsLine, stepRow, tilesOf, timeline, type ElementSnapshot, type Health, type Row, type TimelineEntry, type Tone,
} from "../../lib/streamDebug";

const POLL_MS = 2000;
const STALE_MS = 6000;
const GLYPH: Record<Tone, string> = { ok: "✓", warn: "!", danger: "✕" };
const WORD: Record<Tone, string> = { ok: "OK", warn: "Degraded", danger: "Problem" };

/** Saved report codes per session, so reopening the panel still shows it. */
const savedCodes = new Map<string, string>();

export interface StreamInfoApi {
  /** A key while the panel is open; true when the panel used it. */
  key(e: KeyboardEvent): boolean;
}

export function StreamInfo(props: {
  session: DecideResponse;
  /** `Converting · 1080p`. */
  title: string;
  why: string;
  /** How the server decided (quality, tracks, limit) and its reasons. */
  decision: Row[];
  reasons: string[];
  tv: boolean;
  variantId?: string;
  item?: { id: number; title: string };
  estimateKbps?: number;
  element: () => ElementSnapshot;
  player: () => PlayerDiag | undefined;
  ref?: (api: StreamInfoApi) => void;
  onClose: () => void;
}): JSX.Element {
  let scroller!: HTMLDivElement;
  let foot!: HTMLElement;
  let saveBtn: HTMLButtonElement | undefined;
  const restore = document.activeElement as HTMLElement | null;

  const sid = () => props.session.session_id;
  const [snap, setSnap] = createSignal<SessionDebug>();
  const [lastOk, setLastOk] = createSignal(0);
  const [now, setNow] = createSignal(Date.now());
  const [el, setEl] = createSignal<ElementSnapshot>(props.element());
  const [pd, setPd] = createSignal<PlayerDiag | undefined>(props.player());
  const [slowMs, setSlowMs] = createSignal(0);
  const [copied, setCopied] = createSignal<string>();
  const [code, setCode] = createSignal<string | undefined>(savedCodes.get(sid()));
  const [saving, setSaving] = createSignal(false);
  const [note, setNote] = createSignal<{ text: string; tone?: Tone }>();
  const [rail, setRail] = createSignal({ top: 0, size: 1 });
  const [footH, setFootH] = createSignal(0);
  const slow = new SlowTracker();

  const watched = createMemo((): VariantDebug | undefined => {
    const vs = snap()?.variants ?? [];
    return vs.find((v) => v.id === props.variantId) ?? (vs.length === 1 ? vs[0] : vs.find((v) => v.state === "running") ?? vs[0]);
  });
  const health = createMemo((): Health | undefined => {
    if (!snap() && props.session.mode !== "direct_play") return undefined;
    return healthOf({ mode: props.session.mode, variant: watched(), el: el(), slowForMs: slowMs(), player: pd() });
  });
  const tiles = createMemo(() => {
    const h = health();
    return h ? tilesOf(props.session.mode, h, el(), watched(), props.estimateKbps) : [];
  });
  const events = createMemo(() => timeline(snap(), pd()));
  const stale = () => {
    const at = lastOk();
    return at ? now() - at > STALE_MS : false;
  };

  let ctl: AbortController | undefined;
  const poll = async () => {
    ctl?.abort();
    const c = (ctl = new AbortController());
    try {
      const d = await api.sessionDebug(sid(), el().position, c.signal);
      if (c.signal.aborted) return;
      setSnap(d);
      setLastOk(Date.now());
      const v = d.variants.find((x) => x.id === props.variantId) ?? d.variants[0];
      setSlowMs(slow.update(v));
    } catch {
      /* stale: the header says how old the data is */
    }
  };

  const tick = () => {
    setNow(Date.now());
    setEl(props.element());
    setPd(props.player());
    measure();
  };

  const measure = () => {
    if (!scroller) return;
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    const size = scrollHeight > 0 ? Math.min(1, clientHeight / scrollHeight) : 1;
    const top = scrollHeight > clientHeight ? (scrollTop / (scrollHeight - clientHeight)) * (1 - size) : 0;
    setRail({ top, size });
    if (foot) setFootH(foot.offsetHeight);
  };

  /** ▲▼: by the next section heading when it is close, else 80% of the visible height. */
  const scrollBy = (dir: 1 | -1) => {
    const view = scroller.clientHeight;
    const max = view * 0.8;
    const cur = scroller.scrollTop;
    const heads = Array.prototype.slice.call(scroller.querySelectorAll(".si__h")) as HTMLElement[];
    const tops = heads.map((h) => h.offsetTop - scroller.offsetTop - 8);
    const next = dir > 0 ? tops.find((t) => t > cur + 4 && t - cur <= max) : tops.reverse().find((t) => t < cur - 4 && cur - t <= max);
    scroller.scrollTop = next != null ? next : cur + dir * max;
    measure();
  };

  const report = () => ({ session: props.session, server: snap(), player: pd(), el: el(), health: health() ?? { tone: "ok" as const, head: "", sub: "" }, item: props.item, estimateKbps: props.estimateKbps });

  const copy = async () => {
    const text = JSON.stringify(fullReport(report()), null, 2);
    const ok = await copyText(text);
    if (ok) {
      setCopied(`${(text.length / 1024).toFixed(1)} KB`);
      setNote({ text: `Copied ${(text.length / 1024).toFixed(1)} KB of JSON: server snapshot, player stats, events, session id.`, tone: "ok" });
      setTimeout(() => setCopied(undefined), 3000);
    } else {
      setNote({ text: "Couldn't copy here. Save the report on the server instead.", tone: "danger" });
    }
  };

  const save = async () => {
    if (saving()) return;
    setSaving(true);
    try {
      const { code } = await api.saveDebugReport(sid(), playerReport(report()));
      savedCodes.set(sid(), code);
      setCode(code);
      setNote({ text: `Saved as ${code}. An admin finds it in Admin → Now playing → Debug reports.`, tone: "ok" });
    } catch (e) {
      setNote({ text: `Couldn't save: ${e instanceof ApiError || e instanceof Error ? e.message : "unknown error"}`, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  props.ref?.({
    key(e) {
      const k = e.key;
      const take = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
        return true;
      };
      if (k === "PageDown" || (props.tv && k === "ArrowDown")) {
        scrollBy(1);
        return take();
      }
      if (k === "PageUp" || (props.tv && k === "ArrowUp")) {
        scrollBy(-1);
        return take();
      }
      // TV: the one button keeps focus; ◀▶ have nowhere to go.
      if (props.tv && (k === "ArrowLeft" || k === "ArrowRight")) return take();
      if (props.tv && k === "Enter") {
        if (document.activeElement !== saveBtn) {
          saveBtn?.focus();
          return take();
        }
        return false;
      }
      return false;
    },
  });

  onMount(() => {
    void poll();
    const p = setInterval(() => void poll(), POLL_MS);
    const t = setInterval(tick, 1000);
    // The page behind must not scroll or change volume while the panel scrolls.
    const wheel = (e: WheelEvent) => e.stopPropagation();
    scroller.addEventListener("wheel", wheel);
    if (props.tv) saveBtn?.focus();
    measure();
    onCleanup(() => {
      clearInterval(p);
      clearInterval(t);
      ctl?.abort();
      scroller.removeEventListener("wheel", wheel);
      if (props.tv && restore && document.contains(restore)) restore.focus();
    });
  });

  const updated = () => {
    const at = lastOk();
    if (!at) return "Asking the server…";
    return stale() ? `Last update ${Math.round((now() - at) / 1000)} s ago` : "Updating every 2 s";
  };

  return (
    <aside class="si" classList={{ "si--tv": props.tv }} aria-label="Stream info" style={{ "--foot-h": `${footH()}px` }}>
      <div class="si__scroll" ref={scroller} onScroll={measure}>
        <header>
          <div class="si__eyerow">
            <p class="eyebrow eyebrow--accent">Stream info</p>
            <span class="si__live" classList={{ "is-stale": stale() }}>
              <span class="si__dot" />
              {updated()}
            </span>
          </div>
          <strong class="si__title">{props.title}</strong>
          <p class="si__why">{props.why}</p>
        </header>

        <Show when={health()}>
          {(h) => (
            <div class={`si__health is-${h().tone}`} role="status">
              <span class="si__glyph" aria-hidden="true">{GLYPH[h().tone]}</span>
              <div>
                <span class="si__word">{WORD[h().tone]}</span>
                <b>{h().head}</b>
                <span class="si__sub">{h().sub}</span>
              </div>
            </div>
          )}
        </Show>

        <Show when={watched()?.last_error}>{(e) => <ErrorBox e={e()} />}</Show>

        <Show when={tiles().length}>
          <div class="si__tiles">
            <Index each={tiles()}>
              {(t) => (
                <div class="si__tile" classList={{ [`is-${t().tone}`]: !!t().tone }}>
                  <span class="si__tk">{t().label}</span>
                  <span class="si__tv">
                    {t().value}
                    <Show when={t().unit}>
                      <small>{t().unit}</small>
                    </Show>
                  </span>
                  <span class="si__tn">{t().note}</span>
                </div>
              )}
            </Index>
          </div>
        </Show>

        <section>
          <Show
            when={watched()}
            fallback={
              <>
                <h4 class="si__h">
                  Pipeline <span>{props.session.mode === "direct_play" ? "original file" : "starting"}</span>
                </h4>
                <Show when={props.session.mode === "direct_play"}>
                  <div class="si__steps">
                    <div class="si__step">
                      <span class="si__stepk">Server</span>
                      <span class="si__stepv">
                        <b>Sends the file</b> <span>no ffmpeg</span>
                      </span>
                    </div>
                    <div class="si__step">
                      <span class="si__stepk">Player</span>
                      <span class="si__stepv">
                        <b>Decodes</b> <span>{(snap()?.source.video?.codec ?? "").toUpperCase()}</span>
                      </span>
                    </div>
                  </div>
                </Show>
              </>
            }
          >
            {(v) => <VariantPipeline v={v()} snap={snap()!} note="being watched" />}
          </Show>
        </section>

        <Show when={snap()}>
          {(d) => (
            <>
              <section>
                <h4 class="si__h">Source</h4>
                <Rows rows={sourceRows(d())} />
              </section>
            </>
          )}
        </Show>

        <section>
          <h4 class="si__h">
            Player <span>this device</span>
          </h4>
          <Rows rows={playerRows(pd(), el())} />
        </section>

        <Show when={snap()}>
          {(d) => (
            <section>
              <h4 class="si__h">Server</h4>
              <Rows rows={serverRows(d())} />
            </section>
          )}
        </Show>

        <section>
          <h4 class="si__h">Decision</h4>
          <Rows rows={props.decision} />
          <Show when={props.reasons.length}>
            <ul class="si__reasons">
              <For each={props.reasons}>{(r) => <li>{r}</li>}</For>
            </ul>
          </Show>
        </section>

        <Show when={events().length}>
          <section>
            <h4 class="si__h">
              What happened <span>last {events().length}</span>
            </h4>
            <Events list={events()} />
          </section>
        </Show>
      </div>

      <Show when={props.tv}>
        <div class="si__fade" aria-hidden="true" />
        <Show when={rail().size < 1}>
          <div class="si__rail" aria-hidden="true">
            <i style={{ top: `${rail().top * 100}%`, height: `${rail().size * 100}%` }} />
          </div>
        </Show>
      </Show>

      <footer class="si__foot" ref={foot}>
        <Show
          when={props.tv}
          fallback={
            <>
              <div class="si__actions">
                <button type="button" class="si__btn is-primary" onClick={() => void copy()}>
                  {copied() ? "✓ Copied" : "Copy debug report"}
                </button>
                <button type="button" class="si__btn" disabled={saving()} onClick={() => void save()}>
                  {saving() ? "Saving…" : code() ? "Save again" : "Save report on server"}
                </button>
              </div>
              <Show when={note()}>{(n) => <p class={`si__toast is-${n().tone ?? "ok"}`} role="status">{n().text}</p>}</Show>
              <p class="si__keys">
                <span>
                  <span class="keycap">i</span> or <span class="keycap">Esc</span> close · <span class="keycap">PgUp</span>
                  <span class="keycap">PgDn</span> scroll
                </span>
                <span class="si__sid">
                  Session <span class="mono">{sid().slice(0, 13)}</span>
                </span>
              </p>
            </>
          }
        >
          <Show
            when={code()}
            fallback={
              <div class="si__actions">
                <button type="button" class="si__btn" ref={(b) => (saveBtn = b)} disabled={saving()} onClick={() => void save()}>
                  {saving() ? "Saving…" : "Save report on server"}
                </button>
                <span class="si__sid">
                  Session <span class="mono">{sid().slice(0, 13)}</span>
                </span>
              </div>
            }
          >
            {(c) => (
              <>
                <div class="si__sent">
                  <div>
                    <span class="si__sentk">Report saved</span>
                    <span class="si__code">{c()}</span>
                  </div>
                  <button
                    type="button"
                    class="si__btn"
                    ref={(b) => {
                      saveBtn = b;
                      queueMicrotask(() => b.isConnected && b.focus());
                    }}
                    disabled={saving()}
                    onClick={() => void save()}
                  >
                    {saving() ? "Saving…" : "Send again"}
                  </button>
                </div>
                <p class="si__where">Admin → Now playing → Debug reports</p>
              </>
            )}
          </Show>
          <Show when={note()?.tone === "danger"}>
            <p class="si__toast is-danger" role="status">{note()!.text}</p>
          </Show>
          <p class="si__keys">
            <span class="keycap">▲</span>
            <span class="keycap">▼</span> scroll · <span class="keycap">OK</span> {code() ? "send again" : "save"} · <span class="keycap">Back</span> close
          </p>
        </Show>
      </footer>
    </aside>
  );
}

/** One variant's pipeline as it runs: steps, stats, fallbacks, the other variants. */
export function VariantPipeline(props: { v: VariantDebug; snap: SessionDebug; note: string }): JSX.Element {
  const v = () => props.v;
  return (
    <>
      <h4 class="si__h">
        Pipeline <span>{v().label} · {props.note}</span>
      </h4>
      <div class="si__steps">
        <Index each={v().pipeline.map(stepRow)}>
          {(s) => (
            <div class="si__step" classList={{ [`is-${s().tone}`]: !!s().tone }}>
              <span class="si__stepk">{s().label}</span>
              <span class="si__stepv">
                <b>{s().main}</b> <span>{s().detail ?? ""}</span>
              </span>
              <span class="si__steptag">
                <Show when={s().tag}>
                  <em>{s().tag}</em>
                </Show>
              </span>
            </div>
          )}
        </Index>
      </div>
      <p class="si__stats">{statsLine(v(), props.snap.segment_secs)}</p>
      <Index each={v().fallbacks}>
        {(f) => (
          <div class="si__fb">
            <span class="si__t">{clock(f().at_ms)}</span>
            <div>
              <b>
                ! {f().failed} failed → {f().next}
              </b>
              <Show when={f().reason}>
                <code>{f().reason}</code>
              </Show>
            </div>
          </div>
        )}
      </Index>
      <Show when={props.snap.variants.length > 1}>
        <ul class="si__others">
          <Index each={props.snap.variants.filter((x) => x.id !== v().id)}>{(o) => <li>{otherVariantLine(o())}</li>}</Index>
        </ul>
      </Show>
    </>
  );
}

/** The error box under the verdict. */
export function ErrorBox(props: { e: NonNullable<VariantDebug["last_error"]> }): JSX.Element {
  return (
    <section class="si__err">
      <div class="si__errhead">
        <b>✕ ffmpeg failed{props.e.count > 1 ? ` · ${props.e.count} times` : ""}</b>
        <span>
          diag <span class="mono">{props.e.diag}</span> · {clock(props.e.at_ms)}
        </span>
      </div>
      <code>{props.e.detail ?? "ffmpeg's own message is shown to admins (and saved in the report)."}</code>
    </section>
  );
}

export function Events(props: { list: TimelineEntry[] }): JSX.Element {
  return (
    <ul class="si__events">
      <Index each={props.list}>
        {(e) => (
          <li classList={{ [`is-${e().tone}`]: !!e().tone }}>
            <span class="si__t">{clock(e().at)}</span>
            <span class="si__g">{e().tone ? GLYPH[e().tone!] : ""}</span>
            <span class="si__who">{e().who === "server" ? "Server" : "Player"}</span>
            <span class="si__et">{e().text}</span>
          </li>
        )}
      </Index>
    </ul>
  );
}

export function Rows(props: { rows: Row[] }): JSX.Element {
  return (
    <dl class="si__dl">
      <Index each={props.rows}>
        {(r) => (
          <>
            <dt>{r().k}</dt>
            <dd classList={{ [`f--${r().tone}`]: !!r().tone }}>
              <Index each={marked(r().v, r().flags)}>{(p) => (p().tone ? <span class={`f f--${p().tone}`}>{p().t}</span> : p().t)}</Index>
            </dd>
          </>
        )}
      </Index>
    </dl>
  );
}
