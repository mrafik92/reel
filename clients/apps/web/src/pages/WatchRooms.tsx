import "../styles/watch.css";
import { createSignal, For, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon, focusElement, formatClock } from "@reel/ui";
import { ApiError, api, type RoomSummary } from "../api";
import { currentUser } from "../lib/auth";
import { usePageFocus } from "../lib/focus";
import { playHref, toPath } from "../lib/links";
import { href } from "../lib/mode";
import { toast } from "../lib/toast";
import { joinRoom } from "../lib/watch";
import { createWatchRooms } from "../lib/watchRooms";
import { joinErrorText, roomPeopleText, roomRelationText, roomStateText } from "../lib/watchText";
import { ConfirmButton } from "../components/AdminKit";
import { EmptyState, ErrorState } from "../components/States";
import { Avatar } from "../components/watch/Room";

/**
 * Watch together's Rooms page, `/watch` (#417): the rooms you host, joined or are invited to, with
 * Join / Rejoin, Leave and, for the host, End room. Reached from My Reel and from the "too many
 * rooms" message. A plain list in My Reel's style (`.list` rows); on TV every button is a stop for
 * the arrow keys and Back leaves the page.
 */
export default function WatchRooms(): JSX.Element {
  const navigate = useNavigate();
  const { rooms, error, refresh } = createWatchRooms();
  const [busy, setBusy] = createSignal("");
  const you = () => currentUser()?.id;
  let el!: HTMLDivElement;
  usePageFocus(() => !!rooms() || !!error(), () => el);

  /** After a row goes away, the remote lands on the row that took its place (or the one above). */
  const refocusAt = (index: number) =>
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body && el.contains(document.activeElement)) return;
      const rows = el.querySelectorAll<HTMLElement>(".wt-room");
      const row = rows[Math.min(index, rows.length - 1)];
      const target = row?.querySelector<HTMLElement>("button") ?? el.querySelector<HTMLElement>("a.btn, button");
      if (target) focusElement(target, { smooth: false });
    });

  const act = async (r: RoomSummary, index: number, what: "join" | "leave" | "end") => {
    if (busy()) return;
    setBusy(`${what}:${r.id}`);
    try {
      if (what === "join") {
        const a = await joinRoom({ roomId: r.id });
        navigate(toPath(playHref({ id: a.itemId }, { file: a.fileId })));
        return;
      }
      if (what === "leave") {
        await api.leaveRoom(r.id);
        toast(`You left ${r.title}.`, "success");
      } else {
        await api.endRoom(r.id);
        toast(`${r.title}: the room ended for everyone.`, "success");
      }
      await refresh();
      refocusAt(index);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      toast(
        what === "join"
          ? joinErrorText(status, false)
          : status === 404
            ? "That room has already ended."
            : what === "end"
              ? "Couldn't end the room. Try again."
              : "Couldn't leave the room. Try again.",
        "error",
      );
      void refresh();
    } finally {
      setBusy("");
    }
  };

  return (
    <div class="page wt-rooms-page" ref={el}>
      <header class="page-head">
        <p class="eyebrow eyebrow--accent">My Reel</p>
        <h1 class="page-title">Watch together</h1>
      </header>
      <Show when={!error()} fallback={<ErrorState error={error()} onRetry={() => void refresh()} />}>
        <Show when={rooms()} fallback={<div class="myreel__loading" aria-busy="true" aria-label="Loading" />}>
          {(list) => (
            <Show
              when={list().length}
              fallback={
                <EmptyState
                  title="No rooms open"
                  body="Start one with Watch together next to Play on a film or episode, then invite people or give them its code."
                >
                  <a class="btn btn--primary" href={href("/")} data-autofocus>
                    <Icon name="home" /> <span>Find something to watch</span>
                  </a>
                </EmptyState>
              }
            >
              <ul class="list wt-rooms" data-nav-group aria-label="Your rooms">
                <For each={list()}>
                  {(r, i) => {
                    const working = (what: string) => busy() === `${what}:${r.id}`;
                    return (
                      <li class="list__row wt-room" data-fid={`room:${r.id}`}>
                        <span class="wt-room__people" aria-hidden="true">
                          <For each={r.members.slice(0, 3)}>
                            {(m) => <Avatar name={m.name} userId={m.user_id} size="s" status={m.online ? "in_sync" : "paused"} />}
                          </For>
                        </span>
                        <div class="list__main">
                          <strong>{r.title}</strong>
                          <span class="list__sub">{roomRelationText(r)}</span>
                          <span class="list__sub">
                            {roomPeopleText(r, you())} · {roomStateText(r, Date.now(), formatClock, you())}
                          </span>
                        </div>
                        <div class="list__actions wt-room__actions">
                          <button
                            type="button"
                            class="btn btn--sm btn--primary"
                            disabled={!!busy()}
                            onClick={() => void act(r, i(), "join")}
                          >
                            <Icon name="users" />{" "}
                            <span>{working("join") ? "Joining…" : r.relation === "invited" ? "Join" : "Rejoin"}</span>
                          </button>
                          <Show when={r.relation !== "invited"}>
                            <button
                              type="button"
                              class="btn btn--sm btn--quiet"
                              disabled={!!busy()}
                              onClick={() => void act(r, i(), "leave")}
                            >
                              <Icon name="logout" /> <span>{working("leave") ? "Leaving…" : "Leave"}</span>
                            </button>
                          </Show>
                          <Show when={r.relation === "host"}>
                            <ConfirmButton
                              label="End room"
                              confirm="End for everyone?"
                              icon="x"
                              onConfirm={() => act(r, i(), "end")}
                            />
                          </Show>
                        </div>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </Show>
    </div>
  );
}
