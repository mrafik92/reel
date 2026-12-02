import { createSignal, For, Index, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { useNavigate } from "@solidjs/router";
import { Icon, SheetClose, focusElement, focusFirst, onBack, overlayMount } from "@reel/ui";
import { ApiError } from "../../api";
import { joinRoom } from "../../lib/watch";
import { CODE_DELETE, CODE_LENGTH, cleanTypedCode, codeKeyRows, joinErrorText } from "../../lib/watchText";
import { playHref, toPath } from "../../lib/links";

/** The code alphabet as a remote keyboard: four rows of eight, the last key deletes. */
const KEYS = codeKeyRows(8);

/**
 * Join with code (#389): six characters from the code alphabet, typed with the remote on a key grid
 * (no TV keyboard needed) or with a keyboard. Join opens the player in the room.
 */
export function JoinCodeDialog(props: { onClose: () => void }): JSX.Element {
  const navigate = useNavigate();
  const [code, setCode] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let panel!: HTMLDivElement;
  let joinBtn: HTMLButtonElement | undefined;
  let returnTo: HTMLElement | null = null;

  const type = (ch: string) => {
    setError("");
    if (ch === CODE_DELETE) setCode((c) => c.slice(0, -1));
    else setCode((c) => cleanTypedCode(c + ch));
    // The sixth character: the remote's next stop is Join.
    if (code().length === CODE_LENGTH && joinBtn) focusElement(joinBtn, { smooth: false });
  };
  const join = async () => {
    if (busy() || code().length !== CODE_LENGTH) return;
    setBusy(true);
    setError("");
    try {
      const r = await joinRoom({ code: code() });
      props.onClose();
      navigate(toPath(playHref({ id: r.itemId }, { file: r.fileId })));
    } catch (e) {
      setError(e instanceof ApiError ? joinErrorText(e.status, true) : "Couldn't join the room. Try again.");
      setBusy(false);
    }
  };

  onMount(() => {
    returnTo = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => focusFirst(panel));
    const off = onBack(() => {
      props.onClose();
      return true;
    });
    // A keyboard types straight in.
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Backspace") {
        e.preventDefault();
        type(CODE_DELETE);
      } else if (e.key.length === 1 && /[a-z0-9]/i.test(e.key)) {
        const ch = cleanTypedCode(e.key);
        if (ch) {
          e.preventDefault();
          type(ch);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => {
      off();
      window.removeEventListener("keydown", onKey);
      if (returnTo && returnTo.isConnected) focusElement(returnTo, { smooth: false });
    });
  });

  return (
    <Portal mount={overlayMount()}>
      <div
        class="wt-start wt-code"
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
        <div class="wt-start__panel wt-code__panel glass" ref={panel} role="dialog" aria-modal="true" aria-labelledby="wt-code-title">
          <SheetClose onClose={props.onClose} />
          <p class="wt-eyebrow">Watch together</p>
          <h2 class="wt-start__title" id="wt-code-title">Join with code</h2>
          <p class="wt-start__lede">Type the six characters the host shares, like K7Q-4MD.</p>
          <div class="wt-code__slots" aria-live="polite" aria-label={`Code: ${code() || "empty"}`}>
            <Index each={Array.from({ length: CODE_LENGTH })}>
              {(_, i) => (
                <>
                  <Show when={i === 3}><span class="wt-code__dash" aria-hidden="true">–</span></Show>
                  <span class="wt-code__slot" classList={{ "is-next": i === code().length }}>{code().charAt(i)}</span>
                </>
              )}
            </Index>
          </div>
          <div class="wt-code__keys" role="group" aria-label="Characters" data-nav-group>
            <For each={KEYS}>
              {(row) => (
                <div class="wt-code__row">
                  <For each={row}>
                    {(k) => (
                      <button
                        type="button"
                        class="wt-code__key"
                        classList={{ "wt-code__key--del": k === CODE_DELETE }}
                        data-autofocus={k === "A" ? "" : undefined}
                        aria-label={k === CODE_DELETE ? "Delete" : k}
                        onClick={() => type(k)}
                      >
                        {k}
                      </button>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
          <Show when={error()}><p class="wt-note wt-note--bad" role="alert">{error()}</p></Show>
          <div class="wt-start__foot">
            <button
              type="button"
              ref={joinBtn}
              class="btn btn--primary btn--lg wt-start__go"
              disabled={code().length !== CODE_LENGTH || busy()}
              onClick={() => void join()}
            >
              <Icon name="users" /> <span>{busy() ? "Joining…" : "Join"}</span>
            </button>
          </div>
        </div>
      </div>
    </Portal>
  );
}
