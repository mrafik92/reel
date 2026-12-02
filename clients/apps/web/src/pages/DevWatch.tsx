import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { MockRoom, RoomSync, createPlayerAdapter, formatClock, type PlayerAdapter, type RoomSnapshot } from "@reel/ui";
import { SAMPLE_VIDEO } from "../api/mock/fixtures";
import { MOCK } from "../lib/mode";
import { usePageFocus } from "../lib/focus";

/**
 * Developer page for watch together's sync controller (#387): the mock sample in a player that
 * follows a simulated room (`MockRoom`, a second member on a script), with a raw readout. Mock mode
 * only (`/dev/watch?mock=1`); it isn't linked from anywhere. The room UI is #388 / #389.
 */
export default function DevWatch() {
  usePageFocus(() => true);
  if (!MOCK) {
    return (
      <div class="page lab">
        <h1 class="page-title">Watch together (dev)</h1>
        <p class="lab__lede">Mock mode only: open <code>/dev/watch?mock=1</code>.</p>
      </div>
    );
  }
  let video!: HTMLVideoElement;
  let adapter: PlayerAdapter | undefined;
  let sync: RoomSync | undefined;
  let mock: MockRoom | undefined;
  const [snap, setSnap] = createSignal<RoomSnapshot>();
  const [pos, setPos] = createSignal(0);
  const [target, setTarget] = createSignal(0);

  onMount(() => {
    mock = new MockRoom({ fileId: "mock-file-1", itemId: "mock-item-1", durationS: 90, startS: 3, next: { fileId: "mock-file-2", itemId: "mock-item-2" } });
    adapter = createPlayerAdapter(video);
    video.muted = true; // autoplay without a tap
    void adapter.load(SAMPLE_VIDEO, { startPositionSec: 3 });
    sync = new RoomSync({ connect: mock.connect, adapter, fileId: "mock-file-1", position: () => video.currentTime });
    sync.on("change", setSnap);
    // The mock's "next" only swaps ids: keep the same sample, at the room's position.
    sync.on("title", (r) => {
      if (!adapter || !sync) return;
      void adapter.load(SAMPLE_VIDEO, { startPositionSec: sync.targetPosition() ?? 0 });
      sync.attach(adapter, r.file_id);
    });
    sync.start();
    const clock = setInterval(() => {
      setPos(video.currentTime);
      setTarget(sync?.targetPosition() ?? 0);
    }, 200);
    onCleanup(() => clearInterval(clock));
  });
  onCleanup(() => {
    sync?.destroy();
    mock?.close();
    adapter?.destroy();
  });

  const s = () => snap();
  const fmt = (n: number | undefined, d = 2) => (n === undefined ? "–" : n.toFixed(d));

  return (
    <div class="page lab" data-testid="dev-watch">
      <header class="page-head">
        <p class="eyebrow eyebrow--accent">Developer · #387</p>
        <h1 class="page-title">Watch together: sync controller</h1>
        <p class="lab__lede">A simulated member pauses, plays, seeks and buffers on a 45 s loop; this player follows the room.</p>
      </header>
      <video ref={video} playsinline style={{ width: "640px", "max-width": "100%", background: "#000" }} />
      <div style={{ display: "flex", "flex-wrap": "wrap", margin: "12px 0" }}>
        <button class="btn btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => sync?.play()}>Play</button>
        <button class="btn btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => sync?.pause()}>Pause</button>
        <button class="btn btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => sync?.seek(Math.max(0, video.currentTime - 10))}>−10 s</button>
        <button class="btn btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => sync?.seek(video.currentTime + 10)}>+10 s</button>
        <button class="btn btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => sync?.playWithout()}>Play without</button>
        <button class="btn btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => sync?.next()}>Next</button>
        <button class="btn btn--quiet btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => mock?.act("pause")}>Member: pause</button>
        <button class="btn btn--quiet btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => mock?.act("play")}>Member: play</button>
        <button class="btn btn--quiet btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => mock?.act("seek_forward")}>Member: +20 s</button>
        <button class="btn btn--quiet btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => mock?.act("buffer")}>Member: buffer</button>
        <button class="btn btn--quiet btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => mock?.drop()}>Drop network</button>
        <button class="btn btn--quiet btn--sm" style={{ margin: "0 8px 8px 0" }} onClick={() => mock?.end("closed")}>End room</button>
      </div>
      <pre data-testid="dev-watch-readout" style={{ "font-size": "13px", "line-height": "1.5", "white-space": "pre-wrap" }}>
        {`connection  ${s()?.connection ?? "–"}${s()?.ended ? ` (ended: ${s()!.ended})` : ""}
room        ${s()?.room?.state ?? "–"}  rev ${s()?.room?.rev ?? "–"}  file ${s()?.room?.file_id ?? "–"}${s()?.titlePending ? "  (title pending)" : ""}
target      ${fmt(target())} s   local ${fmt(pos())} s   drift ${fmt(s()?.drift)} s
correction  ${s()?.correction ?? "–"}  rate ${s()?.rate ?? "–"}${s()?.blocked ? "  BLOCKED (press Play)" : ""}
clock       offset ${s()?.offsetMs ?? "–"} ms  rtt ${s()?.rttMs ?? "–"} ms
waiting for ${(s()?.waitingFor ?? []).map((m) => m.name).join(", ") || "–"}`}
      </pre>
      <Show when={s()}>
        <h2 class="section-title">Members</h2>
        <ul data-testid="dev-watch-members">
          <For each={s()!.members}>{(m) => <li>{m.name} · {m.device} · {m.status} · {formatClock(m.pos)}{m.host ? " · host" : ""}{m.id === s()!.you ? " · you" : ""}</li>}</For>
        </ul>
        <h2 class="section-title">Activity</h2>
        <ol data-testid="dev-watch-activity">
          <For each={s()!.activity.slice(-8).reverse()}>{(a) => <li>{a.name} {a.kind} at {formatClock(a.pos)}</li>}</For>
        </ol>
      </Show>
    </div>
  );
}
