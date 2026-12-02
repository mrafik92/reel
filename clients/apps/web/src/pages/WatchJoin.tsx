import { createSignal, onMount, Show, type JSX } from "solid-js";
import { useNavigate, useParams } from "@solidjs/router";
import { Icon } from "@reel/ui";
import { ApiError } from "../api";
import { joinRoom } from "../lib/watch";
import { formatRoomCode, joinErrorText } from "../lib/watchText";
import { playHref, toPath } from "../lib/links";
import { href } from "../lib/mode";
import { usePageFocus } from "../lib/focus";

/**
 * A room link, `/watch/K7Q-4MD` (#388): joins once signed in (the shell sends anyone signed out to
 * the sign-in page first and back here after) and opens the player in the room. A wrong code, a full
 * or ended room, or a title this account can't open gets a plain message instead.
 */
export default function WatchJoin(): JSX.Element {
  const params = useParams<{ code: string }>();
  const navigate = useNavigate();
  const [error, setError] = createSignal("");
  usePageFocus(() => !!error());
  const join = async () => {
    setError("");
    try {
      const r = await joinRoom({ code: params.code });
      navigate(toPath(playHref({ id: r.itemId }, { file: r.fileId })), { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? joinErrorText(e.status, true) : "Couldn't join the room. Try again.");
    }
  };
  onMount(() => void join());
  return (
    <div class="page page--center wt-joinpage">
      <Show
        when={error()}
        fallback={
          <div class="state" role="status">
            <span class="spinner" />
            <p class="state__body">Joining room {formatRoomCode(params.code)}…</p>
          </div>
        }
      >
        <div class="state" role="alert">
          <Icon name="users" class="state__icon" />
          <h1 class="state__title">Can't join room {formatRoomCode(params.code)}</h1>
          <p class="state__body">{error()}</p>
          <div class="actions actions--center">
            <button type="button" class="btn btn--primary" data-autofocus onClick={() => void join()}>
              <Icon name="retry" /> <span>Try again</span>
            </button>
            <a class="btn" href={href("/")}>
              <Icon name="home" /> <span>Home</span>
            </a>
          </div>
        </div>
      </Show>
    </div>
  );
}
