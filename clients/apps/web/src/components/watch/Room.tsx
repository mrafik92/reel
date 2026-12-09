import "../../styles/watch.css";
import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { createStore, reconcile } from "solid-js/store";
import {
  Icon, SheetClose, focusElement, focusFirst, formatClock, keepFocusOnOverlayMove, onBack, overlayMount,
  type Member, type RoomSnapshot,
} from "@reel/ui";
import { api, type InvitablePerson } from "../../api";
import { HASH_ROUTING, TV } from "../../lib/mode";
import { setShowReactions, setWaiting, showReactions, type ActiveRoom, type RoomToast } from "../../lib/watch";
import {
  STATUS_LABEL, activityText, avatarColor, formatRoomCode, initial, memberName, orderMembers, presence, roomLink, waitingTitle,
} from "../../lib/watchText";
import { toast } from "../../lib/toast";

// Watch together (#376, #388): the pieces of the room UI. No chat (D2): the room shows who is in it,
// their status, and what they did; emoji reactions are in `Reactions.tsx` (#524).

export function Avatar(props: { name: string; userId: number; status?: Member["status"]; size?: "s" | "m" | "l" }): JSX.Element {
  return (
    <span
      class={`wt-av wt-av--${props.size ?? "m"}`}
      style={{ "background-color": avatarColor(props.userId) }}
      aria-hidden="true"
    >
      {initial(props.name)}
      <Show when={props.status}>{(s) => <i class={`wt-av__dot wt-st--${s()}`} />}</Show>
    </span>
  );
}

/** A text to the clipboard; plain-HTTP pages (LAN) have no `navigator.clipboard`. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall back */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function roomUrl(code: string): string {
  return roomLink(window.location.origin + (HASH_ROUTING ? window.location.pathname.replace(/\/$/, "") : ""), code, HASH_ROUTING);
}

export async function copyRoomLink(code: string): Promise<void> {
  const ok = await copyText(roomUrl(code));
  toast(ok ? "Room link copied" : `Room code: ${formatRoomCode(code)}`, ok ? "success" : "info");
}

/** A switch with its words on the left, as in the mockups. */
export function WaitSwitch(props: { checked: boolean; disabled?: boolean; hint: string; label?: string; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      class="wt-switch"
      aria-checked={props.checked ? "true" : "false"}
      aria-disabled={props.disabled ? "true" : undefined}
      onClick={() => !props.disabled && props.onChange(!props.checked)}
    >
      <span class="wt-switch__text">
        <span class="wt-switch__label">{props.label ?? "Pause when someone is buffering"}</span>
        <span class="wt-switch__hint">{props.hint}</span>
      </span>
      <span class="wt-switch__track"><i /></span>
    </button>
  );
}

/** Who to invite: everyone who can open the title, online first (D6). */
/** How often an open invite list asks again who is online (#419). */
export const INVITABLE_REFRESH_MS = 15_000;

/**
 * Who can be invited to `fileId`, like a resource (`people()`, `.loading`, `.error`), refreshed every
 * 15 s while the list is on screen (#419): someone who opens Reel after the sheet opened shows as
 * online without closing it. The first load's order is kept and rows keep their identity, so a
 * refresh never moves the remote's focus or a finger's target; newcomers go at the end.
 */
export function createInvitable(fileId: () => number | undefined) {
  const [res] = createResource(fileId, (f) => api.watchInvitable(f));
  const [list, setList] = createStore<InvitablePerson[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  createEffect(() => {
    const r = res();
    if (!r) return;
    setList(reconcile(r, { key: "user_id" }));
    setLoaded(true);
  });
  const refresh = async () => {
    const f = fileId();
    if (f == null || !loaded() || (typeof document !== "undefined" && document.hidden)) return;
    try {
      const fresh = await api.watchInvitable(f);
      if (f !== fileId()) return;
      const byId = new Map(fresh.map((p) => [p.user_id, p]));
      const kept = list.filter((p) => byId.has(p.user_id)).map((p) => byId.get(p.user_id)!);
      const added = fresh.filter((p) => !list.some((c) => c.user_id === p.user_id));
      setList(reconcile([...kept, ...added], { key: "user_id" }));
    } catch {
      /* offline for a moment: keep what we have */
    }
  };
  const timer = setInterval(() => void refresh(), INVITABLE_REFRESH_MS);
  onCleanup(() => clearInterval(timer));
  return Object.assign(() => (loaded() ? (list as InvitablePerson[]) : undefined), {
    get loading() {
      return res.loading && !loaded();
    },
    get error(): unknown {
      return res.error;
    },
  });
}

export function InvitePicker(props: {
  people: InvitablePerson[] | undefined;
  loading: boolean;
  error?: string;
  selected: number[];
  onToggle: (userId: number) => void;
  /** Already in the room: not offered. */
  exclude?: number[];
}): JSX.Element {
  const now = Math.floor(Date.now() / 1000);
  const shown = () => (props.people ?? []).filter((p) => !(props.exclude ?? []).some((u) => u === p.user_id));
  return (
    <div class="wt-invite" role="group" aria-label="Invite">
      <Show when={!props.loading} fallback={<p class="wt-note"><span class="spinner spinner--sm" /> Finding people…</p>}>
        <Show when={!props.error} fallback={<p class="wt-note wt-note--bad">{props.error}</p>}>
          <Show when={shown().length} fallback={<p class="wt-note">Nobody else on this server can open this title.</p>}>
            <For each={shown()}>
              {(p) => {
                const on = () => props.selected.indexOf(p.user_id) >= 0;
                return (
                  <button
                    type="button"
                    role="checkbox"
                    class="wt-person"
                    aria-checked={on() ? "true" : "false"}
                    onClick={() => props.onToggle(p.user_id)}
                  >
                    <Avatar name={p.name} userId={p.user_id} />
                    <span class="wt-person__text">
                      <span class="wt-person__name">{p.name}</span>
                      <span class="wt-person__sub" classList={{ "is-online": p.online }}>{presence(p, now)}</span>
                    </span>
                    <span class="wt-check" aria-hidden="true">
                      <Show when={on()}><Icon name="check" /></Show>
                    </span>
                  </button>
                );
              }}
            </For>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/** "Invite someone" from inside a room: pick, send, back to the members. */
function InviteMore(props: { room: ActiveRoom; fileId: number; inRoom: number[]; onDone: () => void }): JSX.Element {
  const people = createInvitable(() => props.fileId);
  const [picked, setPicked] = createSignal<number[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  // The remote stays in the panel: on Back to the room at first, on the first person once loaded.
  let root!: HTMLDivElement;
  onMount(() => {
    requestAnimationFrame(() => root && focusFirst(root));
    // Back returns to the room's list, not out of the panel.
    onCleanup(onBack(() => {
      props.onDone();
      return true;
    }));
  });
  createEffect(() => {
    if (!people()?.length) return;
    requestAnimationFrame(() => {
      const first = root?.querySelector<HTMLElement>(".wt-person");
      if (first && (!root.contains(document.activeElement) || document.activeElement?.classList.contains("wt-more__back"))) {
        focusElement(first, { smooth: false });
      }
    });
  });
  const send = async () => {
    if (!picked().length || busy()) return;
    setBusy(true);
    setError("");
    try {
      const r = await api.inviteToRoom(props.room.id, picked());
      toast(r.invited.length ? `Invited ${r.invited.length === 1 ? "1 person" : `${r.invited.length} people`}` : "Nobody new was invited", r.invited.length ? "success" : "info");
      props.onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send the invites");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="wt-more" ref={root} data-nav-group>
      <div class="wt-more__head">
        <button type="button" class="iconbtn wt-more__back" aria-label="Back to the room" onClick={props.onDone}>
          <Icon name="back" />
        </button>
        <h3 class="wt-h">Invite someone</h3>
      </div>
      <InvitePicker
        people={people()}
        loading={people.loading}
        error={people.error ? "Couldn't load who can watch this." : undefined}
        selected={picked()}
        exclude={props.inRoom}
        onToggle={(u) => setPicked((s) => (s.indexOf(u) >= 0 ? s.filter((x) => x !== u) : s.concat(u)))}
      />
      <Show when={error()}><p class="wt-note wt-note--bad">{error()}</p></Show>
      <button type="button" class="btn btn--primary wt-more__send" disabled={!picked().length || busy()} onClick={() => void send()}>
        <Icon name="users" /> <span>{busy() ? "Sending…" : picked().length ? `Invite ${picked().length}` : "Invite"}</span>
      </button>
    </div>
  );
}

/**
 * What the Room panel shows (the panel over the picture, and the phone's upright layout under it):
 * the code, members with device, status and position, the host, Invite someone, the waiting switch
 * (host only), recent activity (not on TV) and Leave room.
 */
export function RoomBody(props: {
  room: ActiveRoom;
  snap: RoomSnapshot;
  fileId: number;
  /** No heading and no code line: the phone layout shows them above. */
  bare?: boolean;
  onLeave: () => void;
}): JSX.Element {
  const [inviting, setInvitingRaw] = createSignal(false);
  const setInviting = (v: boolean) => {
    setInvitingRaw(v);
    // Back from the invite list: on Invite someone again.
    if (!v) requestAnimationFrame(() => {
      const add = document.querySelector<HTMLElement>(".wt-panel .wt-addrow, .wt-phone .wt-addrow");
      if (add) focusElement(add, { smooth: false });
    });
  };
  const me = () => props.snap.members.find((m) => m.id === props.snap.you);
  const isHost = () => !!me()?.host;
  const members = () => orderMembers(props.snap.members, props.snap.you);
  const userOf = (id: string) => props.snap.members.find((m) => m.id === id)?.user_id ?? 0;
  const wait = () => props.snap.room?.wait_for_buffering ?? true;
  const [busy, setBusy] = createSignal(false);
  const toggleWait = async (v: boolean) => {
    if (busy()) return;
    setBusy(true);
    try {
      await setWaiting(v);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't change it", "error");
    } finally {
      setBusy(false);
    }
  };
  // The last few: the panel has to keep Leave room in view.
  const activity = () => props.snap.activity.slice(props.bare ? -8 : -4).reverse();
  return (
    <Show when={!inviting()} fallback={<InviteMore room={props.room} fileId={props.fileId} inRoom={props.snap.members.map((m) => m.user_id)} onDone={() => setInviting(false)} />}>
      <Show when={!props.bare}>
        <header class="wt-body__head">
          <h2 class="wt-body__title">Watch together</h2>
          <p class="wt-body__code">
            Code <strong>{formatRoomCode(props.room.code)}</strong>
            <Show when={!TV}>
              <button type="button" class="iconbtn wt-copy" aria-label="Copy the room link" title="Copy the room link" onClick={() => void copyRoomLink(props.room.code)}>
                <Icon name="copy" />
              </button>
            </Show>
          </p>
        </header>
      </Show>
      <Show when={props.snap.connection === "reconnecting" || props.snap.connection === "connecting"}>
        <p class="wt-note"><span class="spinner spinner--sm" /> {props.snap.connection === "connecting" ? "Joining the room…" : "Reconnecting to the room…"}</p>
      </Show>
      <ul class="wt-members" data-nav-group>
        <For each={members()}>
          {(m) => (
            <li class="wt-member">
              <Avatar name={m.name} userId={m.user_id} status={m.status} />
              <span class="wt-member__text">
                <span class="wt-member__name">
                  {memberName(m, props.snap.you)}
                  <Show when={m.host}><span class="wt-host">♛ Host</span></Show>
                </span>
                <span class="wt-member__device">{m.device || "Unknown device"}</span>
              </span>
              <span class="wt-member__state">
                <span class={`wt-status wt-status--${m.status}`}>{STATUS_LABEL[m.status]}</span>
                <span class="wt-member__pos">{formatClock(m.pos)}</span>
              </span>
            </li>
          )}
        </For>
      </ul>
      <button type="button" class="wt-addrow" data-autofocus onClick={() => setInviting(true)}>
        <Icon name="plus" /> <span>Invite someone</span>
      </button>
      <div class="wt-sep" />
      <WaitSwitch
        checked={wait()}
        disabled={!isHost() || busy()}
        hint={isHost() ? "Host setting. On: everyone waits for a slow connection." : "Only the host can change this. On: everyone waits for a slow connection."}
        onChange={(v) => void toggleWait(v)}
      />
      <WaitSwitch
        label="Show reactions"
        checked={showReactions()}
        hint="Just for you, on this device. The others still see yours."
        onChange={setShowReactions}
      />
      <Show when={!TV && activity().length}>
        <div class="wt-sep" />
        <h3 class="wt-eyebrow">Activity</h3>
        <ol class="wt-activity">
          <For each={activity()}>
            {(a) => (
              <li class="wt-act">
                <Avatar name={a.name} userId={userOf(a.from)} size="s" />
                <span class="wt-act__text"><strong>{memberName({ id: a.from, name: a.name }, props.snap.you)}</strong> {activityText(a, formatClock)}</span>
                <span class="wt-act__pos">{formatClock(a.pos)}</span>
              </li>
            )}
          </For>
        </ol>
      </Show>
      <div class="wt-leave">
        <button type="button" class="btn btn--block wt-leave__btn" onClick={props.onLeave}>Leave room</button>
      </div>
    </Show>
  );
}

/** The Room panel over the picture, in the style of the Audio & subtitles panel. */
export function RoomPanel(props: { room: ActiveRoom; snap: RoomSnapshot; fileId: number; onLeave: () => void; onClose: () => void }): JSX.Element {
  let panel!: HTMLDivElement;
  let returnTo: HTMLElement | null = null;
  keepFocusOnOverlayMove(() => panel, (p) => focusFirst(p));
  onMount(() => {
    returnTo = document.activeElement as HTMLElement | null;
    focusFirst(panel);
    const off = onBack(() => {
      props.onClose();
      return true;
    });
    onCleanup(() => {
      off();
      if (returnTo && returnTo.isConnected) focusElement(returnTo, { smooth: false });
    });
  });
  return (
    <Portal mount={overlayMount()}>
      <div
        class="sheet sheet--pop wt-panel"
        data-nav-trap
        data-nav-fixed
        onKeyDown={(e) => {
          if (e.key === "Escape" || e.key === "Esc") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
      >
        <div class="sheet__scrim" onClick={() => props.onClose()} />
        <div class="sheet__panel wt-panel__panel" ref={panel} role="dialog" aria-modal="true" aria-label="Watch together">
          <SheetClose onClose={props.onClose} />
          <div class="wt-panel__scroll" data-nav-scroll="y">
            <RoomBody room={props.room} snap={props.snap} fileId={props.fileId} onLeave={props.onLeave} />
          </div>
        </div>
      </div>
    </Portal>
  );
}

/** Top right: the members with a status dot each; opens the Room panel. */
export function RoomPill(props: { snap: RoomSnapshot; onClick: () => void }): JSX.Element {
  const members = () => orderMembers(props.snap.members, props.snap.you);
  const n = () => props.snap.members.length;
  return (
    <button type="button" class="wt-pill" aria-label={`Watch together: ${n()} watching. Open the room`} onClick={props.onClick}>
      <span class="wt-pill__faces">
        <For each={members().slice(0, 4)}>{(m) => <Avatar name={m.name} userId={m.user_id} status={m.status} size="s" />}</For>
      </span>
      <span class="wt-pill__text">{n() ? `${n()} watching` : "Joining…"}</span>
    </button>
  );
}

/** One action, at the top, for 3 s ("Lina skipped the intro"). */
export function RoomToastView(props: { toast: RoomToast }): JSX.Element {
  return (
    <div class="wt-toast" role="status" aria-live="polite">
      <Avatar name={props.toast.name} userId={props.toast.userId} size="s" />
      <span><strong>{props.toast.name}</strong> {props.toast.text}</span>
    </div>
  );
}

/**
 * Waiting (§3.4): the picture dims, and the card says who the room waits for and how far behind
 * they are, with Play without them. Anyone can press it (D1).
 */
export function WaitingCard(props: { snap: RoomSnapshot; onPlayWithout: () => void; ref?: (el: HTMLButtonElement) => void }): JSX.Element {
  const waitingFor = () => props.snap.waitingFor;
  const meWaited = () => waitingFor().some((m) => m.id === props.snap.you);
  const others = () => waitingFor().filter((m) => m.id !== props.snap.you);
  const names = () => others().map((m) => m.name);
  const behind = (m: Member) => {
    const room = props.snap.room;
    const gap = room ? Math.round(room.position_s - m.pos) : 0;
    return gap >= 2 ? ` · ${gap} s behind` : "";
  };
  const title = () => (!others().length && meWaited() ? "Catching up…" : waitingTitle(names()));
  const who = () => (names().length === 1 ? names()[0]! : "them");
  return (
    <div class="wt-wait" role="alertdialog" aria-live="polite" aria-label={title()}>
      <div class="wt-wait__card">
        <span class="spinner wt-wait__spin" />
        <h2 class="wt-wait__title">{title()}</h2>
        <p class="wt-wait__lede">
          {others().length
            ? `${names().length === 1 ? `${names()[0]}'s connection is` : "Their connections are"} catching up. The room plays again when everyone is ready.`
            : "The room waits for your player. It plays again as soon as you're ready."}
        </p>
        <ul class="wt-wait__people">
          <For each={orderMembers(props.snap.members, props.snap.you)}>
            {(m) => {
              const waited = () => waitingFor().some((w) => w.id === m.id);
              return (
                <li class="wt-wait__person">
                  <Avatar name={m.name} userId={m.user_id} status={waited() ? "buffering" : "in_sync"} size="l" />
                  <span class="wt-wait__name">{memberName(m, props.snap.you)}</span>
                  <span class="wt-wait__state" classList={{ "is-waited": waited() }}>{waited() ? `Buffering${behind(m)}` : "Ready"}</span>
                </li>
              );
            }}
          </For>
        </ul>
        <button type="button" class="btn wt-wait__go" data-autofocus ref={props.ref} onClick={props.onPlayWithout}>
          <Icon name="play" /> <span>{others().length ? `Play without ${who()}` : "Don't wait for me"}</span>
        </button>
        <Show when={others().length}>
          <p class="wt-wait__foot">{names().length === 1 ? `${names()[0]} catches up` : "They catch up"} by themselves when ready.</p>
        </Show>
      </div>
    </div>
  );
}

/** The other members' positions, as small dots over the scrubber. */
export function scrubberMarks(snap: RoomSnapshot | undefined): { at: number; color: string; label: string }[] {
  if (!snap) return [];
  return snap.members
    .filter((m) => m.id !== snap.you)
    .map((m) => ({ at: m.pos, color: avatarColor(m.user_id), label: `${m.name}: ${formatClock(m.pos)}` }));
}
