import { describe, expect, test } from "bun:test";
import { createNativeCast, nativeChannel, nativeLoadArgs, type NativeChannel } from "../src/lib/casting/nativeCast";
import { chromecastRow } from "../src/lib/casting/chromecastRow";

/** A stand-in for the shell's `window.ReelCast` (androidx.webkit web message listener). */
function fakeChannel() {
  const sent: Record<string, unknown>[] = [];
  let listener: ((e: { data: unknown }) => void) | undefined;
  const channel: NativeChannel = {
    postMessage: (m) => sent.push(JSON.parse(m)),
    addEventListener: (_t, fn) => (listener = fn),
  };
  return { channel, sent, emit: (m: unknown) => listener!({ data: typeof m === "string" ? m : JSON.stringify(m) }) };
}

describe("Reel Web app's native Cast channel (#485)", () => {
  test("only a channel with postMessage counts", () => {
    expect(nativeChannel({})).toBeUndefined();
    expect(nativeChannel({ ReelCast: {} as NativeChannel })).toBeUndefined();
    const c = { postMessage: () => undefined };
    expect(nativeChannel({ ReelCast: c })).toBe(c);
  });

  test("calls carry an id and resolve with the matching reply", async () => {
    const f = fakeChannel();
    const nc = createNativeCast(f.channel);
    const a = nc.call("hello");
    const b = nc.call("pick");
    expect(f.sent).toEqual([{ op: "hello", id: 1 }, { op: "pick", id: 2 }]);
    f.emit({ type: "reply", id: 2, ok: true, error: null, device: "Living room TV" });
    f.emit({ type: "reply", id: 1, ok: false, error: "Google Cast needs Google Play services on this phone", device: null });
    expect(await b).toEqual({ ok: true, error: null, device: "Living room TV", data: null });
    expect(await a).toEqual({ ok: false, error: "Google Cast needs Google Play services on this phone", device: null, data: null });
  });

  test("a call without an answer rejects", async () => {
    const nc = createNativeCast(fakeChannel().channel);
    await expect(nc.call("load", {}, 5)).rejects.toThrow(/didn’t answer/);
  });

  test("controls are fire-and-forget", () => {
    const f = fakeChannel();
    const nc = createNativeCast(f.channel);
    nc.send("seek", { t: 42 });
    nc.send("tracks", { ids: [] });
    expect(f.sent).toEqual([{ t: 42, op: "seek" }, { ids: [], op: "tracks" }]);
  });

  test("state, media and ended events reach their listeners; junk is ignored", () => {
    const f = fakeChannel();
    const nc = createNativeCast(f.channel);
    const states: string[] = [];
    const media: number[] = [];
    let ended = 0;
    nc.onState((s) => states.push(s.castState));
    const off = nc.onMedia((m) => media.push(m.position));
    nc.onEnded(() => ended++);
    f.emit("not json");
    f.emit({ type: "reply", id: 99, ok: true });
    f.emit({ type: "state", available: true, why: null, castState: "CONNECTED", device: "TV" });
    f.emit({ type: "media", playerState: "PLAYING", idleReason: null, position: 12.5, duration: 100, volume: 0.5, muted: false });
    off();
    f.emit({ type: "media", playerState: "PLAYING", position: 13.5 });
    f.emit({ type: "ended" });
    expect(states).toEqual(["CONNECTED"]);
    expect(nc.state()?.device).toBe("TV");
    expect(media).toEqual([12.5]);
    expect(ended).toBe(1);
  });

  test("load args match what CastProtocol.kt parses", () => {
    const args = nativeLoadArgs({
      url: "https://reel.example.com/m.m3u8",
      contentType: "application/vnd.apple.mpegurl",
      fmp4: true,
      live: false,
      start: 30,
      title: "Dune",
      images: ["https://reel.example.com/a.jpg"],
      tracks: [{ id: 1003, url: "https://reel.example.com/s.vtt", name: "English" }],
      activeTrack: 1003,
    });
    expect(args).toEqual({
      media: {
        url: "https://reel.example.com/m.m3u8",
        contentType: "application/vnd.apple.mpegurl",
        fmp4: true,
        live: false,
        start: 30,
        title: "Dune",
        subtitle: null,
        images: ["https://reel.example.com/a.jpg"],
        tracks: [{ id: 1003, url: "https://reel.example.com/s.vtt", name: "English", language: null }],
        activeTrack: 1003,
      },
    });
  });

  test("the Chromecast row talks about the phone's picker, not Chrome's", () => {
    expect(chromecastRow("ready", "NO_DEVICES_AVAILABLE", false, "", true)).toEqual({ enabled: true, detail: "Pick your TV in the next step" });
    expect(chromecastRow("ready", "CONNECTED", true, "", true).detail).toBe("Playing now");
    expect(chromecastRow("unavailable", "NO_DEVICES_AVAILABLE", false, "Update the Reel Web app to cast", true)).toEqual({
      enabled: false,
      detail: "Update the Reel Web app to cast",
    });
  });
});
