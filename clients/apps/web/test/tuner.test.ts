import { afterEach, expect, mock, test } from "bun:test";
import { uiHooks, uiMock } from "./uiMock";

mock.module("@reel/ui", uiMock);
mock.module("../src/lib/liveDelivery", () => ({ wantsDirect: () => true }));
// Bun shares module mocks across test files: mock every export, or later files that import
// `deviceId` / `deviceFields` (e.g. playbackProfile.test.ts) fail depending on file order.
mock.module("../src/lib/device", () => ({
  clientInfo: () => ({ preset: "chrome" }),
  setClientInfo: () => undefined,
  deviceId: () => "test-device",
  deviceFields: () => ({ device_id: "test-device", device_name: "Test", client: "web" }),
}));

type Handler = (data: unknown) => void;

/** A player adapter whose loads are scripted: an Error rejects, anything else resolves. */
class FakeAdapter {
  private handlers = new Map<string, Set<Handler>>();
  loads: string[] = [];
  constructor(private outcomes: (Error | undefined)[]) {}
  on(type: string, h: Handler) {
    const s = this.handlers.get(type) ?? new Set();
    this.handlers.set(type, s);
    s.add(h);
    return () => s.delete(h);
  }
  emit(type: string, data?: unknown) {
    this.handlers.get(type)?.forEach((h) => h(data));
  }
  load(url: string) {
    this.loads.push(url);
    const o = this.outcomes.shift();
    return o ? Promise.reject(o) : Promise.resolve();
  }
  play() {
    return Promise.resolve();
  }
  pause() {}
  destroy() {}
}

const tunes: { mode?: string }[] = [];
let stopped: string[] = [];
mock.module("../src/api/iptv", () => ({
  iptv: {
    tune: (_id: number, body: { mode?: string }) => {
      tunes.push(body);
      const n = tunes.length;
      return Promise.resolve(
        body.mode === "direct"
          ? { mode: "direct", session_id: `d${n}`, url: "http://provider.test/live/1.ts", channel_name: "One" }
          : { mode: "hls", session_id: `s${n}`, url: "/api/v1/live/s/index.m3u8", channel_name: "One" },
      );
    },
    stop: (id: string) => {
      stopped.push(id);
      return Promise.resolve();
    },
    keepalive: () => Promise.resolve(),
  },
}));

const { createTuner } = await import("../src/components/live/tuner");
const { toasts } = await import("../src/lib/toast");

const channel = { id: 1, name: "One" } as Parameters<ReturnType<typeof createTuner>["tune"]>[0];
const video = { pause() {}, muted: false } as unknown as HTMLVideoElement;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  tunes.length = 0;
  stopped = [];
});

function setup(outcomes: (Error | undefined)[]) {
  const adapter = new FakeAdapter(outcomes);
  uiHooks.createPlayerAdapter = () => adapter;
  const tuner = createTuner(() => video);
  dispose = tuner.dispose;
  return { adapter, tuner };
}

const unsupported = () => Object.assign(new Error("The element has no supported sources."), { name: "NotSupportedError" });

test("direct source fails (promise first, element error second): the server stream plays without an error overlay (#89)", async () => {
  const { adapter, tuner } = setup([unsupported(), undefined]);
  await tuner.tune(channel);
  // The failed provider source's `error` event lands after the fallback started.
  adapter.emit("error", { message: "MEDIA_ERR_SRC_NOT_SUPPORTED", fatal: true });
  await until(() => tuner.phase() === "playing");

  expect(tunes.map((t) => t.mode)).toEqual(["direct", "hls"]);
  expect(adapter.loads).toHaveLength(2);
  expect(tuner.phase()).toBe("playing");
  expect(tuner.error()).toBeUndefined();
  expect(toasts().filter((t) => /using the server/.test(t.text))).toHaveLength(1);
});

test("direct source fails (element error first): one fallback, no error overlay", async () => {
  let reject!: (e: Error) => void;
  const { adapter, tuner } = setup([]);
  adapter.load = (url: string) => {
    adapter.loads.push(url);
    return adapter.loads.length === 1 ? new Promise((_, r) => (reject = r)) : Promise.resolve();
  };
  const first = tuner.tune(channel);
  await until(() => adapter.loads.length === 1);
  adapter.emit("error", { message: "MEDIA_ERR_SRC_NOT_SUPPORTED", fatal: true });
  reject(unsupported());
  await first;
  await until(() => tuner.phase() === "playing");

  expect(tunes.map((t) => t.mode)).toEqual(["direct", "hls"]);
  expect(tuner.phase()).toBe("playing");
  expect(tuner.error()).toBeUndefined();
});

test("an error from the stream that is playing still gets handled", async () => {
  const { adapter, tuner } = setup([undefined, undefined]);
  // The server's direct slot isn't wanted here: tune straight through the server.
  await tuner.tune(channel, { viaServer: true });
  expect(tuner.phase()).toBe("playing");
  adapter.emit("error", { message: "stream broke", fatal: true });
  // The first break of a playing channel retunes it once, quietly.
  expect(tuner.recovering()).toBe("Reconnecting to the channel");
  await until(() => tunes.length === 2 && tuner.phase() === "playing");
  expect(tunes).toHaveLength(2);
  expect(tuner.error()).toBeUndefined();
});
