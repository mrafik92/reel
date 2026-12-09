import { createEffect, onCleanup, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon, mediaUrl } from "@reel/ui";
import { activeCast, resumingCast, stopCast, type CastMeta } from "../../lib/casting";
import "../../styles/casting.css";

/** The player that shows a title's remote, for casts saved before `route` existed. */
function routeOf(m: Pick<CastMeta, "key" | "route">): string | undefined {
  if (m.route) return m.route;
  const item = /^item:(\d+)$/.exec(m.key);
  return item ? `/play/${item[1]}` : undefined;
}

/**
 * "Playing on {TV}" on every page while a cast runs (#521): tap for the remote, play/pause and
 * stop right here. While a saved cast is looked for after a restart it says "Reconnecting".
 * It sits under the player (z-index), so the remote view covers it.
 */
export function CastBar(): JSX.Element {
  const navigate = useNavigate();
  const a = () => {
    const c = activeCast();
    return c && c.remote.kind !== "airplay" ? c : undefined;
  };
  const meta = () => a()?.source.meta ?? resumingCast()?.meta;
  const device = () => a()?.remote.device() || resumingCast()?.target.name || "your TV";
  const state = () => a()?.remote.state();
  const playing = () => state() === "playing";
  const waiting = () => !a() || state() === "connecting" || state() === "buffering" || !!a()?.busy();
  const progress = () => {
    const c = a();
    if (!c || meta()?.live) return null;
    const d = c.remote.duration() || meta()?.duration || 0;
    return d > 0 ? Math.max(0, Math.min(1, c.remote.position() / d)) : null;
  };
  const open = () => {
    const m = meta();
    const r = m && routeOf(m);
    if (a() && r) navigate(r);
  };

  // Room under the page's last row for the bar.
  createEffect(() => document.documentElement.classList.toggle("has-castbar", !!meta()));
  onCleanup(() => document.documentElement.classList.remove("has-castbar"));

  return (
    <Show when={meta()}>
      {(m) => (
        <div class="castbar" classList={{ "is-resuming": !a(), "is-playing": playing() }} role="region" aria-label={`Playing on ${device()}`}>
          <button
            type="button"
            class="castbar__open"
            onClick={open}
            disabled={!a()}
            aria-label={a() ? `${m().title} on ${device()}. Open the remote` : `Reconnecting to ${device()}`}
          >
            <span class="castbar__art" aria-hidden="true">
              <Show when={mediaUrl(m().poster, 200)} fallback={<Icon name={m().live ? "live" : "film"} />}>
                {(src) => <img src={src()} alt="" />}
              </Show>
            </span>
            <span class="castbar__text">
              <span class="castbar__on">
                <Show when={a()} fallback={<>Reconnecting to</>}>
                  <span class="castbar__dot" aria-hidden="true" />
                  On
                </Show>
                <em>{device()}</em>
              </span>
              <span class="castbar__title">{m().title}</span>
            </span>
          </button>
          <Show when={a()} fallback={<span class="spinner castbar__spin" aria-hidden="true" />}>
            {(c) => (
              <>
                <button
                  type="button"
                  class="castbar__pp"
                  aria-label={playing() ? "Pause on the TV" : "Play on the TV"}
                  aria-busy={waiting()}
                  onClick={() => (playing() ? c().remote.pause() : c().remote.play())}
                >
                  <Icon name={playing() ? "pause" : "play"} />
                </button>
                <button type="button" class="iconbtn castbar__stop" aria-label="Stop casting" onClick={() => void stopCast()}>
                  <Icon name="x" />
                </button>
              </>
            )}
          </Show>
          <Show when={progress() != null}>
            <span class="castbar__prog" aria-hidden="true">
              <i style={{ width: `${(progress() ?? 0) * 100}%` }} />
            </span>
          </Show>
        </div>
      )}
    </Show>
  );
}
