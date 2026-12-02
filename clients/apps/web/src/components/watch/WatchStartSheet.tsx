import { createEffect, createResource, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { useNavigate } from "@solidjs/router";
import { TV } from "../../lib/mode";
import { Icon, SheetClose, episodeCode, focusElement, focusFirst, keepFocusOnOverlayMove, onBack, overlayMount } from "@reel/ui";
import { ApiError, api } from "../../api";
import { prepareRoom, startRoom } from "../../lib/watch";
import { formatRoomCode, isTooManyRooms } from "../../lib/watchText";
import { ROOMS_PATH } from "../../lib/watchRooms";
import { href } from "../../lib/mode";
import { resumePosition } from "../../lib/episodeSegments";
import { playHref, toPath } from "../../lib/links";
import { InvitePicker, WaitSwitch, copyRoomLink } from "./Room";

/**
 * Start a room (#388, design doc §5.3): who to invite (everyone who can open the title, online
 * first), the room code with Copy link, the waiting switch, and Start, which opens the player in the
 * room. The room is only made when it's needed (Copy link or Start), and Start reuses the one Copy
 * link made, so the link already sent stays good.
 *
 * `itemId`: the film, or the episode Play would start. From the player (`onStarted`), the room starts
 * where the player is and the page stays; from a title page it starts at the resume point and the
 * player opens.
 */
export function WatchStartSheet(props: {
  itemId: number;
  /** Where the room starts (s); default: this account's resume point. */
  positionS?: number;
  /** Started from the player: it's already open. */
  onStarted?: () => void;
  onClose: () => void;
}): JSX.Element {
  const navigate = useNavigate();
  const [item] = createResource(() => props.itemId, (id) => api.item(id));
  const file = () => item()?.files[0];
  const [people] = createResource(() => file()?.id, (f) => api.watchInvitable(f));
  const [picked, setPicked] = createSignal<number[]>([]);
  const [wait, setWait] = createSignal(true);
  const [code, setCode] = createSignal<string>();
  const [busy, setBusy] = createSignal<"" | "code" | "start">("");
  const [error, setError] = createSignal("");
  /** The host's limit of two (#417): the error links to the Rooms page. */
  const [tooMany, setTooMany] = createSignal(false);
  const fail = (e: unknown, fallback: string) => {
    setError(e instanceof Error ? e.message : fallback);
    setTooMany(e instanceof ApiError && isTooManyRooms(e.status, e.message));
  };

  const body = () => {
    const it = item()!;
    const f = file()!;
    return {
      file_id: Number(f.id),
      item_id: Number(it.id),
      position_s: Math.floor(props.positionS ?? resumePosition(f, Number(it.id), { progress: it.played ? null : it.progress })),
      wait_for_buffering: wait(),
      invite: picked(),
    };
  };
  const copy = async () => {
    if (busy() || !file()) return;
    setError("");
    try {
      if (!code()) {
        setBusy("code");
        setCode((await prepareRoom(body())).room.code);
      }
      // A TV has no clipboard: the code on screen is what people type.
      if (!TV) await copyRoomLink(code()!);
    } catch (e) {
      fail(e, "Couldn't make a room");
    } finally {
      setBusy("");
    }
  };
  const start = async () => {
    if (busy() || !file()) return;
    setBusy("start");
    setError("");
    try {
      const it = item()!;
      await startRoom(body());
      if (props.onStarted) {
        props.onStarted();
        return;
      }
      props.onClose();
      navigate(toPath(playHref(it, { file: Number(file()!.id) })));
    } catch (e) {
      fail(e, "Couldn't start the room");
      setBusy("");
    }
  };

  let panel!: HTMLDivElement;
  let returnTo: HTMLElement | null = null;
  keepFocusOnOverlayMove(() => panel, (p) => focusFirst(p));
  onMount(() => {
    returnTo = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => focusFirst(panel));
    const off = onBack(() => {
      props.onClose();
      return true;
    });
    onCleanup(() => {
      off();
      if (returnTo && returnTo.isConnected) focusElement(returnTo, { smooth: false });
    });
  });
  // TV: once the people are in, the remote starts on the first of them, not on ✕.
  createEffect(() => {
    if (!TV || !people()?.length) return;
    requestAnimationFrame(() => {
      const first = panel?.querySelector<HTMLElement>(".wt-person");
      const a = document.activeElement;
      if (first && (!a || a === document.body || !!a.closest(".sheet__close"))) focusElement(first, { smooth: false });
    });
  });
  const title = () => {
    const it = item();
    if (!it) return "";
    return it.kind === "episode" ? `${episodeCode(it)} · ${it.title}` : it.title;
  };
  const n = () => picked().length;

  return (
    <Portal mount={overlayMount()}>
      <div
        class="wt-start"
        data-nav-trap
        onKeyDown={(e) => {
          if (e.key === "Escape" || e.key === "Esc") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
      >
        <div class="wt-start__scrim" onClick={() => props.onClose()} />
        <div class="wt-start__panel glass" ref={panel} role="dialog" aria-modal="true" aria-labelledby="wt-start-title">
          <SheetClose onClose={props.onClose} />
          <p class="wt-eyebrow">Watch together</p>
          <h2 class="wt-start__title" id="wt-start-title">{title() || "…"}</h2>
          <p class="wt-start__lede">Everyone watches on their own screen. Anyone can pause, seek or skip, and it happens for the whole room.</p>
          <Show when={!item.error} fallback={<p class="wt-note wt-note--bad">Couldn't load this title.</p>}>
            <Show when={!item() || file()} fallback={<p class="wt-note wt-note--bad">This title has no playable file yet.</p>}>
              <h3 class="wt-eyebrow">Invite</h3>
              <div class="wt-start__people" data-nav-group data-nav-scroll="y">
                <InvitePicker
                  people={people()}
                  loading={!item() || people.loading}
                  error={people.error ? "Couldn't load who can watch this." : undefined}
                  selected={picked()}
                  onToggle={(u) => setPicked((s) => (s.indexOf(u) >= 0 ? s.filter((x) => x !== u) : s.concat(u)))}
                />
              </div>
              <div class="wt-codebox" data-nav-group>
                <span class="wt-codebox__text">
                  <span class="wt-codebox__label">Or share the room code</span>
                  <strong class="wt-codebox__code" classList={{ "is-empty": !code() }}>{code() ? formatRoomCode(code()!) : "– – –"}</strong>
                </span>
                <button type="button" class="btn wt-codebox__copy" disabled={!item() || busy() !== ""} onClick={() => void copy()}>
                  <Icon name={TV ? "users" : "copy"} /> <span>{busy() === "code" ? "Making a room…" : TV ? (code() ? "Code ready" : "Show the code") : "Copy link"}</span>
                </button>
              </div>
              <WaitSwitch
                checked={wait()}
                hint="Everyone waits for a slow connection. Turn off to keep playing; they catch up."
                onChange={setWait}
              />
              <Show when={error()}><p class="wt-note wt-note--bad" role="alert">{error()}</p></Show>
              <Show when={tooMany()}>
                <a class="btn btn--sm wt-start__rooms" href={href(ROOMS_PATH)} onClick={() => props.onClose()}>
                  <Icon name="users" /> <span>See your rooms</span>
                </a>
              </Show>
              <div class="wt-start__foot">
                <button type="button" class="btn btn--primary btn--lg wt-start__go" disabled={!item() || busy() !== ""} onClick={() => void start()}>
                  <Icon name="play" />
                  <span>{busy() === "start" ? "Starting…" : n() ? `Start and invite ${n()}` : "Start"}</span>
                </button>
              </div>
            </Show>
          </Show>
        </div>
      </div>
    </Portal>
  );
}
