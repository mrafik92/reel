import { createResource, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { useNavigate } from "@solidjs/router";
import { Backdrop, Icon, focusElement, formatClock, formatRuntime, onBack, overlayMount } from "@reel/ui";
import { TV } from "../../lib/mode";
import { api, ApiError, type WatchInviteEvent } from "../../api";
import { dismissWatchInvite, watchInvites } from "../../lib/watchInvites";
import { joinRoom } from "../../lib/watch";
import { joinErrorText, nameKey } from "../../lib/watchText";
import { playHref, toPath } from "../../lib/links";
import { Avatar } from "./Room";

/**
 * An invite to watch together (#388): a card with Join and Not now over whatever screen is open.
 * Join enters the room and opens the player at the room's position.
 */
export function InviteCards(): JSX.Element {
  const top = () => {
    const l = watchInvites();
    return l.length ? l[l.length - 1] : undefined;
  };
  return (
    <Show when={top()} keyed>
      {(inv) => <InviteCard invite={inv} />}
    </Show>
  );
}

function InviteCard(props: { invite: WatchInviteEvent }): JSX.Element {
  const navigate = useNavigate();
  const inv = props.invite;
  const [item] = createResource(() => inv.item_id, (id) => api.item(id).catch(() => undefined));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const meta = () => {
    const it = item();
    const parts: string[] = [];
    if (it?.year) parts.push(String(it.year));
    const rt = it?.runtime_s ?? it?.files[0]?.duration_s;
    if (rt) parts.push(formatRuntime(rt));
    parts.push(`playing at ${formatClock(inv.position_s)}`);
    if (inv.members.length) parts.push(`${inv.members.length} watching`);
    return parts.join(" · ");
  };
  const join = async () => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      const r = await joinRoom({ roomId: inv.room_id });
      dismissWatchInvite(inv.room_id);
      navigate(toPath(playHref({ id: r.itemId }, { file: r.fileId })));
    } catch (e) {
      setError(e instanceof ApiError ? joinErrorText(e.status, false) : "Couldn't join the room. Try again.");
      setBusy(false);
    }
  };
  // TV (#389): the card takes the remote, on Join; Back or Not now dismisses it, and focus goes back
  // to where it was. On desktop and phones it waits in the corner without taking focus.
  let joinBtn: HTMLButtonElement | undefined;
  if (TV) {
    onMount(() => {
      const returnTo = document.activeElement as HTMLElement | null;
      requestAnimationFrame(() => joinBtn && focusElement(joinBtn, { smooth: false }));
      const off = onBack(() => {
        dismissWatchInvite(inv.room_id);
        return true;
      });
      onCleanup(() => {
        off();
        if (returnTo && returnTo.isConnected) requestAnimationFrame(() => focusElement(returnTo, { smooth: false }));
      });
    });
  }
  return (
    <Portal mount={overlayMount()}>
      <aside class="wt-invcard glass" role="dialog" aria-label={`${inv.from} invites you to watch together`} data-nav-group data-nav-trap={TV ? "" : undefined}>
        <div class="wt-invcard__art">
          <Backdrop src={item()?.backdrop_url} />
        </div>
        <div class="wt-invcard__body">
          <p class="wt-invcard__from">
            <Avatar name={inv.from} userId={nameKey(inv.from)} size="s" />
            <span>{inv.from} invites you to watch together</span>
          </p>
          <h2 class="wt-invcard__title">{inv.title}</h2>
          <p class="wt-invcard__meta">{meta()}</p>
          <Show when={error()}><p class="wt-note wt-note--bad" role="alert">{error()}</p></Show>
          <div class="wt-invcard__actions">
            <button type="button" ref={joinBtn} class="btn btn--primary wt-invcard__join" data-autofocus aria-busy={busy()} onClick={() => void join()}>
              <Icon name="users" /> <span>{busy() ? "Joining…" : "Join"}</span>
            </button>
            <button type="button" class="btn wt-invcard__later" onClick={() => dismissWatchInvite(inv.room_id)}>Not now</button>
          </div>
        </div>
      </aside>
    </Portal>
  );
}
