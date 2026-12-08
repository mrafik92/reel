/**
 * The running cast, written down so the app can pick it back up after it was closed or reloaded
 * while the TV kept playing (#521). Pure: no Solid, no API; `index.ts` does the storage and the
 * re-attaching.
 */

import type { Selected } from "../../api/prefs";
import type { CastDevice } from "../../api/casting";

export const SAVED_CAST_KEY = "reel.cast.v1";
/** Older than this, the TV has long finished or moved on: don't try. */
export const SAVED_CAST_MAX_AGE_MS = 8 * 60 * 60 * 1000;

export interface SavedTrack {
  index: number;
  title: string;
  detail?: string;
  language?: string | null;
  url?: string | null;
  forced?: boolean;
}

/** A receiver stream without its functions (live ones are rebuilt from `live`). */
export interface SavedStream {
  sessionId: string;
  url: string;
  contentType: string;
  fmp4: boolean;
  live: boolean;
  audio: SavedTrack[];
  subtitles: SavedTrack[];
  selected?: Selected;
}

export interface SavedCast {
  v: 1;
  target: { kind: "chromecast" | "dlna"; id: string; name: string; device?: CastDevice };
  meta: {
    key: string;
    title: string;
    eyebrow?: string;
    poster?: string | null;
    backdrop?: string | null;
    live?: boolean;
    duration?: number;
    route?: string;
  };
  audio: number | null;
  sub: number;
  position: number;
  /** Server DLNA: its cast session. */
  castSession?: string;
  /** Chromecast and phone DLNA: the playback session the TV is fetching. */
  stream?: SavedStream;
  /** Epoch ms of the last save. */
  at: number;
}

export function savedStream(s: SavedStream): SavedStream {
  return {
    sessionId: s.sessionId,
    url: s.url,
    contentType: s.contentType,
    fmp4: s.fmp4,
    live: s.live,
    audio: s.audio,
    subtitles: s.subtitles,
    ...(s.selected ? { selected: s.selected } : {}),
  };
}

/** Parse what `SAVED_CAST_KEY` holds; anything odd, stale or unusable is `undefined`. */
export function parseSavedCast(raw: string | null | undefined, now: number): SavedCast | undefined {
  if (!raw) return undefined;
  let s: SavedCast;
  try {
    s = JSON.parse(raw) as SavedCast;
  } catch {
    return undefined;
  }
  if (!s || s.v !== 1 || typeof s.at !== "number" || now - s.at > SAVED_CAST_MAX_AGE_MS || now < s.at - 60_000) return undefined;
  const t = s.target;
  if (!t || typeof t.id !== "string" || typeof t.name !== "string") return undefined;
  if (!s.meta || typeof s.meta.key !== "string" || typeof s.meta.title !== "string") return undefined;
  if (t.kind === "chromecast") return s.stream && typeof s.stream.url === "string" ? s : undefined;
  if (t.kind === "dlna") {
    // A phone-found TV (`phone:<id>`) needs the stream to keep alive; a server one its cast session.
    if (t.id.indexOf("phone:") === 0) return s.stream && typeof s.stream.sessionId === "string" ? s : undefined;
    return typeof s.castSession === "string" && s.castSession ? s : undefined;
  }
  return undefined;
}
