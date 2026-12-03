import { createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { formatClock, Icon } from "@reel/ui";
import { api, type AdminSession, type DebugReportSummary, type SessionDebug } from "../../api";
import { ErrorBox, Events, Rows, VariantPipeline } from "../../components/player/StreamInfo";
import { copyText, serverRows, sourceRows, timeline } from "../../lib/streamDebug";
import { MODE_LABEL } from "../../lib/playback";
import { toast } from "../../lib/toast";
import { ConfirmButton, Panel, timeAgo } from "../../components/AdminKit";
import { ErrorState } from "../../components/States";

export default function Sessions(): JSX.Element {
  const [list, { refetch, mutate }] = createResource(() => api.sessions());
  const [open, setOpen] = createSignal<string>();
  onMount(() => {
    const t = setInterval(() => void refetch(), 5000);
    onCleanup(() => clearInterval(t));
  });
  const kill = async (s: AdminSession) => {
    try {
      await api.killSession(s.id);
      mutate((l) => (l ?? []).filter((x) => x.id !== s.id));
      toast(`Stopped ${s.username ?? "user"}'s stream`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't stop the stream", "error");
    }
  };
  return (
    <>
    <Panel title="Now playing" icon="activity" aside={<span class="panel__live"><i /> Live · refreshes every 5s</span>}>
      <Show when={!list.error} fallback={<ErrorState error={list.error} onRetry={refetch} />}>
        <ul class="list">
          <For each={list()} fallback={<li class="panel__empty">Nobody is watching right now.</li>}>
            {(s) => (
              <li class="list__row list__row--stack">
                <div class="list__line">
                  <span class="avatar" aria-hidden="true">{(s.username ?? "?").charAt(0).toUpperCase()}</span>
                  <div class="list__main">
                    <strong>{s.item_title ?? `File #${s.file_id}`}</strong>
                    <span class="list__sub">
                      {s.username ?? `user ${s.user_id}`} · {s.device_id ?? "unknown device"} · started {timeAgo(s.started_at)}
                      {s.active ? "" : " · idle"}
                    </span>
                  </div>
                  <div class="list__actions">
                    <span class={`pill pill--status pill--mode-${s.mode}`}>{MODE_LABEL[s.mode] ?? s.mode}</span>
                    <button
                      type="button"
                      class="btn btn--sm btn--quiet"
                      aria-expanded={open() === s.id}
                      onClick={() => setOpen((o) => (o === s.id ? undefined : s.id))}
                    >
                      <Icon name="info" /> <span>Debug</span>
                    </button>
                    <ConfirmButton label="Stop" icon="x" confirm="Stop this stream?" onConfirm={() => kill(s)} />
                  </div>
                </div>
                <div class="session__detail">
                  <Show when={s.progress != null}>
                    <div class="meter meter--thin"><i style={{ width: `${(s.progress ?? 0) * 100}%` }} /></div>
                  </Show>
                  <span>
                    {formatClock(s.position_s)}
                    {s.bitrate_kbps ? ` · ${(s.bitrate_kbps / 1000).toFixed(1)} Mbps` : ""}
                    {s.encoder ? ` · ${s.encoder}` : s.hwaccel && s.hwaccel !== "none" ? ` · ${s.hwaccel.toUpperCase()}` : ""}
                  </span>
                  <Show when={s.reasons.length}>
                    <ul class="session__reasons">
                      <For each={s.reasons}>{(r) => <li><Icon name="info" /> {r}</li>}</For>
                    </ul>
                  </Show>
                  <Show when={open() === s.id}>
                    <SessionDebugView id={s.id} />
                  </Show>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Panel>
    <DebugReports />
    </>
  );
}

/** The live snapshot behind the player's Stream info (#450), polled while open. */
function SessionDebugView(props: { id: string }): JSX.Element {
  const [d, setD] = createSignal<SessionDebug>();
  const [err, setErr] = createSignal<string>();
  const load = async () => {
    try {
      setD(await api.sessionDebug(props.id));
      setErr(undefined);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't load");
    }
  };
  onMount(() => {
    void load();
    const t = setInterval(() => void load(), 2000);
    onCleanup(() => clearInterval(t));
  });
  return (
    <div class="si si--inline">
      <Show when={err()}>{(e) => <p class="si__toast is-danger">{e()}</p>}</Show>
      <Show when={d()} fallback={<p class="si__stats">Loading…</p>}>
        {(snap) => (
          <>
            <For each={snap().variants}>
              {(v) => (
                <section>
                  <Show when={v.last_error}>{(e) => <ErrorBox e={e()} />}</Show>
                  <VariantPipeline
                    v={v}
                    snap={{ ...snap(), variants: [v] }}
                    note={`${v.state}${v.speed != null ? ` · ${v.speed.toFixed(2)}×` : ""}${v.ahead_s != null ? ` · ${Math.round(v.ahead_s)} s ahead` : ""}`}
                  />
                </section>
              )}
            </For>
            <h4 class="si__h">Source</h4>
            <Rows rows={sourceRows(snap())} />
            <h4 class="si__h">Server</h4>
            <Rows rows={serverRows(snap())} />
            <Show when={snap().events.length}>
              <h4 class="si__h">What happened</h4>
              <Events list={timeline(snap(), undefined, 50)} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

/** Debug reports viewers saved from Stream info, newest first. */
function DebugReports(): JSX.Element {
  const [list, { refetch }] = createResource(() => api.adminDebugReports());
  const [open, setOpen] = createSignal<string>();
  const [body, setBody] = createSignal<string>();
  const show = async (r: DebugReportSummary) => {
    if (open() === r.code) return setOpen(undefined);
    setOpen(r.code);
    setBody(undefined);
    try {
      setBody(JSON.stringify(await api.adminDebugReport(r.code), null, 2));
    } catch (e) {
      setBody(e instanceof Error ? e.message : "Couldn't load");
    }
  };
  return (
    <Panel title="Debug reports" icon="alert" aside={<button type="button" class="btn btn--sm btn--quiet" onClick={() => void refetch()}><Icon name="retry" /> <span>Refresh</span></button>}>
      <Show when={!list.error} fallback={<ErrorState error={list.error} onRetry={refetch} />}>
        <ul class="list">
          <For each={list()} fallback={<li class="panel__empty">No saved reports. Viewers save one from Stream info in the player.</li>}>
            {(r) => (
              <li class="list__row list__row--stack">
                <div class="list__line">
                  <span class="report__code mono">{r.code}</span>
                  <div class="list__main">
                    <strong>{r.title ?? "Unknown title"}</strong>
                    <span class="list__sub">
                      {r.username} · {timeAgo(Math.floor(r.created_at_ms / 1000))} · session <span class="mono">{r.session_id.slice(0, 13)}</span>
                      {r.has_server ? "" : " · player only (session had ended)"}
                    </span>
                  </div>
                  <div class="list__actions">
                    <button type="button" class="btn btn--sm btn--quiet" aria-expanded={open() === r.code} onClick={() => void show(r)}>
                      {open() === r.code ? "Hide" : "View"}
                    </button>
                  </div>
                </div>
                <Show when={open() === r.code}>
                  <div class="session__detail">
                    <Show when={body()} fallback={<span>Loading…</span>}>
                      {(b) => (
                        <>
                          <div class="actions">
                            <button
                              type="button"
                              class="btn btn--sm"
                              onClick={() => void copyText(b()).then((ok) => toast(ok ? `Copied report ${r.code}` : "Couldn't copy", ok ? undefined : "error"))}
                            >
                              <Icon name="copy" /> <span>Copy JSON</span>
                            </button>
                          </div>
                          <pre class="report__json">{b()}</pre>
                        </>
                      )}
                    </Show>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Panel>
  );
}
