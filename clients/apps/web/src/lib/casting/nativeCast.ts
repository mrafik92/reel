/**
 * Google Cast through the Reel Web for Android shell (#485). A WebView has no Cast sender, so the
 * shell lends the page the Android Cast SDK over one web message channel, `window.ReelCast`, offered
 * only to the configured server's origin. The messages mirror `CastProtocol.kt`:
 *
 * page → shell: `{op: "hello" | "pick" | "load" | "play" | "pause" | "seek" | "volume" | "tracks" | "stop", id?, …}`
 * shell → page: `{type: "state" | "media" | "ended" | "reply", …}`; a command with an `id` gets one reply.
 */

import type { CastFrameworkState, CastLoad } from "./chromecast";

/** The object the shell injects (androidx.webkit `addWebMessageListener`). */
export interface NativeChannel {
  postMessage(message: string): void;
  onmessage?: ((e: { data: unknown }) => void) | null;
  addEventListener?(type: "message", fn: (e: { data: unknown }) => void): void;
}

declare global {
  interface Window {
    ReelCast?: NativeChannel;
  }
}

export interface NativeState {
  available: boolean;
  why: string | null;
  castState: CastFrameworkState;
  device: string | null;
}

export interface NativeMedia {
  playerState: "IDLE" | "PLAYING" | "PAUSED" | "BUFFERING" | "LOADING" | "UNKNOWN";
  idleReason: "FINISHED" | "CANCELLED" | "INTERRUPTED" | "ERROR" | null;
  position: number;
  duration: number;
  volume: number | null;
  muted: boolean;
}

export interface NativeReply {
  ok: boolean;
  error: string | null;
  device: string | null;
  /** A DLNA scan's TVs or a TV's state (#311). */
  data: unknown;
}

export type NativeOp =
  | "hello"
  | "pick"
  | "load"
  | "play"
  | "pause"
  | "seek"
  | "volume"
  | "tracks"
  | "stop"
  | "dlnaScan"
  | "dlnaPlay"
  | "dlnaControl"
  | "dlnaVolume"
  | "dlnaState";

export interface NativeCast {
  /** Fire and forget (controls). */
  send(op: NativeOp, args?: Record<string, unknown>): void;
  /** A command answered by the shell; rejects after `timeoutMs` without an answer. */
  call(op: NativeOp, args?: Record<string, unknown>, timeoutMs?: number): Promise<NativeReply>;
  state(): NativeState | undefined;
  onState(fn: (s: NativeState) => void): () => void;
  onMedia(fn: (m: NativeMedia) => void): () => void;
  onEnded(fn: () => void): () => void;
}

/** The shell's channel, when the page runs in a Reel Web build that has one. */
export function nativeChannel(w: { ReelCast?: NativeChannel } | undefined = typeof window === "undefined" ? undefined : window): NativeChannel | undefined {
  const c = w?.ReelCast;
  return c && typeof c.postMessage === "function" ? c : undefined;
}

export function createNativeCast(channel: NativeChannel): NativeCast {
  let next = 1;
  let last: NativeState | undefined;
  const pending = new Map<number, { resolve: (r: NativeReply) => void; timer: ReturnType<typeof setTimeout> }>();
  const states = new Set<(s: NativeState) => void>();
  const medias = new Set<(m: NativeMedia) => void>();
  const ends = new Set<() => void>();

  const receive = (e: { data: unknown }) => {
    if (typeof e.data !== "string") return;
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    switch (m.type) {
      case "reply": {
        const p = pending.get(m.id as number);
        if (!p) return;
        pending.delete(m.id as number);
        clearTimeout(p.timer);
        p.resolve({ ok: m.ok === true, error: (m.error as string) ?? null, device: (m.device as string) ?? null, data: m.data ?? null });
        return;
      }
      case "state":
        last = {
          available: m.available === true,
          why: (m.why as string) ?? null,
          castState: (m.castState as CastFrameworkState) ?? "NO_DEVICES_AVAILABLE",
          device: (m.device as string) ?? null,
        };
        states.forEach((f) => f(last!));
        return;
      case "media": {
        const media: NativeMedia = {
          playerState: (m.playerState as NativeMedia["playerState"]) ?? "UNKNOWN",
          idleReason: (m.idleReason as NativeMedia["idleReason"]) ?? null,
          position: Number(m.position) || 0,
          duration: Number(m.duration) || 0,
          volume: typeof m.volume === "number" ? m.volume : null,
          muted: m.muted === true,
        };
        medias.forEach((f) => f(media));
        return;
      }
      case "ended":
        ends.forEach((f) => f());
        return;
    }
  };
  if (channel.addEventListener) channel.addEventListener("message", receive);
  else channel.onmessage = receive;

  const post = (op: NativeOp, args: Record<string, unknown> | undefined, id?: number) =>
    channel.postMessage(JSON.stringify({ ...args, op, ...(id != null ? { id } : {}) }));

  const subscribe = <T>(set: Set<T>, fn: T) => {
    set.add(fn);
    return () => void set.delete(fn);
  };

  return {
    send: (op, args) => post(op, args),
    call: (op, args, timeoutMs = 15_000) =>
      new Promise<NativeReply>((resolve, reject) => {
        const id = next++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("The Reel app didn’t answer"));
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        post(op, args, id);
      }),
    state: () => last,
    onState: (fn) => subscribe(states, fn),
    onMedia: (fn) => subscribe(medias, fn),
    onEnded: (fn) => subscribe(ends, fn),
  };
}

let shared: NativeCast | undefined;

/** The page's one client for the shell's channel (Google Cast and DLNA share it), or undefined outside the app. */
export function shellCast(): NativeCast | undefined {
  if (shared) return shared;
  const c = nativeChannel();
  if (c) shared = createNativeCast(c);
  return shared;
}

/** The `load` message's media, as `CastProtocol.parse` reads it. */
export function nativeLoadArgs(m: CastLoad): Record<string, unknown> {
  return {
    media: {
      url: m.url,
      contentType: m.contentType,
      fmp4: m.fmp4,
      live: m.live,
      start: m.start,
      title: m.title,
      subtitle: m.subtitle ?? null,
      images: m.images,
      tracks: m.tracks.map((t) => ({ id: t.id, url: t.url, name: t.name, language: t.language ?? null })),
      activeTrack: m.activeTrack,
    },
  };
}
