import { createSignal } from "solid-js";
import { casting, type CastDevice } from "../../api/casting";
import { iptv } from "../../api/iptv";
import type { NativeCast } from "./nativeCast";
import { shellCast } from "./nativeCast";
import type { CastOpen, CastSource, CastStream, CastTarget, EndReason, Remote, RemoteState } from "./index";

/**
 * DLNA TVs the Reel Web for Android app finds on the phone's own network (#311). The server's DLNA
 * only reaches TVs on the server's LAN, and a browser can't search a network, so the app does the
 * SSDP search and SOAP calls (`CastBridge.kt`) and the server only resolves the title
 * (`POST /playback/dlna-media`, on the phone's network base). Their target ids are `phone:<dlna id>`.
 */

const PREFIX = "phone:";

export const isPhoneTv = (id: string): boolean => id.indexOf(PREFIX) === 0;

/** A TV from the app's scan, as the native side lists it. */
interface PhoneTv {
  id: string;
  name: string;
  model: string | null;
  manufacturer: string | null;
  ip: string;
  supportsVolume: boolean;
}

/** Scan results shaped like the server's devices, so Play on… lists both the same way. */
export function phoneDevice(t: PhoneTv): CastDevice {
  return {
    id: PREFIX + t.id,
    name: t.name,
    ip: t.ip,
    protocol: "dlna",
    manufacturer: t.manufacturer,
    model: t.model,
    icon: null,
    supports_volume: t.supportsVolume,
    manual: false,
  };
}

const [known, setKnown] = createSignal<CastDevice[]>([]);
/** The latest scan's TVs (for the player, which gets only the target id). */
export { known as phoneTvs };

/** True inside a Reel Web build that can search for DLNA TVs. */
export const canScanPhoneTvs = (): boolean => !!shellCast();

/** Search this phone's network for DLNA TVs (about 3 s). */
export async function scanPhoneTvs(): Promise<CastDevice[]> {
  const nc = shellCast();
  if (!nc) return [];
  const r = await nc.call("dlnaScan", undefined, 15_000);
  if (!r.ok) throw new Error(r.error || "Couldn’t look for TVs");
  const list = (Array.isArray(r.data) ? (r.data as PhoneTv[]) : []).filter((t) => t && typeof t.id === "string").map(phoneDevice);
  setKnown(list);
  return list;
}

/** Server-found TVs the phone also found keep only the phone's entry (same id, #311). */
export function mergeTvs(phone: CastDevice[], server: CastDevice[]): CastDevice[] {
  const seen = new Set(phone.map((d) => d.id.slice(PREFIX.length)));
  return [...phone, ...server.filter((d) => !seen.has(d.id))];
}

/** Absolute media URL and DIDL for the TV, plus how to keep the session up and end it. */
async function resolve(source: CastSource, o: CastOpen): Promise<{ stream: CastStream; metadata: string; seekTo: number | null }> {
  if (!source.dlna) throw new Error("This can’t be sent to that TV");
  const m = await casting.dlnaMedia(source.dlna(o));
  const live = m.kind === "channel";
  return {
    stream: {
      sessionId: m.session_id,
      url: m.url,
      contentType: m.mime,
      fmp4: false,
      live,
      audio: source.audio ?? [],
      subtitles: source.subtitles ?? [],
      // A live channel stays up while the TV fetches it; stopping frees the provider slot.
      ...(live ? { keepAlive: () => undefined, release: () => void iptv.stop(m.session_id).catch(() => undefined) } : {}),
    },
    metadata: m.metadata,
    seekTo: m.seek_to ?? null,
  };
}

/** The remote for a phone-found DLNA TV: the app sends the SOAP calls, the page polls its state. */
export async function phoneDlnaRemote(
  target: CastTarget,
  source: CastSource,
  o: CastOpen,
  release: (s: CastStream) => void,
  nc: NativeCast | undefined = shellCast(),
  attach?: CastStream,
): Promise<Remote> {
  if (!nc) throw new Error("Update the Reel Web app to play on this TV");
  const device = target.id.slice(PREFIX.length);
  const [state, setState] = createSignal<RemoteState>("connecting");
  const [pos, setPos] = createSignal(o.start);
  const [dur, setDur] = createSignal(source.meta.duration ?? 0);
  const [vol, setVol] = createSignal<number | null>(null);
  const [stream, setStream] = createSignal<CastStream>();
  let startedAt = Date.now();
  let everPlayed = false;
  let ended: ((r: EndReason, p: number) => void) | undefined;
  let done = false;
  let quietUntil = 0; // TVs report the old state right after a command
  let failures = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  const end = (r: EndReason) => {
    if (done) return;
    done = true;
    if (timer) clearInterval(timer);
    ended?.(r, pos());
  };

  const start = async (oo: CastOpen) => {
    setState("connecting");
    quietUntil = Date.now() + 2500;
    const prev = stream();
    const r = await resolve(source, oo);
    const played = await nc.call("dlnaPlay", { device, url: r.stream.url, metadata: r.metadata, seekTo: r.seekTo }, 30_000).catch(
      (e: Error) => ({ ok: false, error: e.message, device: null, data: null }),
    );
    if (!played.ok) {
      release(r.stream);
      throw new Error(played.error || "The TV couldn’t play this");
    }
    setStream(r.stream);
    if (prev && prev.sessionId !== r.stream.sessionId) release(prev);
    startedAt = Date.now();
    everPlayed = false;
  };

  const poll = async () => {
    if (done) return;
    const r = await nc.call("dlnaState", { device }, 8_000).catch(() => undefined);
    if (done) return;
    if (!r || !r.ok) {
      if (++failures >= 5) end("disconnected");
      return;
    }
    failures = 0;
    if (Date.now() < quietUntil) return;
    const s = r.data as { state: "playing" | "paused" | "buffering" | "stopped"; position: number; duration: number | null };
    if (s.duration && s.duration > 0) setDur(s.duration);
    if (s.position > 0 || everPlayed) setPos(s.position);
    if (s.state === "playing") everPlayed = true;
    if (s.state === "stopped") {
      // TVs report STOPPED while they switch streams: give a fresh start some time.
      if (!everPlayed && Date.now() - startedAt < 20_000) return setState("connecting");
      end(dur() > 0 && pos() > dur() - 30 ? "ended" : "stopped");
      return;
    }
    setState(s.state);
  };

  if (attach) {
    // Re-attached after a restart (#521): it was playing, so a stop now is the TV's.
    setStream(attach);
    everPlayed = true;
  } else await start(o);
  timer = setInterval(() => void poll(), 1000);
  void poll();

  const cmd = (args: Record<string, unknown>) => {
    quietUntil = Date.now() + 1500;
    void nc.call("dlnaControl", { device, ...args }).catch(() => undefined);
  };

  return {
    kind: "dlna",
    canVolume: target.device ? target.device.supports_volume : false,
    ownsStream: true,
    device: () => target.name,
    state,
    position: pos,
    duration: dur,
    volume: vol,
    stream,
    play: () => {
      setState("playing");
      cmd({ action: "play" });
    },
    pause: () => {
      setState("paused");
      cmd({ action: "pause" });
    },
    seek: (t) => {
      setPos(t);
      cmd({ action: "seek", t });
    },
    setVolume: (v) => {
      const level = Math.max(0, Math.min(1, v));
      setVol(level);
      quietUntil = Date.now() + 1500;
      void nc.call("dlnaVolume", { device, level: Math.round(level * 100) }).catch(() => undefined);
    },
    load: (oo) => start(oo),
    stop: async () => {
      if (timer) clearInterval(timer);
      await nc.call("dlnaControl", { device, action: "stop" }, 8_000).catch(() => undefined);
    },
    onEnd: (fn) => (ended = fn),
    dispose: () => {
      done = true;
      if (timer) clearInterval(timer);
    },
  };
}

/**
 * After the app was closed or reloaded (#521): find the TV again (the app forgets its scan) and
 * re-attach when it is still playing. `undefined` when it isn't found or has stopped.
 */
export async function reattachPhoneDlna(
  target: CastTarget,
  source: CastSource,
  o: CastOpen,
  release: (s: CastStream) => void,
  stream: CastStream,
): Promise<Remote | undefined> {
  const nc = shellCast();
  if (!nc) return undefined;
  const found = (await scanPhoneTvs().catch(() => [] as CastDevice[])).find((d) => d.id === target.id);
  if (!found) return undefined;
  target.device = found;
  target.name = found.name;
  const r = await nc.call("dlnaState", { device: target.id.slice(PREFIX.length) }, 8_000).catch(() => undefined);
  const st = r && r.ok ? (r.data as { state?: string } | null) : null;
  if (!st || st.state === "stopped") return undefined;
  return phoneDlnaRemote(target, source, o, release, nc, stream);
}
