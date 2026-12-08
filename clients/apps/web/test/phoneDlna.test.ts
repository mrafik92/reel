import { afterEach, describe, expect, mock, test } from "bun:test";
import type { CastDevice, DlnaMedia } from "../src/api/casting";
import type { NativeChannel } from "../src/lib/casting/nativeCast";
import type { CastSource, CastStream } from "../src/lib/casting";
import { uiMock } from "./uiMock";

// `api/casting` reaches `@reel/ui` through `api/http`: mock it before loading anything (see uiMock.ts),
// or this file fails whenever Bun runs it before one that registers the mock (#498).
mock.module("@reel/ui", uiMock);
const { casting } = await import("../src/api/casting");
const { createNativeCast } = await import("../src/lib/casting/nativeCast");
const { isPhoneTv, mergeTvs, phoneDevice, phoneDlnaRemote } = await import("../src/lib/casting/phoneDlna");

/** A stand-in for the app's channel that answers every call with `answer(op, msg)`. */
function fakeShell(answer: (op: string, msg: Record<string, unknown>) => Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  let listener: ((e: { data: unknown }) => void) | undefined;
  const channel: NativeChannel = {
    postMessage: (raw) => {
      const m = JSON.parse(raw);
      sent.push(m);
      if (m.id != null) queueMicrotask(() => listener!({ data: JSON.stringify({ type: "reply", id: m.id, ok: true, error: null, ...answer(m.op, m) }) }));
    },
    addEventListener: (_t, fn) => (listener = fn),
  };
  return { nc: createNativeCast(channel), sent };
}

const realMedia = casting.dlnaMedia;
afterEach(() => (casting.dlnaMedia = realMedia));

const media = (over: Partial<DlnaMedia> = {}): DlnaMedia => ({
  session_id: "s1",
  kind: "item",
  url: "https://reel.example.com/api/v1/direct/7?s=s1&sig=x",
  mime: "video/mp4",
  title: "Dune",
  duration_s: 9000,
  seekable: true,
  seek_to: 600,
  metadata: "<DIDL-Lite/>",
  ...over,
});

const source: CastSource = {
  meta: { key: "item:7", title: "Dune", duration: 9000 },
  open: async () => {
    throw new Error("not for DLNA");
  },
  dlna: (o) => ({ kind: "item", id: 7, file_id: 7, start_s: o.start, audio_index: o.audio, subtitle_index: o.subtitle }),
};
const tv = phoneDevice({ id: "dlna-0123456789ab", name: "Bedroom", model: "QE55", manufacturer: "Samsung", ip: "192.168.1.9", supportsVolume: true });
const target = { kind: "dlna" as const, id: tv.id, name: tv.name, device: tv };

describe("DLNA TVs found by the Reel Web app (#311)", () => {
  test("phone TVs are named phone:<id> and replace the server's entry for the same TV", () => {
    expect(tv.id).toBe("phone:dlna-0123456789ab");
    expect(isPhoneTv(tv.id)).toBe(true);
    expect(isPhoneTv("dlna-0123456789ab")).toBe(false);
    const server: CastDevice[] = [
      { ...tv, id: "dlna-0123456789ab", name: "Bedroom (server)" },
      { ...tv, id: "dlna-ffffffffffff", name: "Kitchen" },
    ];
    expect(mergeTvs([tv], server).map((d) => d.name)).toEqual(["Bedroom", "Kitchen"]);
  });

  test("starts on the TV with the server's URL, DIDL and seek, by device id", async () => {
    const bodies: unknown[] = [];
    casting.dlnaMedia = async (b) => (bodies.push(b), media());
    const { nc, sent } = fakeShell((op) => (op === "dlnaState" ? { data: { state: "playing", position: 601, duration: 9000 } } : {}));
    const released: CastStream[] = [];
    const r = await phoneDlnaRemote(target, source, { audio: 2, subtitle: -1, start: 600 }, (s) => released.push(s), nc);
    expect(bodies).toEqual([{ kind: "item", id: 7, file_id: 7, start_s: 600, audio_index: 2, subtitle_index: -1 }]);
    const play = sent.find((m) => m.op === "dlnaPlay")!;
    expect(play).toMatchObject({ device: "dlna-0123456789ab", url: media().url, metadata: "<DIDL-Lite/>", seekTo: 600 });
    expect(r.stream()?.sessionId).toBe("s1");
    expect(r.ownsStream).toBe(true);
    expect(r.canVolume).toBe(true);

    r.pause();
    r.seek(1200);
    r.setVolume(0.5);
    await r.stop();
    const ops = sent.filter((m) => m.op !== "dlnaState" && m.op !== "dlnaPlay");
    expect(ops).toMatchObject([
      { op: "dlnaControl", device: "dlna-0123456789ab", action: "pause" },
      { op: "dlnaControl", action: "seek", t: 1200 },
      { op: "dlnaVolume", level: 50 },
      { op: "dlnaControl", action: "stop" },
    ]);
    expect(released).toEqual([]);
    r.dispose();
  });

  test("a TV that refuses ends the session it was given and says why", async () => {
    casting.dlnaMedia = async () => media();
    const { nc } = fakeShell((op) => (op === "dlnaPlay" ? { ok: false, error: "The TV refused SetAVTransportURI: Illegal MIME-type" } : {}));
    const released: string[] = [];
    await expect(phoneDlnaRemote(target, source, { audio: null, subtitle: null, start: 0 }, (s) => released.push(s.sessionId), nc)).rejects.toThrow(
      "Illegal MIME-type",
    );
    expect(released).toEqual(["s1"]);
  });

  test("a live channel needs no pings and stops its IPTV session", async () => {
    casting.dlnaMedia = async () => media({ kind: "channel", seekable: false, seek_to: null, duration_s: null });
    const { nc } = fakeShell(() => ({}));
    const r = await phoneDlnaRemote(target, { ...source, dlna: () => ({ kind: "channel", id: 3 }) }, { audio: null, subtitle: -1, start: 0 }, () => undefined, nc);
    const s = r.stream()!;
    expect(s.live).toBe(true);
    expect(typeof s.keepAlive).toBe("function");
    expect(typeof s.release).toBe("function");
    r.dispose();
  });
});
